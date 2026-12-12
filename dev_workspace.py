"""Isolated git workspaces for the AI development studio (KI-Entwicklung).

Every development session works in its own clone below ``data/dev-workspaces/<sessionId>`` so parallel sessions never
share a working tree. The browser plans and generates changes with the selected AI provider; this module performs all
repository operations: preparing the clone, creating the work branch, reading files for the AI context, applying the
AI's search/replace edits with strict path validation, showing diffs, optional checks, commits, pushes and pull
requests. GitHub tokens are only passed per command as an HTTP header (see ``repo_search._run_git``) and never written
to disk. Work branches must differ from the base branch, so nothing is ever pushed to the base branch directly.
"""

import difflib
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

import repo_search

GITHUB_API_BASE = 'https://api.github.com'
SESSION_ID = re.compile(r'^[A-Za-z0-9_-]{8,80}$')
MAX_TREE_ENTRIES = 4000
MAX_EDITS = 60
MAX_FILE_BYTES = 1024 * 1024
MAX_NEW_CONTENT_BYTES = 512 * 1024
MAX_READ_FILES = 30
MAX_DIFF_BYTES = 200 * 1024
MAX_SESSION_BYTES = 8 * 1024 * 1024
MAX_LISTED_SESSIONS = 200
CHECK_TIMEOUT_SECONDS = 300
SYNTAX_TIMEOUT_SECONDS = 15
FUZZY_APPLY_RATIO = 0.95
FUZZY_HINT_RATIO = 0.6
FUZZY_MAX_LINES = 20000
COMMIT_EMAIL = 'ki-entwicklung@projekt-dashboard.invalid'


class DevWorkspaceError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _now():
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def validate_session_id(session_id):
    value = str(session_id or '').strip()
    if not SESSION_ID.match(value):
        raise DevWorkspaceError('Ungueltige Sitzungskennung.')
    return value


def validate_branch(branch):
    try:
        _owner, _repo, value = repo_search.validate_target('x', 'x', branch)
    except repo_search.RepoSearchError as exc:
        raise DevWorkspaceError(str(exc))
    if not value:
        raise DevWorkspaceError('Branch-Name fehlt.')
    return value


def _workspace_path(root_dir, session_id):
    return os.path.join(root_dir, validate_session_id(session_id))


def _meta_path(root_dir, session_id):
    return os.path.join(root_dir, validate_session_id(session_id) + '.json')


def _atomic_write(path, text):
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    descriptor, temp_path = tempfile.mkstemp(prefix='.' + os.path.basename(path) + '.', suffix='.tmp', dir=directory)
    try:
        with os.fdopen(descriptor, 'w', encoding='utf-8') as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_path, path)
    except Exception:
        try:
            os.unlink(temp_path)
        except OSError:
            pass
        raise


def load_meta(root_dir, session_id):
    try:
        with open(_meta_path(root_dir, session_id), 'r', encoding='utf-8') as handle:
            meta = json.load(handle)
        return meta if isinstance(meta, dict) else None
    except (OSError, ValueError):
        return None


def _save_meta(root_dir, session_id, meta):
    _atomic_write(_meta_path(root_dir, session_id), json.dumps(meta, ensure_ascii=False, indent=2))


# Artifacts of check commands, tests or the AI agent (e.g. __pycache__) must never end up in a step commit. They are
# excluded locally via .git/info/exclude, which is not committed and does not affect files the project tracks.
LOCAL_EXCLUDES = ('__pycache__/', '*.py[cod]', '.pytest_cache/', '.mypy_cache/', '.ruff_cache/', '.coverage', 'htmlcov/',
                  'node_modules/', '.DS_Store', '.copilot/')
_EXCLUDE_MARKER = '# KI-Entwicklung: generated artifacts'


def _ensure_local_excludes(path):
    exclude = os.path.join(path, '.git', 'info', 'exclude')
    try:
        with open(exclude, encoding='utf-8') as handle:
            current = handle.read()
    except OSError:
        current = ''
    if _EXCLUDE_MARKER in current:
        return
    os.makedirs(os.path.dirname(exclude), exist_ok=True)
    with open(exclude, 'a', encoding='utf-8') as handle:
        handle.write(('\n' if current and not current.endswith('\n') else '') + _EXCLUDE_MARKER + '\n' + '\n'.join(LOCAL_EXCLUDES) + '\n')


def require_workspace(root_dir, session_id):
    meta = load_meta(root_dir, session_id)
    path = _workspace_path(root_dir, session_id)
    if not meta or not os.path.isdir(os.path.join(path, '.git')):
        raise DevWorkspaceError('Arbeitskopie nicht gefunden. Bitte die Sitzung erneut vorbereiten.', status=404)
    _ensure_local_excludes(path)
    return path, meta


