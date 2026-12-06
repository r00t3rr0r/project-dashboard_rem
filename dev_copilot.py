"""GitHub Copilot as implementation engine for the AI development studio (KI-Entwicklung).

The Copilot SDK (``pip install microsoft-copilot-sdk``) runs the same agent loop as Copilot CLI on this server: it
reads, searches and edits files of a session's workspace clone on its own. The dashboard keeps control of everything
around it (plan, diff, syntax check, verification, commit, push), so Copilot never commits or touches the base branch.

Authentication uses the token of the GitHub CLI on the server (``gh auth token``; OAuth ``gho_`` tokens are supported,
classic ``ghp_`` tokens are not). Every tool use goes through ``decide_permission``: reads and writes only inside the
workspace and never in ``.git`` or secret files; shell commands only when the server allows running project code
(``PROJECT_DASHBOARD_DEV_CHECKS=1``) and never git commands that change the repository state; no web access, MCP
servers or memory. One background thread hosts an asyncio loop with a single Copilot connection; each development
session has at most one job whose events are buffered for polling by the browser.
"""

import asyncio
import os
import re
import shutil
import subprocess
import threading
import time

import repo_search

MAX_EVENTS = 2000
MAX_TEXT = 4000
JOB_TIMEOUT_SECONDS = 45 * 60
JOB_IDLE_CLOSE_SECONDS = 30 * 60
MODELS_CACHE_SECONDS = 600

_GIT_MUTATION = re.compile(r'(^|[\s;&|(])git\s+(?:-C\s+\S+\s+)?(commit|push|pull|fetch|checkout|switch|reset|rebase|merge|'
                           r'cherry-pick|revert|branch|tag|remote|config|stash|clean|restore|am|apply|worktree|gc|filter-branch)\b')
_PRIVILEGED = re.compile(r'(^|[\s;&|(])(sudo|su|doas|chmod\s+777|chown)\b')
_DROPPED_ENV_PREFIXES = ('PROJECT_DASHBOARD_', 'OLLAMA_', 'ANTHROPIC', 'OPENAI', 'AWS_', 'AZURE_', 'GOOGLE_', 'GH_', 'GITHUB_')
_SECRET_ENV = re.compile(r'TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE|CREDENTIAL', re.IGNORECASE)


class CopilotError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def sdk_available():
    try:
        import copilot  # noqa: F401
    except ImportError:
        return False
    return True


def github_token():
    """Token of the GitHub CLI on this server; never stored or sent to the browser."""
    gh = shutil.which('gh')
    if not gh:
        raise CopilotError('GitHub CLI (gh) ist auf dem Server nicht installiert.', status=503)
    proc = subprocess.run([gh, 'auth', 'token'], capture_output=True, text=True, timeout=20)
    token = proc.stdout.strip()
    if proc.returncode != 0 or not token:
        raise CopilotError('GitHub CLI ist nicht angemeldet. Auf dem Server "gh auth login" ausfuehren.', status=503)
    if token.startswith('ghp_'):
        raise CopilotError('Klassische Personal Access Tokens (ghp_) werden von Copilot nicht unterstuetzt.', status=503)
    return token


def runtime_env():
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(_DROPPED_ENV_PREFIXES) and not _SECRET_ENV.search(key)}
    env.update(GIT_TERMINAL_PROMPT='0', CI='1', COPILOT_TELEMETRY_DISABLED='true', PYTHONDONTWRITEBYTECODE='1')
    return env


def _inside(workspace, path):
    if not path:
        return False, ''
    root = os.path.realpath(workspace)
    full = os.path.realpath(path if os.path.isabs(path) else os.path.join(root, path))
    if full != root and not full.startswith(root + os.sep):
        return False, ''
    return True, os.path.relpath(full, root).replace(os.sep, '/')


