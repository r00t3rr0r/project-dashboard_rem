"""Server-side code search in a cached, shallow copy of a project's GitHub repository.

Each repository is cloned once (depth 1) below data/repo-cache. Every search first checks the remote head with
``git ls-remote`` using the caller's token, which both verifies access and keeps the copy current: only when the head
changed is the new state fetched. Tokens are passed per command as an HTTP header and never written to disk.
"""

import base64
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time

GITHUB_REMOTE_BASE = 'https://github.com'
GIT_TIMEOUT_SECONDS = 300
MAX_TERMS = 16
MAX_FILE_BYTES = 1024 * 1024
MAX_LINE_CHARS = 400
MAX_HITS_PER_FILE = 200

_NAME = re.compile(r'^[A-Za-z0-9_.-]{1,100}$')
_BRANCH = re.compile(r'^[A-Za-z0-9._/-]{1,200}$')
_SHA = re.compile(r'^[0-9a-f]{40,64}$')
_IGNORED_DIRS = {'.git', 'node_modules', 'vendor', 'dist', 'build', '.next', '.nuxt', 'coverage', '__pycache__',
                 '.venv', 'venv', 'bower_components', '.cache', 'out', 'target'}
_IGNORED_FILES = {'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'composer.lock', 'poetry.lock', 'Cargo.lock',
                  'Gemfile.lock', 'go.sum'}
_IGNORED_SUFFIXES = ('.min.js', '.min.css', '.map', '.lock', '.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico',
                     '.pdf', '.zip', '.gz', '.woff', '.woff2', '.ttf', '.eot', '.mp4', '.mp3', '.sqlite', '.db')
_SECRET_FILE = re.compile(r'(^|/)(\.env(\.[^/]*)?|[^/]*\.(pem|key|p12|pfx|keystore|jks)|id_(rsa|dsa|ecdsa|ed25519)[^/]*|'
                          r'\.npmrc|\.pypirc|\.netrc|credentials(\.[^/]*)?)$', re.IGNORECASE)
_SECRET_FILE_ALLOWED = re.compile(r'\.env\.(example|sample|template|dist|defaults)$', re.IGNORECASE)
_SECRET_KEY = r'[A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|private[_-]?key|access[_-]?key|' \
              r'client[_-]?secret|credential|auth[_-]?key)[A-Za-z0-9_.-]*'
_SECRET_QUOTED = re.compile(r'(?i)(\b' + _SECRET_KEY + r'["\']?\s*(?::|=>|=)\s*)(["\'])([^"\'\n]{4,})\2')
_SECRET_ENV = re.compile(r'(?i)^(\s*(?:export\s+)?' + _SECRET_KEY + r'\s*=\s*)(\S{4,})\s*$')
_TOKEN_PATTERNS = re.compile(r'(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|'
                             r'xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|'
                             r'-----BEGIN [A-Z ]*PRIVATE KEY-----)')

_locks = {}
_locks_guard = threading.Lock()


class RepoSearchError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _repo_lock(key):
    with _locks_guard:
        if key not in _locks:
            _locks[key] = threading.Lock()
        return _locks[key]


def validate_target(owner, repo, branch=''):
    owner = str(owner or '').strip()
    repo = str(repo or '').strip()
    if repo.lower().endswith('.git'):
        repo = repo[:-4]
    branch = str(branch or '').strip()
    if not _NAME.match(owner) or not _NAME.match(repo) or owner in ('.', '..') or repo in ('.', '..'):
        raise RepoSearchError('Ungueltiger GitHub-Owner oder Repositoryname.')
    if branch and (not _BRANCH.match(branch) or '..' in branch or branch.startswith(('-', '/')) or branch.endswith(('/', '.lock'))):
        raise RepoSearchError('Ungueltiger Branch-Name.')
    return owner, repo, branch