def _git(path, args, token='', timeout=repo_search.GIT_TIMEOUT_SECONDS, action='Git-Vorgang'):
    result = repo_search._run_git(args, cwd=path, token=token, timeout=timeout)
    if result.returncode != 0:
        error = repo_search._git_error(result, action)
        raise DevWorkspaceError(str(error), status=error.status)
    return result.stdout.decode('utf-8', errors='replace')


def _remote_url(remote_base, owner, repo):
    return remote_base.rstrip('/') + '/' + owner + '/' + repo + '.git'


def _remote_branch_exists(url, branch, token):
    result = repo_search._run_git(['ls-remote', '--heads', url, 'refs/heads/' + branch], token=token, timeout=60)
    if result.returncode != 0:
        error = repo_search._git_error(result, 'Repository-Abfrage')
        raise DevWorkspaceError(str(error), status=error.status)
    return bool(result.stdout.strip())


def _current_branch(path):
    return _git(path, ['rev-parse', '--abbrev-ref', 'HEAD'], timeout=30).strip()


def _head(path):
    return _git(path, ['rev-parse', 'HEAD'], timeout=30).strip()


def _dirty(path):
    return bool(_git(path, ['status', '--porcelain'], timeout=60).strip())


def file_tree(path, limit=MAX_TREE_ENTRIES):
    listed = _git(path, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], timeout=60)
    entries = []
    total = 0
    for rel_path in sorted(set(listed.split('\0'))):
        if not rel_path or repo_search._ignored(rel_path):
            continue
        total += 1
        if len(entries) >= limit:
            continue
        try:
            size = os.path.getsize(os.path.join(path, rel_path))
        except OSError:
            size = 0
        entries.append({'path': rel_path, 'size': size})
    return entries, total


def status(root_dir, session_id):
    path, meta = require_workspace(root_dir, session_id)
    entries, total = file_tree(path)
    return {'ok': True, 'owner': meta['owner'], 'repo': meta['repo'], 'baseBranch': meta['baseBranch'],
            'workBranch': meta.get('workBranch', ''), 'currentBranch': _current_branch(path), 'head': _head(path),
            'dirty': _dirty(path), 'files': entries, 'totalFiles': total}


def prepare(root_dir, session_id, project_id, owner, repo, base_branch='', work_branch='', token='',
            remote_base=repo_search.GITHUB_REMOTE_BASE):
    """Creates or reuses the session clone. A missing clone of a session whose work branch already exists on the
    remote is restored from that branch, so saved sessions can be resumed later."""
    session_id = validate_session_id(session_id)
    try:
        owner, repo, base_branch = repo_search.validate_target(owner, repo, base_branch)
    except repo_search.RepoSearchError as exc:
        raise DevWorkspaceError(str(exc))
    work_branch = validate_branch(work_branch) if work_branch else ''
    path = _workspace_path(root_dir, session_id)
    meta = load_meta(root_dir, session_id)
    if meta and (meta.get('owner', '').lower() != owner.lower() or meta.get('repo', '').lower() != repo.lower()
                 or meta.get('projectId') != project_id):
        raise DevWorkspaceError('Die Sitzung gehoert zu einem anderen Repository oder Projekt.', status=409)
    url = _remote_url(remote_base, owner, repo)
    action = 'reused'
    with repo_search._repo_lock('dev:' + session_id):
        if not os.path.isdir(os.path.join(path, '.git')):
            os.makedirs(root_dir, exist_ok=True)
            if not base_branch:
                try:
                    _sha, base_branch = repo_search._remote_head(url, '', token)
                except repo_search.RepoSearchError as exc:
                    raise DevWorkspaceError(str(exc), status=exc.status) from exc
            # Only resume a remote branch this session recorded itself; a foreign branch with the same name is never adopted.
            resume = (bool(work_branch) and work_branch != base_branch and bool(meta) and meta.get('workBranch') == work_branch
                      and _remote_branch_exists(url, work_branch, token))
            clone_branch = work_branch if resume else base_branch
            staging = tempfile.mkdtemp(prefix='.clone-' + session_id + '-', dir=root_dir)
            try:
                result = repo_search._run_git(['clone', '--depth', '50', '--no-tags', '--single-branch', '--branch',
                                               clone_branch, '--', url, staging], token=token)
                if result.returncode != 0:
                    error = repo_search._git_error(result, 'Klonen')
                    raise DevWorkspaceError(str(error), status=error.status)
                shutil.rmtree(path, ignore_errors=True)
                os.replace(staging, path)
            finally:
                shutil.rmtree(staging, ignore_errors=True)
            action = 'resumed' if resume else 'cloned'
        elif not base_branch:
            base_branch = (meta or {}).get('baseBranch') or _current_branch(path)
        meta = dict(meta or {}, sessionId=session_id, projectId=project_id, owner=owner, repo=repo,
                    baseBranch=(meta or {}).get('baseBranch') or base_branch,
                    workBranch=work_branch or (meta or {}).get('workBranch', ''),
                    createdAt=(meta or {}).get('createdAt') or _now(), updatedAt=_now())
        if action == 'cloned':
            meta['baseCommit'] = _head(path)
        _save_meta(root_dir, session_id, meta)
    result = status(root_dir, session_id)
    result.update(action=action, baseCommit=meta.get('baseCommit', ''))
    return result