def _path_policy(workspace, path, write):
    inside, rel = _inside(workspace, path)
    if not inside:
        return False, 'Zugriff ausserhalb der Arbeitskopie ist nicht erlaubt.'
    if rel == '.git' or rel.startswith('.git/'):
        return False, 'Das Git-Verzeichnis wird vom Dashboard verwaltet.'
    if rel != '.' and repo_search._SECRET_FILE.search(rel) and not repo_search._SECRET_FILE_ALLOWED.search(rel):
        return False, 'Geheimnis-Dateien (.env, Schluessel) sind gesperrt.'
    return True, ('Schreiben' if write else 'Lesen') + ': ' + rel


def decide_permission(kind, request, workspace, allow_shell):
    """Returns (allowed, reason) for a Copilot permission request."""
    if kind == 'read':
        return _path_policy(workspace, getattr(request, 'path', ''), False)
    if kind == 'write':
        return _path_policy(workspace, getattr(request, 'file_name', '') or getattr(request, 'path', ''), True)
    if kind == 'shell':
        command = str(getattr(request, 'full_command_text', '') or '')
        if not allow_shell:
            return False, ('Shell-Befehle sind auf diesem Server deaktiviert (PROJECT_DASHBOARD_DEV_CHECKS). '
                           'Das Dashboard prueft Syntax und Tests selbst; arbeite nur mit Datei-Werkzeugen.')
        if _GIT_MUTATION.search(command):
            return False, 'Git-Befehle, die den Stand veraendern, sind gesperrt: Commits und Pushes macht das Dashboard.'
        if _PRIVILEGED.search(command):
            return False, 'Privilegierte Befehle sind gesperrt.'
        for path in getattr(request, 'possible_paths', None) or []:
            if os.path.isabs(str(path)) and not _inside(workspace, str(path))[0] and not str(path).startswith(('/dev/', '/tmp/')):
                return False, 'Der Befehl greift auf Pfade ausserhalb der Arbeitskopie zu.'
        return True, 'Befehl: ' + command[:300]
    if kind in ('custom-tool', 'hook'):
        return True, kind
    labels = {'url': 'Webzugriffe', 'mcp': 'MCP-Server', 'memory': 'Copilot-Gedaechtnis'}
    return False, (labels.get(kind) or 'Diese Aktion') + ' ist in der KI-Entwicklung nicht freigegeben.'


def _short(value, limit=MAX_TEXT):
    text = value if isinstance(value, str) else ('' if value is None else str(value))
    return text if len(text) <= limit else text[:limit] + ' …'


def _tool_title(name, arguments, workspace=''):
    """Readable tool line; absolute workspace paths are shown relative to the working copy."""
    args = arguments if isinstance(arguments, dict) else {}
    for key in ('path', 'file_path', 'filePath', 'command', 'pattern', 'query', 'url'):
        if args.get(key):
            value = str(args[key])
            if workspace:
                for root in {os.path.realpath(workspace), os.path.abspath(workspace)}:
                    value = value.replace(root + os.sep, '').replace('cd ' + root + ' && ', '').replace(root, '.')
            return str(name) + ': ' + _short(value, 240)
    return str(name)


class Job:
    def __init__(self, session_id, workspace, model, allow_shell):
        self.session_id = session_id
        self.workspace = workspace
        self.model = model
        self.allow_shell = allow_shell
        self.status = 'starting'
        self.events = []
        self.seq = 0
        self.lock = threading.Lock()
        self.session = None
        self.turn_done = None
        self.started = time.time()
        self.last_activity = time.time()
        self.error = ''
        self.live = ''
        self.usage = {'input': 0, 'output': 0, 'requests': 0}
        self.turns = 0
        self.edited = []
        self.messages = []
        self.closed = False
        self.tools = {}

    def add(self, kind, title, detail='', ok=None):
        with self.lock:
            self.seq += 1
            self.events.append({'seq': self.seq, 't': int(time.time() * 1000), 'kind': kind, 'title': _short(title, 600),
                                'detail': _short(detail), 'ok': ok})
            if len(self.events) > MAX_EVENTS:
                del self.events[:len(self.events) - MAX_EVENTS]
            self.last_activity = time.time()

    def snapshot(self, since):
        with self.lock:
            return {'ok': True, 'status': self.status, 'model': self.model, 'error': self.error, 'seq': self.seq,
                    'events': [event for event in self.events if event['seq'] > since],
                    'live': _short(self.live, 1500), 'usage': dict(self.usage), 'turns': self.turns,
                    'edited': list(self.edited), 'lastMessage': self.messages[-1] if self.messages else '',
                    'elapsedSeconds': int(time.time() - self.started), 'shell': self.allow_shell}