def _run_git(args, cwd=None, token='', timeout=GIT_TIMEOUT_SECONDS):
    command = ['git']
    if token:
        credentials = base64.b64encode(('x-access-token:' + token).encode('utf-8')).decode('ascii')
        command += ['-c', 'http.extraHeader=Authorization: Basic ' + credentials]
    command += args
    env = dict(os.environ, GIT_TERMINAL_PROMPT='0', GIT_ASKPASS='', SSH_ASKPASS='', GCM_INTERACTIVE='never')
    try:
        result = subprocess.run(command, cwd=cwd, env=env, capture_output=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired:
        raise RepoSearchError('Git-Vorgang nach ' + str(timeout) + ' s abgebrochen.', status=504)
    except FileNotFoundError:
        raise RepoSearchError('Git ist auf dem Server nicht installiert.', status=500)
    return result


def _git_error(result, action):
    message = result.stderr.decode('utf-8', errors='replace').strip().splitlines()
    detail = next((line for line in message if line.lower().startswith(('fatal:', 'error:'))), '') or \
        next((line for line in reversed(message) if line.strip()), '')
    detail = re.sub(r'(Authorization: Basic )\S+', r'\1***', detail)
    lowered = ' '.join(message).lower()
    if ('not found' in lowered or 'could not read username' in lowered or 'authentication' in lowered or '403' in lowered
            or 'does not appear to be a git repository' in lowered):
        return RepoSearchError('Repository nicht gefunden oder kein Zugriff (privat ohne gueltigen GitHub-Token).', status=403)
    return RepoSearchError(action + ' fehlgeschlagen: ' + (detail or 'unbekannter Fehler'), status=502)


def _remote_head(url, branch, token):
    ref = 'refs/heads/' + branch if branch else 'HEAD'
    result = _run_git(['ls-remote', '--symref', url, ref], token=token, timeout=60)
    if result.returncode != 0:
        raise _git_error(result, 'Repository-Abfrage')
    sha = ''
    resolved = branch
    for line in result.stdout.decode('utf-8', errors='replace').splitlines():
        parts = line.split('\t')
        if line.startswith('ref: ') and len(parts) == 2 and parts[1] == 'HEAD':
            resolved = parts[0][len('ref: refs/heads/'):]
        elif len(parts) == 2 and _SHA.match(parts[0].strip()):
            sha = parts[0].strip()
    if not sha:
        if branch:
            raise RepoSearchError('Branch "' + branch + '" wurde im Repository nicht gefunden.', status=404)
        raise RepoSearchError('Das Repository ist leer.', status=404)
    return sha, resolved


def _local_head(path):
    result = _run_git(['rev-parse', 'HEAD'], cwd=path, timeout=30)
    return result.stdout.decode('utf-8', errors='replace').strip() if result.returncode == 0 else ''


def ensure_repo_copy(cache_dir, owner, repo, branch='', token='', remote_base=GITHUB_REMOTE_BASE):
    """Returns the current local copy, cloning or updating it only when the remote head moved."""
    owner, repo, branch = validate_target(owner, repo, branch)
    url = remote_base.rstrip('/') + '/' + owner + '/' + repo + '.git'
    key = (owner + '__' + repo).lower()
    path = os.path.join(cache_dir, key)
    with _repo_lock(key):
        remote_sha, resolved_branch = _remote_head(url, branch, token)
        action = 'unchanged'
        if not os.path.isdir(os.path.join(path, '.git')):
            os.makedirs(cache_dir, exist_ok=True)
            staging = tempfile.mkdtemp(prefix='.clone-' + key + '-', dir=cache_dir)
            try:
                args = ['clone', '--depth', '1', '--no-tags', '--single-branch']
                if resolved_branch:
                    args += ['--branch', resolved_branch]
                result = _run_git(args + ['--', url, staging], token=token)
                if result.returncode != 0:
                    raise _git_error(result, 'Klonen')
                shutil.rmtree(path, ignore_errors=True)
                os.replace(staging, path)
            finally:
                shutil.rmtree(staging, ignore_errors=True)
            action = 'cloned'
        elif _local_head(path) != remote_sha:
            refspec = '+refs/heads/' + resolved_branch + ':refs/remotes/origin/' + resolved_branch if resolved_branch else 'HEAD'
            result = _run_git(['fetch', '--depth', '1', '--no-tags', url, refspec], cwd=path, token=token)
            if result.returncode != 0:
                raise _git_error(result, 'Aktualisieren')
            result = _run_git(['reset', '--hard', '--quiet', 'FETCH_HEAD'], cwd=path)
            if result.returncode != 0:
                raise _git_error(result, 'Aktualisieren')
            _run_git(['clean', '-fdxq'], cwd=path, timeout=60)
            action = 'updated'
        return {'path': path, 'branch': resolved_branch, 'commit': _local_head(path) or remote_sha, 'action': action,
                'checkedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}


def _ignored(rel_path):
    parts = rel_path.split('/')
    if any(part in _IGNORED_DIRS for part in parts[:-1]):
        return True
    name = parts[-1]
    if name in _IGNORED_FILES or name.lower().endswith(_IGNORED_SUFFIXES):
        return True
    return bool(_SECRET_FILE.search(rel_path)) and not _SECRET_FILE_ALLOWED.search(rel_path)


def mask_secrets(line):
    line = _TOKEN_PATTERNS.sub('***', line)
    line = _SECRET_QUOTED.sub(lambda match: match.group(1) + match.group(2) + '***' + match.group(2), line)
    return _SECRET_ENV.sub(lambda match: match.group(1) + '***', line)


def normalize_terms(terms):
    seen = []
    for term in terms if isinstance(terms, list) else []:
        value = re.sub(r'\s+', ' ', str(term or '')).strip()
        if 3 <= len(value) <= 80 and value.lower() not in [item.lower() for item in seen]:
            seen.append(value)
        if len(seen) >= MAX_TERMS:
            break
    return seen


def _read_lines(root, rel_path):
    full = os.path.join(root, rel_path)
    real_root = os.path.realpath(root)
    real = os.path.realpath(full)
    if os.path.islink(full) or not real.startswith(real_root + os.sep) or not os.path.isfile(real):
        return None
    if os.path.getsize(real) > MAX_FILE_BYTES:
        return None
    with open(real, 'r', encoding='utf-8', errors='replace') as handle:
        return handle.read().split('\n')


def _windows(anchors, total, context):
    ranges = []
    for line in sorted(anchors):
        start, end = max(1, line - context), min(total, line + context)
        if ranges and start <= ranges[-1][1] + 1:
            ranges[-1][1] = max(ranges[-1][1], end)
        else:
            ranges.append([start, end])
    return ranges


def search_repo(root, terms, max_bytes=24000, context=4, max_files=12):
    """Ranks files by the distinct search terms in their content and path and returns numbered snippets."""
    terms = normalize_terms(terms)
    if not terms:
        raise RepoSearchError('Keine verwertbaren Suchbegriffe.')
    max_bytes = max(1000, min(int(max_bytes or 24000), 60000))
    lowered = [term.lower() for term in terms]
    args = ['-c', 'grep.fallbackToNoIndex=false', 'grep', '-z', '-n', '-I', '-i', '-F', '--no-color']
    patterns = []
    for term in terms:
        patterns += ['-e', term]
    result = _run_git(args + ['--max-count', str(MAX_HITS_PER_FILE)] + patterns + ['--'], cwd=root, timeout=60)
    if result.returncode not in (0, 1) and b'max-count' in result.stderr:
        result = _run_git(args + patterns + ['--'], cwd=root, timeout=60)
    if result.returncode not in (0, 1):
        raise _git_error(result, 'Codesuche')
    files = {}
    for record in result.stdout.decode('utf-8', errors='replace').split('\n'):
        fields = record.split('\0')
        if len(fields) < 3 or _ignored(fields[0]):
            continue
        try:
            number = int(fields[1])
        except ValueError:
            continue
        text = '\0'.join(fields[2:]).lower()
        hit = [term for term in lowered if term in text]
        if not hit or len(text) > 4000:
            continue
        entry = files.setdefault(fields[0], {'counts': {}, 'lines': {}})
        for term in hit:
            entry['counts'][term] = entry['counts'].get(term, 0) + 1
        entry['lines'][number] = len(hit)
    listed = _run_git(['ls-files', '-z'], cwd=root, timeout=60)
    total_files = 0
    for rel_path in listed.stdout.decode('utf-8', errors='replace').split('\0'):
        if not rel_path or _ignored(rel_path):
            continue
        total_files += 1
        path_terms = [term for term in lowered if term in rel_path.lower()]
        if path_terms:
            files.setdefault(rel_path, {'counts': {}, 'lines': {}})['path'] = path_terms

    def score(item):
        counts = item[1]['counts']
        path_terms = item[1].get('path', [])
        distinct = set(counts) | set(path_terms)
        return (len(distinct) * 12 + sum(min(count, 5) for count in counts.values()) + len(path_terms) * 8, -len(item[0]))

    ranked = sorted(files.items(), key=score, reverse=True)
    snippets = []
    used = 0
    for rel_path, info in ranked[:max_files * 3]:
        if len(snippets) >= max_files or used >= max_bytes:
            break
        lines = _read_lines(root, rel_path)
        if lines is None:
            continue
        anchors = sorted(info['lines'], key=lambda number: (-info['lines'][number], number))[:4] or [1]
        if not info['lines']:
            ranges = [[1, min(len(lines), context * 6)]]
        else:
            ranges = _windows(anchors, len(lines), context)
        body = []
        for start, end in ranges:
            if body:
                body.append('   …')
            for number in range(start, end + 1):
                text = mask_secrets(lines[number - 1])
                if len(text) > MAX_LINE_CHARS:
                    text = text[:MAX_LINE_CHARS] + ' …'
                body.append(str(number).rjust(5) + '| ' + text)
        text = '\n'.join(body)
        size = len(text.encode('utf-8')) + len(rel_path) + 40
        if used + size > max_bytes:
            if snippets:
                continue
            text = text.encode('utf-8')[:max(200, max_bytes - len(rel_path) - 40)].decode('utf-8', errors='ignore')
            size = max_bytes
        matched = sorted(set(info['counts']) | set(info.get('path', [])))
        snippets.append({'path': rel_path, 'startLine': ranges[0][0], 'endLine': ranges[-1][1], 'text': text,
                         'terms': [terms[lowered.index(term)] for term in matched]})
        used += size
    return {'terms': terms, 'snippets': snippets, 'matchedFiles': len(files), 'totalFiles': total_files}