def checkout_work_branch(root_dir, session_id, work_branch):
    path, meta = require_workspace(root_dir, session_id)
    work_branch = validate_branch(work_branch)
    if work_branch == meta.get('baseBranch'):
        raise DevWorkspaceError('Der Arbeits-Branch muss sich vom Basis-Branch unterscheiden.')
    with repo_search._repo_lock('dev:' + session_id):
        current = _current_branch(path)
        created = False
        if current != work_branch:
            if _dirty(path):
                raise DevWorkspaceError('Die Arbeitskopie enthaelt nicht committete Aenderungen.', status=409)
            exists = repo_search._run_git(['rev-parse', '--verify', '--quiet', 'refs/heads/' + work_branch],
                                          cwd=path, timeout=30).returncode == 0
            _git(path, ['checkout', '-q', work_branch] if exists else ['checkout', '-q', '-b', work_branch],
                 timeout=60, action='Branch anlegen')
            created = not exists
        meta['workBranch'] = work_branch
        meta['updatedAt'] = _now()
        _save_meta(root_dir, session_id, meta)
    return {'ok': True, 'workBranch': work_branch, 'created': created, 'head': _head(path)}


def safe_relative_path(value):
    rel = str(value or '').strip().replace('\\', '/')
    while rel.startswith('./'):
        rel = rel[2:]
    parts = rel.split('/')
    if (not rel or len(rel) > 300 or '\0' in rel or rel.startswith('/') or re.match(r'^[A-Za-z]:', rel)
            or any(part in ('', '.', '..') for part in parts)):
        raise DevWorkspaceError('Ungueltiger Dateipfad: ' + str(value)[:200])
    if any(part.lower() == '.git' for part in parts) or any(part in repo_search._IGNORED_DIRS for part in parts[:-1]):
        raise DevWorkspaceError('Dateien in "' + rel + '" duerfen nicht bearbeitet werden.')
    if repo_search._SECRET_FILE.search(rel) and not repo_search._SECRET_FILE_ALLOWED.search(rel):
        raise DevWorkspaceError('Geheimnis-Dateien wie "' + rel + '" werden nicht gelesen oder bearbeitet.')
    return rel


def _resolve(path, rel):
    root = os.path.realpath(path)
    current = root
    for part in rel.split('/'):
        current = os.path.join(current, part)
        if os.path.islink(current):
            raise DevWorkspaceError('Symbolische Links werden nicht bearbeitet: ' + rel)
    full = os.path.realpath(os.path.join(root, rel))
    if not full.startswith(root + os.sep):
        raise DevWorkspaceError('Pfad liegt ausserhalb des Repositories: ' + rel)
    return full


def _read_text(full, strict=False):
    if os.path.getsize(full) > MAX_FILE_BYTES:
        raise DevWorkspaceError('Datei ist groesser als 1 MB.')
    with open(full, 'rb') as handle:
        data = handle.read()
    if b'\0' in data[:8192]:
        raise DevWorkspaceError('Binaerdatei.')
    try:
        return data.decode('utf-8', errors='strict' if strict else 'replace')
    except UnicodeDecodeError:
        raise DevWorkspaceError('Datei ist nicht UTF-8-kodiert und wird nicht bearbeitet, um sie nicht zu beschaedigen.')


def read_files(root_dir, session_id, paths, max_chars=40000):
    path, _meta = require_workspace(root_dir, session_id)
    max_chars = max(500, min(int(max_chars or 40000), 200000))
    files = []
    seen = set()
    for value in (paths if isinstance(paths, list) else [])[:MAX_READ_FILES]:
        entry = {'path': str(value or '')[:300]}
        try:
            rel = safe_relative_path(value)
            entry['path'] = rel
            if rel in seen:
                continue
            seen.add(rel)
            full = _resolve(path, rel)
            if not os.path.isfile(full):
                entry.update(exists=False)
            else:
                text = _read_text(full)
                lines = text.split('\n')
                masked = '\n'.join(repo_search.mask_secrets(line) for line in lines)
                entry.update(exists=True, lines=len(lines), chars=len(masked), truncated=len(masked) > max_chars,
                             content=masked[:max_chars], masked=masked != text)
        except DevWorkspaceError as exc:
            entry.update(exists=False, skipped=str(exc))
        files.append(entry)
    return {'ok': True, 'files': files}