class _Host:
    """Background asyncio loop with one shared Copilot connection."""

    def __init__(self):
        self.loop = None
        self.thread = None
        self.client = None
        self.client_lock = None
        self.models = (0.0, [])
        self.start_lock = threading.Lock()

    def ensure_loop(self):
        with self.start_lock:
            if self.loop and self.thread and self.thread.is_alive():
                return
            self.loop = asyncio.new_event_loop()
            self.thread = threading.Thread(target=self.loop.run_forever, daemon=True, name='copilot-host')
            self.thread.start()

    def call(self, coroutine, timeout=120):
        self.ensure_loop()
        return asyncio.run_coroutine_threadsafe(coroutine, self.loop).result(timeout)

    def submit(self, coroutine):
        self.ensure_loop()
        return asyncio.run_coroutine_threadsafe(coroutine, self.loop)

    async def get_client(self, base_directory):
        from copilot import CopilotClient, RuntimeConnection
        if self.client_lock is None:
            self.client_lock = asyncio.Lock()
        async with self.client_lock:
            if self.client is not None:
                return self.client
            os.makedirs(base_directory, exist_ok=True)
            client = CopilotClient(mode='coding-agent', github={'token': github_token()},
                                   runtime=RuntimeConnection.for_spawned_stdio(env=runtime_env(), base_directory=base_directory))
            await client.start()
            self.client = client
            return client

    async def reset_client(self):
        client, self.client = self.client, None
        if client is not None:
            try:
                await client.stop()
            except Exception:  # noqa: BLE001 - a broken runtime must not block a restart
                pass


_HOST = _Host()
_JOBS = {}
_JOBS_LOCK = threading.Lock()
_BASE_DIRECTORY = [os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'copilot-home')]


def configure(base_directory):
    _BASE_DIRECTORY[0] = base_directory


async def _status_async():
    client = await _HOST.get_client(_BASE_DIRECTORY[0])
    auth = await client.get_auth_status()
    cached_at, models = _HOST.models
    if not models or time.time() - cached_at > MODELS_CACHE_SECONDS:
        models = [{'id': str(getattr(model, 'id', '')), 'name': str(getattr(model, 'name', '') or getattr(model, 'id', ''))}
                  for model in await client.list_models()]
        _HOST.models = (time.time(), models)
    return {'authenticated': bool(getattr(auth, 'is_authenticated', False)), 'login': str(getattr(auth, 'login', '') or ''),
            'models': models}


def status():
    """Availability for the studio: SDK installed, gh token usable, Copilot login and models."""
    if not sdk_available():
        return {'ok': True, 'available': False, 'reason': 'Copilot SDK nicht installiert: pip install microsoft-copilot-sdk'}
    try:
        info = _HOST.call(_status_async(), timeout=120)
    except CopilotError as exc:
        return {'ok': True, 'available': False, 'reason': str(exc)}
    except Exception as exc:  # noqa: BLE001 - runtime download/auth problems are reported to the user
        _HOST.call(_HOST.reset_client(), timeout=30)
        return {'ok': True, 'available': False, 'reason': 'Copilot nicht erreichbar: ' + _short(str(exc), 300)}
    if not info['authenticated']:
        return {'ok': True, 'available': False, 'reason': 'Copilot-Anmeldung mit dem gh-Token fehlgeschlagen (Copilot-Abo pruefen).'}
    return dict(info, ok=True, available=True)