def search(root_dir, session_id, terms, max_bytes=24000):
    path, _meta = require_workspace(root_dir, session_id)
    try:
        return dict(repo_search.search_repo(path, terms, max_bytes), ok=True)
    except repo_search.RepoSearchError as exc:
        raise DevWorkspaceError(str(exc), status=exc.status)


def _match_lines(content_lines, search_lines, normalize):
    wanted = [normalize(line) for line in search_lines]
    hits = []
    for start in range(0, len(content_lines) - len(wanted) + 1):
        if all(normalize(content_lines[start + offset]) == wanted[offset] for offset in range(len(wanted))):
            hits.append(start)
            if len(hits) > 1:
                break
    return hits


def _indent(line):
    return line[:len(line) - len(line.lstrip())]


def _first_text_line(lines):
    return next((line for line in lines if line.strip()), '')


def _reindent(replacement, search_lines, matched_lines):
    """Shifts the replacement by the indentation difference between the model's SEARCH block and the file."""
    old, new = _indent(_first_text_line(search_lines)), _indent(_first_text_line(matched_lines))
    if old == new:
        return replacement
    shifted = []
    for line in replacement:
        if not line.strip():
            shifted.append(line)
        elif line.startswith(old):
            shifted.append(new + line[len(old):])
        else:
            shifted.append(new + line.lstrip())
    return shifted


def _similar_windows(content_lines, search_lines):
    """Returns (ratio, start) of the most similar window and the best ratio of a clearly different window."""
    size = len(search_lines)
    if not size or len(content_lines) > FUZZY_MAX_LINES:
        return None, 0.0
    target = '\n'.join(line.strip() for line in search_lines)
    matcher = difflib.SequenceMatcher(None, autojunk=False)
    matcher.set_seq2(target)
    scores = []
    for start in range(0, max(1, len(content_lines) - size + 1)):
        matcher.set_seq1('\n'.join(line.strip() for line in content_lines[start:start + size]))
        if matcher.real_quick_ratio() < FUZZY_HINT_RATIO or matcher.quick_ratio() < FUZZY_HINT_RATIO:
            continue
        scores.append((matcher.ratio(), start))
    if not scores:
        return None, 0.0
    best = max(scores)
    other = max([ratio for ratio, start in scores if abs(start - best[1]) > size // 2] or [0.0])
    return best, other


def apply_replace(content, search, replace):
    """Replaces exactly one occurrence of ``search``. Falls back to a line match that ignores trailing and then
    surrounding whitespace (re-indenting the replacement), then to an unambiguous near-exact match. When nothing fits,
    the error names the most similar lines so the model can correct its SEARCH block."""
    newline = '\r\n' if '\r\n' in content else '\n'
    search = search.replace('\r\n', '\n')
    replace = replace.replace('\r\n', '\n')
    if newline != '\n':
        search_native, replace_native = search.replace('\n', newline), replace.replace('\n', newline)
    else:
        search_native, replace_native = search, replace
    count = content.count(search_native)
    if count == 1:
        return content.replace(search_native, replace_native, 1), 'exact'
    if count > 1:
        raise DevWorkspaceError('Der SEARCH-Block kommt ' + str(count) + '-mal vor. Bitte mehr Kontextzeilen angeben.')
    search_lines = search.strip('\n').split('\n')
    if not ''.join(search_lines).strip():
        raise DevWorkspaceError('Der SEARCH-Block ist leer.')
    content_lines = content.split(newline)
    replacement = replace.strip('\n').split('\n') if replace.strip('\n') else []

    def splice(start, mode):
        matched = content_lines[start:start + len(search_lines)]
        lines = content_lines[:start] + _reindent(replacement, search_lines, matched) + content_lines[start + len(search_lines):]
        return newline.join(lines), mode

    for mode, normalize in (('whitespace', lambda line: line.rstrip()), ('indentation', lambda line: line.strip())):
        hits = _match_lines(content_lines, search_lines, normalize)
        if len(hits) == 1:
            return splice(hits[0], mode)
        if len(hits) > 1:
            raise DevWorkspaceError('Der SEARCH-Block passt an mehreren Stellen. Bitte mehr Kontextzeilen angeben.')
    if '***' in search:
        raise DevWorkspaceError('Der SEARCH-Block wurde nicht gefunden. Er enthaelt maskierte Geheimnisse (***), '
                                'diese Zeilen koennen nicht ersetzt werden.')
    best, other = _similar_windows(content_lines, search_lines)
    if best and len(search_lines) >= 2 and best[0] >= FUZZY_APPLY_RATIO and other < best[0] - 0.1:
        return splice(best[1], 'fuzzy')
    message = 'Der SEARCH-Block wurde in der Datei nicht gefunden.'
    if best:
        start = best[1]
        excerpt = '\n'.join(content_lines[start:start + len(search_lines)])
        message += (' Aehnlichste Stelle (Zeilen ' + str(start + 1) + '-' + str(start + len(search_lines)) + ', '
                    + str(int(best[0] * 100)) + ' % Uebereinstimmung) - verwende diese Zeilen exakt als SEARCH:\n'
                    + excerpt[:2000])
    raise DevWorkspaceError(message)


def _node_binary():
    return shutil.which('node')


_JSX_HINT = re.compile(r'<[A-Z][\w.]*[\s/>]|</[A-Za-z][\w.]*>|return\s*\(\s*<')
_MODULE_HINT = re.compile(r'import statement outside a module|Unexpected token .export.|import\.meta|'
                          r'Cannot use import|await is only valid')


def _js_syntax_error(text, suffix):
    """Parses JavaScript with ``node --check`` (parsing only, nothing is executed). Retries as ES module; returns
    None for valid code, unknown tooling or JSX, which node cannot parse."""
    node = _node_binary()
    if not node:
        return None
    with tempfile.TemporaryDirectory(prefix='dev-syntax-') as folder:
        for extension in ([suffix, '.mjs'] if suffix != '.mjs' else ['.mjs']):
            target = os.path.join(folder, 'check' + extension)
            with open(target, 'w', encoding='utf-8') as handle:
                handle.write(text)
            try:
                proc = subprocess.run([node, '--check', target], capture_output=True, text=True,
                                      timeout=SYNTAX_TIMEOUT_SECONDS, cwd=folder,
                                      env={'PATH': os.environ.get('PATH', '')})
            except (OSError, subprocess.SubprocessError):
                return None
            if proc.returncode == 0:
                return None
            output = proc.stderr or proc.stdout or ''
            if not _MODULE_HINT.search(output):
                break
    if _JSX_HINT.search(text):
        return None
    line_match = re.search(r'check\.\w+:(\d+)', output)
    message = next((line.strip() for line in output.splitlines() if 'Error' in line), output.strip()[:300])
    return (int(line_match.group(1)) if line_match else 0), message


def syntax_error(rel, text):
    """Returns (line, message) when ``text`` is not parseable for its file type, otherwise None. Only parsers are
    used; generated code is never executed."""
    extension = os.path.splitext(rel)[1].lower()
    if extension == '.py':
        try:
            compile(text, rel, 'exec', dont_inherit=True)
        except SyntaxError as exc:
            return exc.lineno or 0, exc.msg or 'SyntaxError'
        except ValueError as exc:
            return 0, str(exc)
        return None
    if extension == '.json':
        try:
            json.loads(text)
        except ValueError as exc:
            return getattr(exc, 'lineno', 0), str(exc)
        return None
    if extension in ('.js', '.mjs', '.cjs'):
        return _js_syntax_error(text, extension)
    return None


def _syntax_problems(pending, originals):
    """Syntax errors introduced by this apply; errors that already existed before are not reported."""
    problems = []
    for rel, text in pending.items():
        if text is None:
            continue
        error = syntax_error(rel, text)
        if not error:
            continue
        original = originals.get(rel)
        if original is not None and syntax_error(rel, original):
            continue
        lines = text.split('\n')
        line = error[0]
        excerpt = '\n'.join(str(number + 1).rjust(5) + '| ' + lines[number]
                             for number in range(max(0, line - 4), min(len(lines), line + 3))) if line else ''
        problems.append({'path': rel, 'line': line, 'message': error[1], 'excerpt': excerpt})
    return problems


def apply_edits(root_dir, session_id, edits):
    """Validates all edits in memory first and writes only when every edit applies, so a failing AI answer never
    leaves a half-edited working tree."""
    path, _meta = require_workspace(root_dir, session_id)
    if not isinstance(edits, list) or not edits:
        raise DevWorkspaceError('Keine Aenderungen uebergeben.')
    if len(edits) > MAX_EDITS:
        raise DevWorkspaceError('Zu viele Aenderungen in einem Schritt (max. ' + str(MAX_EDITS) + ').')
    pending = {}
    originals = {}
    results = []
    failed = False
    for index, edit in enumerate(edits):
        result = {'index': index, 'op': '', 'path': ''}
        try:
            if not isinstance(edit, dict):
                raise DevWorkspaceError('Ungueltige Aenderung.')
            op = str(edit.get('op') or '')
            result['op'] = op
            rel = safe_relative_path(edit.get('path'))
            result['path'] = rel
            full = _resolve(path, rel)
            if rel in pending:
                current = pending[rel]
            elif os.path.isfile(full):
                current = _read_text(full, strict=True)
                originals[rel] = current
            elif os.path.exists(full):
                raise DevWorkspaceError('Pfad ist kein normale Datei.')
            else:
                current = None
            if op == 'replace':
                search_text = str(edit.get('search') or '')
                replace_text = str(edit.get('replace') or '')
                if current is None:
                    if search_text.strip():
                        raise DevWorkspaceError('Datei existiert nicht.')
                    pending[rel], result['mode'] = replace_text, 'created'
                else:
                    pending[rel], result['mode'] = apply_replace(current, search_text, replace_text)
            elif op == 'write':
                text = str(edit.get('content') or '')
                if len(text.encode('utf-8')) > MAX_NEW_CONTENT_BYTES:
                    raise DevWorkspaceError('Neuer Dateiinhalt ist groesser als 512 KB.')
                if current is not None and edit.get('overwrite') is not True:
                    raise DevWorkspaceError('Datei existiert bereits; bitte mit SEARCH/REPLACE-Bloecken aendern statt sie neu zu schreiben.')
                pending[rel], result['mode'] = text, ('overwritten' if current is not None else 'created')
            elif op == 'delete':
                if current is None:
                    raise DevWorkspaceError('Zu loeschende Datei existiert nicht.')
                pending[rel], result['mode'] = None, 'deleted'
            else:
                raise DevWorkspaceError('Unbekannte Operation "' + op + '".')
            result['ok'] = True
        except DevWorkspaceError as exc:
            failed = True
            result.update(ok=False, error=str(exc))
        results.append(result)
    if failed:
        return {'ok': False, 'results': results, 'error': 'Mindestens eine Aenderung konnte nicht angewendet werden.'}
    with repo_search._repo_lock('dev:' + session_id):
        for rel, text in pending.items():
            full = _resolve(path, rel)
            if text is None:
                os.unlink(full)
                continue
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, 'w', encoding='utf-8', newline='') as handle:
                handle.write(text)
        _git(path, ['add', '-A'], timeout=60)
    return dict(diff(root_dir, session_id), ok=True, results=results, syntax=_syntax_problems(pending, originals))


def diff(root_dir, session_id, max_bytes=MAX_DIFF_BYTES):
    path, _meta = require_workspace(root_dir, session_id)
    _git(path, ['add', '-A'], timeout=60)
    files = []
    for line in _git(path, ['diff', '--cached', '--numstat', '--no-renames'], timeout=60).splitlines():
        parts = line.split('\t', 2)
        if len(parts) == 3:
            files.append({'path': parts[2], 'added': int(parts[0]) if parts[0].isdigit() else 0,
                          'removed': int(parts[1]) if parts[1].isdigit() else 0, 'binary': parts[0] == '-'})
    patch = _git(path, ['diff', '--cached', '--no-color', '--no-ext-diff', '--no-renames'], timeout=60)
    truncated = len(patch.encode('utf-8')) > max_bytes
    if truncated:
        patch = patch.encode('utf-8')[:max_bytes].decode('utf-8', errors='ignore')
    patch = '\n'.join(repo_search.mask_secrets(line) for line in patch.split('\n'))
    return {'files': files, 'added': sum(item['added'] for item in files),
            'removed': sum(item['removed'] for item in files), 'patch': patch, 'patchTruncated': truncated}


def syntax_check_changes(root_dir, session_id):
    """Syntax errors that the working changes (against HEAD) introduced, e.g. after Copilot edited files directly."""
    path, _meta = require_workspace(root_dir, session_id)
    changes = diff(root_dir, session_id, max_bytes=1)
    pending, originals = {}, {}
    for item in changes['files']:
        rel = item['path']
        if item['binary'] or os.path.splitext(rel)[1].lower() not in ('.py', '.json', '.js', '.mjs', '.cjs'):
            continue
        full = _resolve(path, rel)
        try:
            pending[rel] = _read_text(full, strict=True) if os.path.isfile(full) else None
        except DevWorkspaceError:
            continue
        try:
            originals[rel] = _git(path, ['show', 'HEAD:' + rel], timeout=30)
        except DevWorkspaceError:
            pass
    return {'ok': True, 'files': [item['path'] for item in changes['files']], 'syntax': _syntax_problems(pending, originals)}


def revert(root_dir, session_id):
    path, _meta = require_workspace(root_dir, session_id)
    with repo_search._repo_lock('dev:' + session_id):
        _git(path, ['reset', '-q', '--hard', 'HEAD'], timeout=60)
        _git(path, ['clean', '-fdq'], timeout=60)
    return {'ok': True, 'head': _head(path)}


def run_check(root_dir, session_id, command, timeout=CHECK_TIMEOUT_SECONDS):
    path, _meta = require_workspace(root_dir, session_id)
    command = str(command or '').strip()
    if not command or len(command) > 2000:
        raise DevWorkspaceError('Pruefbefehl fehlt oder ist zu lang.')
    started = time.monotonic()
    env = dict(os.environ, CI='1', GIT_TERMINAL_PROMPT='0')
    try:
        result = subprocess.run(['/bin/bash', '-c', command], cwd=path, capture_output=True, timeout=timeout,
                                check=False, env=env)
        code, timed_out = result.returncode, False
        output = (result.stdout + b'\n' + result.stderr).decode('utf-8', errors='replace')
    except subprocess.TimeoutExpired as exc:
        code, timed_out = -1, True
        output = ((exc.stdout or b'') + b'\n' + (exc.stderr or b'')).decode('utf-8', errors='replace')
    output = '\n'.join(repo_search.mask_secrets(line) for line in output.strip().split('\n'))[-12000:]
    return {'ok': code == 0, 'exitCode': code, 'timedOut': timed_out, 'output': output,
            'durationMs': int((time.monotonic() - started) * 1000)}


def commit(root_dir, session_id, message, author_name=''):
    path, meta = require_workspace(root_dir, session_id)
    message = str(message or '').strip()
    if not message or len(message) > 5000:
        raise DevWorkspaceError('Commit-Nachricht fehlt oder ist zu lang.')
    work_branch = meta.get('workBranch') or ''
    with repo_search._repo_lock('dev:' + session_id):
        if not work_branch or _current_branch(path) != work_branch:
            raise DevWorkspaceError('Bitte zuerst den Arbeits-Branch anlegen; auf dem Basis-Branch wird nicht committet.',
                                    status=409)
        _git(path, ['add', '-A'], timeout=60)
        if not _git(path, ['diff', '--cached', '--name-only'], timeout=60).strip():
            raise DevWorkspaceError('Keine Aenderungen zum Committen.', status=409)
        name = re.sub(r'[\r\n<>]', ' ', str(author_name or '').strip())[:100] or 'Projekt-Dashboard KI'
        _git(path, ['-c', 'user.name=' + name, '-c', 'user.email=' + COMMIT_EMAIL, '-c', 'commit.gpgsign=false',
                    'commit', '-q', '-m', message], timeout=60, action='Commit')
        sha = _head(path)
        stat = _git(path, ['show', '--numstat', '--format=', '--no-renames', sha], timeout=60)
    files = [line.split('\t', 2)[2] for line in stat.splitlines() if line.count('\t') >= 2]
    return {'ok': True, 'sha': sha, 'branch': work_branch, 'files': files}


def push(root_dir, session_id, token='', remote_base=repo_search.GITHUB_REMOTE_BASE):
    path, meta = require_workspace(root_dir, session_id)
    work_branch = meta.get('workBranch') or ''
    if not work_branch or work_branch == meta.get('baseBranch'):
        raise DevWorkspaceError('Push nur auf einen separaten Arbeits-Branch erlaubt.', status=409)
    with repo_search._repo_lock('dev:' + session_id):
        if _current_branch(path) != work_branch:
            raise DevWorkspaceError('Die Arbeitskopie steht nicht auf dem Arbeits-Branch.', status=409)
        url = _remote_url(remote_base, meta['owner'], meta['repo'])
        _git(path, ['push', '--porcelain', url, 'HEAD:refs/heads/' + work_branch], token=token, action='Push')
        head = _head(path)
    return {'ok': True, 'branch': work_branch, 'head': head}


def _github_request(method, endpoint, token, body=None):
    headers = {'Accept': 'application/vnd.github+json', 'User-Agent': 'projekt-dashboard-dev-studio',
               'Authorization': 'Bearer ' + token}
    data = None
    if body is not None:
        headers['Content-Type'] = 'application/json'
        data = json.dumps(body).encode('utf-8')
    request = urllib.request.Request(endpoint, data=data, method=method, headers=headers)
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.loads(response.read().decode('utf-8') or '{}')


def create_pull_request(root_dir, session_id, title, body, token, api_base=GITHUB_API_BASE):
    _path, meta = require_workspace(root_dir, session_id)
    if not token:
        raise DevWorkspaceError('Fuer einen Pull Request wird ein GitHub Token benoetigt.')
    work_branch = meta.get('workBranch') or ''
    if not work_branch or work_branch == meta.get('baseBranch'):
        raise DevWorkspaceError('Kein separater Arbeits-Branch vorhanden.', status=409)
    repo_path = '/repos/' + meta['owner'] + '/' + meta['repo'] + '/pulls'
    payload = {'title': str(title or work_branch).strip()[:250], 'head': work_branch, 'base': meta['baseBranch'],
               'body': str(body or '')[:60000]}
    try:
        result = _github_request('POST', api_base + repo_path, token, payload)
        return {'ok': True, 'created': True, 'number': result.get('number'), 'url': result.get('html_url', '')}
    except urllib.error.HTTPError as exc:
        details = exc.read().decode('utf-8', errors='ignore')
        try:
            parsed = json.loads(details)
            message = parsed.get('message') or details
            errors = ' '.join(str(item.get('message') or '') for item in parsed.get('errors') or [] if isinstance(item, dict))
        except ValueError:
            message, errors = details, ''
        if exc.code == 422 and 'already exists' in (message + ' ' + errors):
            query = '?state=open&head=' + meta['owner'] + ':' + work_branch
            existing = _github_request('GET', api_base + repo_path + query, token)
            if isinstance(existing, list) and existing:
                return {'ok': True, 'created': False, 'number': existing[0].get('number'),
                        'url': existing[0].get('html_url', '')}
        raise DevWorkspaceError('Pull Request fehlgeschlagen: ' + (message + ' ' + errors).strip(), status=502)
    except urllib.error.URLError as exc:
        raise DevWorkspaceError('GitHub API nicht erreichbar: ' + str(exc), status=502)


def remove_workspace(root_dir, session_id):
    path = _workspace_path(root_dir, session_id)
    with repo_search._repo_lock('dev:' + session_id):
        shutil.rmtree(path, ignore_errors=True)
        try:
            os.unlink(_meta_path(root_dir, session_id))
        except FileNotFoundError:
            pass


# Saved sessions: one JSON document per session below data/dev-sessions/<hash(projectId)>/.

def _project_dir(sessions_dir, project_id):
    project_id = str(project_id or '').strip()
    if not project_id or len(project_id) > 200:
        raise DevWorkspaceError('projectId fehlt.')
    return os.path.join(sessions_dir, hashlib.sha256(project_id.encode('utf-8')).hexdigest()[:32])


def save_session(sessions_dir, project_id, session):
    if not isinstance(session, dict):
        raise DevWorkspaceError('Sitzung fehlt.')
    session_id = validate_session_id(session.get('id'))
    if str(session.get('projectId') or '') != str(project_id):
        raise DevWorkspaceError('Sitzung gehoert zu einem anderen Projekt.')
    path = os.path.join(_project_dir(sessions_dir, project_id), session_id + '.json')
    with repo_search._repo_lock('saved-session:' + session_id):
        try:
            with open(path, encoding='utf-8') as handle:
                previous = json.load(handle)
        except FileNotFoundError:
            previous = None
        revision = previous.get('revision', 0) if previous else 0
        if session.get('revision', 0) != revision:
            raise DevWorkspaceError('Die Entwicklungssitzung wurde auf einem anderen Geraet geaendert. Bitte neu laden.', status=409)
        saved = dict(session, revision=revision + 1)
        document = json.dumps(saved, ensure_ascii=False)
        if len(document.encode('utf-8')) > MAX_SESSION_BYTES:
            raise DevWorkspaceError('Sitzung ist groesser als 8 MB.', status=413)
        _atomic_write(path, document)
    return {'ok': True, 'id': session_id, 'revision': saved['revision'], 'bytes': len(document.encode('utf-8'))}


def load_session(sessions_dir, project_id, session_id):
    path = os.path.join(_project_dir(sessions_dir, project_id), validate_session_id(session_id) + '.json')
    try:
        with open(path, 'r', encoding='utf-8') as handle:
            return json.load(handle)
    except FileNotFoundError:
        raise DevWorkspaceError('Sitzung nicht gefunden.', status=404)
    except ValueError:
        raise DevWorkspaceError('Sitzung ist beschaedigt.', status=500)


def list_sessions(sessions_dir, project_id):
    directory = _project_dir(sessions_dir, project_id)
    items = []
    try:
        names = [name for name in os.listdir(directory) if name.endswith('.json')]
    except FileNotFoundError:
        names = []
    for name in names:
        try:
            with open(os.path.join(directory, name), 'r', encoding='utf-8') as handle:
                session = json.load(handle)
        except (OSError, ValueError):
            continue
        if not isinstance(session, dict):
            continue
        plan = session.get('plan') if isinstance(session.get('plan'), dict) else {}
        steps = plan.get('steps') if isinstance(plan.get('steps'), list) else []
        settings = session.get('settings') if isinstance(session.get('settings'), dict) else {}
        items.append({'id': session.get('id'), 'title': str(session.get('title') or '')[:200],
                      'request': str(session.get('request') or '')[:400], 'status': session.get('status', ''),
                      'createdAt': session.get('createdAt', ''), 'updatedAt': session.get('updatedAt', ''),
                      'stepCount': len(steps),
                      'doneCount': sum(1 for step in steps if isinstance(step, dict) and step.get('status') == 'done'),
                      'workBranch': settings.get('workBranch', '')})
    items.sort(key=lambda item: str(item.get('updatedAt') or ''), reverse=True)
    return items[:MAX_LISTED_SESSIONS]


def delete_session(sessions_dir, workspaces_dir, project_id, session_id):
    session_id = validate_session_id(session_id)
    try:
        os.unlink(os.path.join(_project_dir(sessions_dir, project_id), session_id + '.json'))
    except FileNotFoundError:
        pass
    remove_workspace(workspaces_dir, session_id)
    return {'ok': True}