def _event_handler(job):
    from copilot.session_events import SessionEventType as T

    def on_event(event):
        if getattr(event, 'agent_id', None):
            return
        data = event.data
        kind = event.type
        if kind == T.ASSISTANT_MESSAGE_DELTA:
            job.live += str(getattr(data, 'delta_content', '') or '')
            job.last_activity = time.time()
        elif kind == T.ASSISTANT_MESSAGE:
            content = str(getattr(data, 'content', '') or '').strip()
            job.live = ''
            if content:
                job.messages.append(_short(content, 8000))
                job.add('message', _short(content.split('\n')[0], 300), content)
        elif kind == T.ASSISTANT_TURN_START:
            job.turns += 1
        elif kind == T.TOOL_EXECUTION_START:
            title = _tool_title(getattr(data, 'tool_name', 'Werkzeug'), getattr(data, 'arguments', None), job.workspace)
            job.tools[str(getattr(data, 'tool_call_id', '') or '')] = title
            job.add('tool', title)
        elif kind == T.TOOL_EXECUTION_COMPLETE:
            success = bool(getattr(data, 'success', False))
            error = getattr(data, 'error', None)
            result = getattr(data, 'result', None)
            detail = getattr(error, 'message', None) or error or getattr(result, 'content', None) or result or ''
            for edit in getattr(data, 'file_edits', None) or []:
                path = str(getattr(edit, 'path', '') or getattr(edit, 'file_name', '') or '')
                inside, rel = _inside(job.workspace, path)
                if inside and rel not in job.edited:
                    job.edited.append(rel)
            title = job.tools.pop(str(getattr(data, 'tool_call_id', '') or ''), 'Werkzeug')
            job.add('tool-result', ('Fertig: ' if success else 'Fehlgeschlagen: ') + title, _short(str(detail), 1500), ok=success)
        elif kind == T.ASSISTANT_USAGE:
            job.usage['input'] += int(getattr(data, 'input_tokens', 0) or 0)
            job.usage['output'] += int(getattr(data, 'output_tokens', 0) or 0)
            job.usage['requests'] += 1
            model = getattr(data, 'model', None)
            if model:
                job.model = str(model)
        elif kind == T.SESSION_ERROR:
            job.error = str(getattr(data, 'message', '') or 'Copilot-Fehler')
            job.add('error', job.error, str(getattr(data, 'remediation', '') or ''), ok=False)
        elif kind == T.ABORT:
            job.add('warn', 'Copilot-Anfrage abgebrochen.')
        elif kind == T.SESSION_IDLE:
            if job.turn_done is not None and not job.turn_done.is_set():
                _HOST.loop.call_soon_threadsafe(job.turn_done.set)
    return on_event


def _permission_handler(job):
    from copilot._generated.rpc import PermissionDecisionApproveOnce, PermissionDecisionReject

    def on_request(request, _invocation=None):
        kind = str(getattr(request, 'kind', '') or '')
        allowed, reason = decide_permission(kind, request, job.workspace, job.allow_shell)
        if kind != 'read' or not allowed:
            job.add('permission', ('Erlaubt – ' if allowed else 'Abgelehnt – ') + reason, '', ok=allowed)
        if kind == 'write' and allowed:
            inside, rel = _inside(job.workspace, getattr(request, 'file_name', '') or getattr(request, 'path', ''))
            if inside and rel not in job.edited:
                job.edited.append(rel)
        return PermissionDecisionApproveOnce() if allowed else PermissionDecisionReject(feedback=reason)
    return on_request


async def _run_turn(job, prompt):
    try:
        if job.session is None:
            client = await _HOST.get_client(_BASE_DIRECTORY[0])
            options = dict(working_directory=job.workspace,
                           permissions={'on_request': _permission_handler(job)},
                           mcp={'disabled_servers': ['github-mcp-server']},
                           git={'enable_host_git_operations': False, 'coauthor_enabled': False},
                           events={'streaming': True})
            if job.model and job.model != 'auto':
                options['model'] = job.model
            job.session = await client.create_session(**options)
            job.session.on(_event_handler(job))
            job.add('info', 'Copilot-Sitzung gestartet in der Arbeitskopie' + (' mit Modell ' + job.model if job.model else '') + '.')
        job.turn_done = asyncio.Event()
        job.status = 'running'
        job.error = ''
        await job.session.send(prompt)
        await asyncio.wait_for(job.turn_done.wait(), JOB_TIMEOUT_SECONDS)
        job.status = 'error' if job.error else 'idle'
        job.add('done' if not job.error else 'error', 'Copilot ist fertig.' if not job.error else 'Copilot meldet einen Fehler.',
                ok=not job.error)
    except asyncio.TimeoutError:
        job.status, job.error = 'error', 'Zeitlimit von ' + str(JOB_TIMEOUT_SECONDS // 60) + ' Minuten ueberschritten.'
        job.add('error', job.error, ok=False)
        await _abort_session(job)
    except asyncio.CancelledError:
        job.status = 'aborted'
        job.add('warn', 'Copilot wurde gestoppt.')
    except CopilotError as exc:
        job.status, job.error = 'error', str(exc)
        job.add('error', job.error, ok=False)
    except Exception as exc:  # noqa: BLE001 - SDK/runtime failures end the job with a readable message
        job.status, job.error = 'error', 'Copilot: ' + _short(str(exc), 500)
        job.add('error', job.error, ok=False)
        await _HOST.reset_client()
        job.session = None


async def _abort_session(job):
    if job.session is not None:
        try:
            await job.session.abort()
        except Exception:  # noqa: BLE001
            pass


async def _close_session(job):
    job.closed = True
    if job.session is not None:
        try:
            await job.session.disconnect()
        except Exception:  # noqa: BLE001
            pass
        job.session = None


def _reap_idle_jobs():
    now = time.time()
    with _JOBS_LOCK:
        stale = [key for key, job in _JOBS.items() if job.status != 'running' and now - job.last_activity > JOB_IDLE_CLOSE_SECONDS]
        jobs = [_JOBS.pop(key) for key in stale]
    for job in jobs:
        _HOST.submit(_close_session(job))


def run(session_id, workspace, prompt, model='', allow_shell=False, follow_up=False):
    """Starts Copilot on the workspace, or continues the existing Copilot session with ``follow_up``."""
    if not sdk_available():
        raise CopilotError('Copilot SDK nicht installiert: pip install microsoft-copilot-sdk', status=503)
    prompt = str(prompt or '').strip()
    if not prompt or len(prompt) > 200000:
        raise CopilotError('Auftrag fuer Copilot fehlt oder ist zu gross.')
    _reap_idle_jobs()
    with _JOBS_LOCK:
        job = _JOBS.get(session_id)
        if job and job.status in ('starting', 'running'):
            raise CopilotError('Copilot arbeitet fuer diese Sitzung bereits.', status=409)
        if not (follow_up and job and job.session is not None and job.workspace == workspace):
            if job:
                _HOST.submit(_close_session(job))
            job = Job(session_id, workspace, str(model or '').strip(), bool(allow_shell))
            _JOBS[session_id] = job
        job.status = 'starting'
        job.edited = []
    job.add('prompt', 'Auftrag an Copilot' + (' (Folgeauftrag)' if follow_up else ''), prompt)
    job.task = _HOST.submit(_run_turn(job, prompt))
    return {'ok': True, 'status': job.status, 'seq': job.seq}


def poll(session_id, since=0):
    with _JOBS_LOCK:
        job = _JOBS.get(session_id)
    if not job:
        return {'ok': True, 'status': 'none', 'events': [], 'seq': 0}
    return job.snapshot(int(since or 0))


def abort(session_id):
    with _JOBS_LOCK:
        job = _JOBS.get(session_id)
    if not job:
        return {'ok': True, 'status': 'none'}
    _HOST.submit(_abort_session(job))
    task = getattr(job, 'task', None)
    if task is not None and job.status in ('starting', 'running'):
        task.cancel()
    return {'ok': True, 'status': 'aborted'}


def close(session_id):
    with _JOBS_LOCK:
        job = _JOBS.pop(session_id, None)
    if job:
        _HOST.submit(_close_session(job))
    return {'ok': True}


def stop_all():
    with _JOBS_LOCK:
        jobs = list(_JOBS.values())
        _JOBS.clear()
    if not _HOST.loop:
        return
    try:
        for job in jobs:
            _HOST.call(_close_session(job), timeout=10)
        _HOST.call(_HOST.reset_client(), timeout=20)
    except Exception:  # noqa: BLE001 - best effort during shutdown
        pass
