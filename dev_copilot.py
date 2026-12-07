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

Specialised custom agents from ``copilot_agents/*.agent.md`` (adapted from github/awesome-copilot) lead each phase:
``implement`` (implementer), ``fix`` (debugger) and ``verify`` (reviewer); the others are offered as subagents. The
permission rules above apply to every agent and subagent alike.
"""

import asyncio
import base64
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.parse

import repo_search

MAX_EVENTS = 2000
MAX_EVENT_IMAGES = 8
MAX_TEXT = 4000
JOB_TIMEOUT_SECONDS = 45 * 60
JOB_IDLE_CLOSE_SECONDS = 30 * 60
MODELS_CACHE_SECONDS = 600

_GIT_MUTATION = re.compile(r'(^|[\s;&|(])git\s+(?:-C\s+\S+\s+)?(commit|push|pull|fetch|checkout|switch|reset|rebase|merge|'
                           r'cherry-pick|revert|branch|tag|remote|config|stash|clean|restore|am|apply|worktree|gc|filter-branch)\b')
_PRIVILEGED = re.compile(r'(^|[\s;&|(])(sudo|su|doas|chmod\s+777|chown)\b')
_DROPPED_ENV_PREFIXES = ('PROJECT_DASHBOARD_', 'OLLAMA_', 'ANTHROPIC', 'OPENAI', 'AWS_', 'AZURE_', 'GOOGLE_', 'GH_', 'GITHUB_')
_SECRET_ENV = re.compile(r'TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE|CREDENTIAL', re.IGNORECASE)

AGENTS_DIR = [os.path.join(os.path.dirname(os.path.abspath(__file__)), 'copilot_agents')]
ROLES = ('implement', 'fix', 'verify')
MAX_AGENT_PROMPT = 20000
_AGENT_NAME = re.compile(r'^[a-z0-9][a-z0-9-]{1,62}$')
_TOOL_NAME = re.compile(r'^[A-Za-z0-9_./*-]{1,80}$')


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


def _front_matter(text):
    """Splits ``---`` front matter (flat ``key: value`` lines) from the Markdown body."""
    if not text.startswith('---'):
        return {}, text
    end = text.find('\n---', 3)
    if end < 0:
        return {}, text
    meta = {}
    for line in text[3:end].splitlines():
        key, sep, value = line.partition(':')
        if sep and key.strip() and not key.startswith((' ', '\t', '#')):
            meta[key.strip().lower()] = value.strip().strip('\'"')
    return meta, text[end + 4:].lstrip('\n')


def _names(value):
    return [part.strip() for part in str(value or '').split(',') if part.strip()]


def load_agents(directory=None):
    """Custom agents of the studio (``*.agent.md``); invalid or duplicate definitions are skipped."""
    directory = directory or AGENTS_DIR[0]
    try:
        files = sorted(name for name in os.listdir(directory) if name.endswith('.agent.md'))
    except OSError:
        return []
    agents, seen = [], set()
    for file in files:
        try:
            with open(os.path.join(directory, file), encoding='utf-8') as handle:
                meta, prompt = _front_matter(handle.read())
        except (OSError, UnicodeDecodeError):
            continue
        name = meta.get('name', '')
        if not _AGENT_NAME.match(name) or name in seen or not prompt.strip() or len(prompt) > MAX_AGENT_PROMPT:
            continue
        seen.add(name)
        tools = [tool for tool in _names(meta.get('tools')) if _TOOL_NAME.match(tool)]
        agents.append({'name': name, 'displayName': _short(meta.get('display_name') or name, 80),
                       'description': _short(meta.get('description', ''), 400),
                       'primary': [role for role in _names(meta.get('primary')) if role in ROLES],
                       'subagent': [role for role in _names(meta.get('subagent')) if role in ROLES],
                       'tools': tools or None, 'browser': meta.get('browser', '').lower() == 'required',
                       'source': [url for url in _names(meta.get('source')) if url.startswith('https://')],
                       'prompt': prompt.strip(), 'file': file})
    return agents


def session_roles(mode):
    """Roles a session can switch between with follow-ups: verification sessions stay read-only."""
    return ('verify',) if mode == 'verify' else ('implement', 'fix')


def agent_setup(agents, role, mode, browser):
    """Custom agent definitions for a new session and the leading agent of each of its roles.

    Agents that need the browser tool are left out without it; ``infer`` (offered as subagent) follows the
    starting role."""
    roles = session_roles(mode)
    definitions, leads = [], {}
    for agent in agents:
        if (agent['browser'] and not browser) or not set(agent['primary'] + agent['subagent']) & set(roles):
            continue
        tools = agent['tools']
        if tools is not None and not browser:
            tools = [tool for tool in tools if tool != 'browser_check']
        definitions.append({'name': agent['name'], 'display_name': agent['displayName'], 'description': agent['description'],
                            'prompt': agent['prompt'], 'tools': tools, 'infer': role in agent['subagent']})
        for lead_role in agent['primary']:
            if lead_role in roles:
                leads.setdefault(lead_role, agent['name'])
    return definitions, leads


def public_agents(agents):
    return [{key: agent[key] for key in ('name', 'displayName', 'description', 'primary', 'subagent', 'browser', 'source')}
            for agent in agents]


def _inside(workspace, path):
    if not path:
        return False, ''
    root = os.path.realpath(workspace)
    full = os.path.realpath(path if os.path.isabs(path) else os.path.join(root, path))
    if full != root and not full.startswith(root + os.sep):
        return False, ''
    return True, os.path.relpath(full, root).replace(os.sep, '/')


def _path_policy(workspace, path, write, mode='implement', scratch=''):
    # Relative paths belong to the working copy (the agent's cwd); only absolute paths can point into the scratch dir.
    if scratch and path and os.path.isabs(str(path)) and _inside(scratch, path)[0]:
        rel = _inside(scratch, path)[1]
        return True, ('Schreiben' if write else 'Lesen') + ' (Scratch): ' + rel
    inside, rel = _inside(workspace, path)
    if not inside:
        return False, 'Zugriff ausserhalb der Arbeitskopie' + (' und des Scratch-Verzeichnisses' if scratch else '') + ' ist nicht erlaubt.'
    if rel == '.git' or rel.startswith('.git/'):
        return False, 'Das Git-Verzeichnis wird vom Dashboard verwaltet.'
    if rel != '.' and repo_search._SECRET_FILE.search(rel) and not repo_search._SECRET_FILE_ALLOWED.search(rel):
        return False, 'Geheimnis-Dateien (.env, Schluessel) sind gesperrt.'
    if write and mode == 'verify':
        return False, ('In der Pruefung wird die Arbeitskopie nicht veraendert. Lege temporaere Dateien (Vorschauseiten, '
                       'Testskripte) im Scratch-Verzeichnis an' + (': ' + scratch if scratch else '') + '; Korrekturen folgen nach Freigabe.')
    return True, ('Schreiben' if write else 'Lesen') + ': ' + rel


def _local_url(url, blocked_ports=()):
    """Local servers the agent started itself (127.0.0.1/localhost), except the dashboard's own port. Commands often
    name the port as a shell variable (``http://127.0.0.1:$PORT/``); such URLs are local as well."""
    parsed = urllib.parse.urlparse(str(url or ''))
    if parsed.scheme not in ('http', 'https') or (parsed.hostname or '') not in ('127.0.0.1', 'localhost', '::1'):
        return False
    try:
        port = parsed.port or (443 if parsed.scheme == 'https' else 80)
    except ValueError:
        return bool(re.search(r':\$\{?[A-Za-z_]\w*\}?$', parsed.netloc))
    return port not in blocked_ports


def decide_permission(kind, request, workspace, allow_shell, mode='implement', scratch='', blocked_ports=()):
    """Returns (allowed, reason) for a Copilot permission request."""
    if kind == 'read':
        return _path_policy(workspace, getattr(request, 'path', ''), False, mode, scratch)
    if kind == 'write':
        return _path_policy(workspace, getattr(request, 'file_name', '') or getattr(request, 'path', ''), True, mode, scratch)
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
            path = str(path)
            if (os.path.isabs(path) and not _inside(workspace, path)[0] and not (scratch and _inside(scratch, path)[0])
                    and not path.startswith(('/dev/', '/tmp/'))):
                return False, 'Der Befehl greift auf Pfade ausserhalb der Arbeitskopie zu.'
        return True, 'Befehl: ' + command[:300]
    if kind in ('custom-tool', 'hook'):
        return True, kind
    if kind == 'url' and allow_shell and _local_url(getattr(request, 'url', ''), blocked_ports):
        return True, 'Lokaler Server: ' + str(getattr(request, 'url', ''))[:300]
    labels = {'url': 'Webzugriffe', 'mcp': 'MCP-Server', 'memory': 'Copilot-Gedaechtnis'}
    if kind == 'url':
        return False, ('Webzugriff auf ' + str(getattr(request, 'url', ''))[:200] + ' ist nicht freigegeben – erlaubt sind nur lokal '
                       'gestartete Server (127.0.0.1/localhost, nicht der Dashboard-Port)' + ('' if allow_shell else ' bei freigegebenen Befehlen') + '.')
    return False, (labels.get(kind) or 'Diese Aktion') + ' ist in der KI-Entwicklung nicht freigegeben.'


def _short(value, limit=MAX_TEXT):
    text = value if isinstance(value, str) else ('' if value is None else str(value))
    return text if len(text) <= limit else text[:limit] + ' …'


def _tail(value, limit):
    text = value if isinstance(value, str) else ('' if value is None else str(value))
    return text if len(text) <= limit else '… ' + text[-limit:]


# Tool names of the Copilot agent grouped like the activity lines of Copilot Chat (reads, searches, edits, commands).
_TOOL_ACTIONS = (
    ('intent', {'report_intent'}),
    ('read', {'view', 'read', 'read_file', 'show_file', 'cat'}),
    ('search', {'grep', 'glob', 'rg', 'search', 'find', 'ls', 'list_dir', 'list_directory', 'file_search', 'search_code'}),
    ('create', {'create', 'create_file', 'write_file'}),
    ('delete', {'delete', 'delete_file', 'remove_file'}),
    ('edit', {'edit', 'str_replace', 'insert', 'apply_patch', 'multi_edit', 'replace', 'write'}),
    ('shell', {'bash', 'shell', 'powershell', 'run_command', 'read_bash', 'write_bash', 'stop_bash', 'list_bash'}),
    ('todo', {'update_todo', 'todo', 'todo_write', 'manage_todo_list'}),
    ('browser', {'browser_check'}),
    ('agent', {'task', 'read_agent', 'write_agent', 'list_agents'}),
)


def _tool_action(name, arguments=None):
    tool = str(name or '').lower()
    args = arguments if isinstance(arguments, dict) else {}
    if tool == 'str_replace_editor':
        return {'view': 'read', 'create': 'create'}.get(str(args.get('command') or ''), 'edit')
    for action, names in _TOOL_ACTIONS:
        if tool in names:
            return action
    return 'other'


def _tool_target(arguments, workspace='', scratch=''):
    """Main argument of a tool call (path, command, pattern …); absolute workspace paths become relative."""
    args = arguments if isinstance(arguments, dict) else {}
    for key in ('path', 'file_path', 'filePath', 'command', 'pattern', 'query', 'url', 'agent_type', 'agent_id', 'description'):
        if args.get(key):
            value = _relative_text(str(args[key]), workspace, scratch)
            if workspace:
                value = value.replace('cd . && ', '')
            return _short(value, 240)
    return ''


def _tool_title(name, arguments, workspace='', scratch=''):
    """Readable tool line; absolute workspace paths are shown relative to the working copy."""
    target = _tool_target(arguments, workspace, scratch)
    return str(name) + (': ' + target if target else '')


def _relative_text(text, workspace, scratch=''):
    """Shows absolute working-copy paths in tool output and diffs (``a/<root>/x`` too) relative to the working copy;
    paths in the run's scratch directory become ``scratch/…``."""
    text = str(text or '')
    if not text:
        return text
    if scratch:
        for root in sorted({os.path.realpath(scratch), os.path.abspath(scratch)}, key=len, reverse=True):
            text = text.replace('file://' + root, 'scratch').replace(root, 'scratch')
    if workspace:
        for root in sorted({os.path.realpath(workspace), os.path.abspath(workspace)}, key=len, reverse=True):
            text = (text.replace('a' + root + os.sep, 'a/').replace('b' + root + os.sep, 'b/').replace(root + os.sep, '')
                    .replace(root, '.'))
    return text


def _edit_preview(action, arguments):
    """Diff-like preview from the call arguments, used when the tool result carries no diff."""
    args = arguments if isinstance(arguments, dict) else {}
    old, new = args.get('old_str'), args.get('new_str')
    if action == 'create' and isinstance(args.get('file_text'), str):
        old, new = '', args['file_text']
    if not isinstance(new, str) or (old is not None and not isinstance(old, str)):
        return ''
    lines = ['-' + line for line in (old or '').split('\n') if old] + ['+' + line for line in new.split('\n')]
    return _short('\n'.join(lines), 6000)


class Job:
    def __init__(self, session_id, workspace, model, allow_shell, mode='implement', scratch='', browser=False, blocked_ports=(),
                 role='implement', agents=None):
        self.session_id = session_id
        self.workspace = workspace
        self.model = model
        self.allow_shell = allow_shell
        self.mode = mode
        self.scratch = scratch
        self.browser = browser
        self.blocked_ports = tuple(blocked_ports or ())
        self.role = role
        # None: specialised agents switched off; otherwise the loaded agent files of this session.
        self.agent_files = agents
        self.agent_definitions, self.agent_leads = agent_setup(agents, role, mode, browser) if agents else ([], {})
        self.agent = ''
        self.images = {}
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
        self.reasoning = ''
        self.last_thought = ''
        self.intent = ''

    def add(self, kind, title, detail='', ok=None, **extra):
        with self.lock:
            self.seq += 1
            event = {'seq': self.seq, 't': int(time.time() * 1000), 'kind': kind, 'title': _short(title, 600),
                     'detail': _short(detail), 'ok': ok}
            event.update({key: value for key, value in extra.items() if value not in (None, '', [])})
            self.events.append(event)
            if len(self.events) > MAX_EVENTS:
                del self.events[:len(self.events) - MAX_EVENTS]
            if event.get('image'):
                # Screenshots are large: only the most recent ones stay in the event buffer.
                with_images = [item for item in self.events if item.get('image')]
                for item in with_images[:-MAX_EVENT_IMAGES]:
                    item.pop('image', None)
            self.last_activity = time.time()

    def flush_reasoning(self):
        """Turns streamed thoughts into a reasoning event (models without a final reasoning event)."""
        text, self.reasoning = self.reasoning.strip(), ''
        self.thought(text)

    def thought(self, text, **extra):
        # Chunked assistant messages repeat the same reasoning; every thought is shown once.
        text = str(text or '').strip()
        if text and text != self.last_thought:
            self.last_thought = text
            self.add('reasoning', text.split('\n')[0], _short(text, 8000), **extra)

    def snapshot(self, since):
        with self.lock:
            running = [{'id': key, 'output': _tail(tool.get('output', ''), 2000), 'progress': tool.get('progress', '')}
                       for key, tool in list(self.tools.items()) if tool.get('output') or tool.get('progress')]
            return {'ok': True, 'status': self.status, 'model': self.model, 'error': self.error, 'seq': self.seq,
                    'events': [event for event in self.events if event['seq'] > since],
                    'live': _tail(self.live, 3000), 'reasoning': _tail(self.reasoning, 4000), 'intent': self.intent,
                    'running': running, 'usage': dict(self.usage), 'turns': self.turns,
                    'edited': list(self.edited), 'lastMessage': self.messages[-1] if self.messages else '',
                    'elapsedSeconds': int(time.time() - self.started), 'shell': self.allow_shell, 'mode': self.mode,
                    'browser': self.browser, 'role': self.role, 'agent': self.agent_label(self.agent),
                    'agents': self.agent_files is not None}

    def agent_label(self, name):
        for agent in self.agent_files or []:
            if agent['name'] == name:
                return agent['displayName']
        return name or ''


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
    """Availability for the studio: SDK installed, gh token usable, Copilot login, models and specialised agents."""
    agents = public_agents(load_agents())
    if not sdk_available():
        return {'ok': True, 'available': False, 'reason': 'Copilot SDK nicht installiert: pip install microsoft-copilot-sdk', 'agents': agents}
    try:
        info = _HOST.call(_status_async(), timeout=120)
    except CopilotError as exc:
        return {'ok': True, 'available': False, 'reason': str(exc), 'agents': agents}
    except Exception as exc:  # noqa: BLE001 - runtime download/auth problems are reported to the user
        _HOST.call(_HOST.reset_client(), timeout=30)
        return {'ok': True, 'available': False, 'reason': 'Copilot nicht erreichbar: ' + _short(str(exc), 300), 'agents': agents}
    if not info['authenticated']:
        return {'ok': True, 'available': False, 'reason': 'Copilot-Anmeldung mit dem gh-Token fehlgeschlagen (Copilot-Abo pruefen).',
                'agents': agents}
    return dict(info, ok=True, available=True, agents=agents)


def _subagent_event(job, kind, data, types):
    name = str(getattr(data, 'agent_display_name', '') or getattr(data, 'agent_name', '') or 'Subagent')
    extra = dict(id=str(getattr(data, 'tool_call_id', '') or ''), agent=str(getattr(data, 'agent_name', '') or ''))
    if kind == types.SUBAGENT_STARTED:
        job.add('agent', 'Subagent ' + name + ' übernimmt', str(getattr(data, 'agent_description', '') or ''), phase='start', **extra)
    elif kind == types.SUBAGENT_COMPLETED:
        calls, tokens = getattr(data, 'total_tool_calls', None), getattr(data, 'total_tokens', None)
        facts = [str(calls) + ' Werkzeugaufrufe' if calls is not None else '', str(tokens) + ' Tokens' if tokens is not None else '',
                 str(getattr(data, 'model', '') or '')]
        job.add('agent', 'Subagent ' + name + ' fertig', ' · '.join(fact for fact in facts if fact), ok=True, phase='done', **extra)
    else:
        job.add('agent', 'Subagent ' + name + ' fehlgeschlagen', str(getattr(data, 'error', '') or ''), ok=False, phase='failed', **extra)


def _event_handler(job):
    from copilot.session_events import SessionEventType as T
    subagent_kinds = (T.SUBAGENT_STARTED, T.SUBAGENT_COMPLETED, T.SUBAGENT_FAILED)

    def on_event(event):
        data = event.data
        kind = event.type
        if kind in subagent_kinds:
            _subagent_event(job, kind, data, T)
            return
        # Inner turns of subagents stay out of the feed; their start and result are shown above.
        if getattr(event, 'agent_id', None):
            return
        if kind == T.ASSISTANT_REASONING_DELTA:
            job.reasoning += str(getattr(data, 'delta_content', '') or '')
            job.last_activity = time.time()
        elif kind == T.ASSISTANT_REASONING:
            content = str(getattr(data, 'content', '') or '').strip()
            job.reasoning = content or job.reasoning
            job.flush_reasoning()
        elif kind == T.ASSISTANT_INTENT:
            intent = str(getattr(data, 'intent', '') or '').strip()
            if intent and intent != job.intent:
                job.intent = intent
                job.add('intent', intent)
        elif kind == T.ASSISTANT_MESSAGE_DELTA:
            job.flush_reasoning()
            job.live += str(getattr(data, 'delta_content', '') or '')
            job.last_activity = time.time()
        elif kind == T.ASSISTANT_MESSAGE:
            if not job.reasoning.strip():
                job.reasoning = str(getattr(data, 'reasoning_text', '') or '')
            job.flush_reasoning()
            content = str(getattr(data, 'content', '') or '').strip()
            job.live = ''
            if content and getattr(data, 'tool_requests', None):
                # Text that accompanies tool calls is the agent explaining its next move: shown as a thought.
                job.thought(content, preamble=True)
            elif content:
                job.messages.append(_short(content, 8000))
                job.add('message', _short(content.split('\n')[0], 300), content)
        elif kind == T.ASSISTANT_TURN_START:
            job.turns += 1
        elif kind == T.TOOL_EXECUTION_START:
            job.flush_reasoning()
            name = str(getattr(data, 'tool_name', '') or 'Werkzeug')
            arguments = getattr(data, 'arguments', None)
            action = _tool_action(name, arguments)
            call_id = str(getattr(data, 'tool_call_id', '') or '')
            title = _tool_title(name, arguments, job.workspace, job.scratch)
            job.tools[call_id] = {'title': title, 'action': action, 'preview': _edit_preview(action, arguments)}
            if action != 'intent':
                job.add('tool', title, id=call_id, tool=name, action=action, target=_tool_target(arguments, job.workspace, job.scratch))
        elif kind == T.TOOL_SHELL_OUTPUT or kind == T.TOOL_EXECUTION_PROGRESS:
            tool = job.tools.get(str(getattr(data, 'tool_call_id', '') or ''))
            if tool is not None:
                if kind == T.TOOL_SHELL_OUTPUT:
                    tool['output'] = _tail(tool.get('output', '') + str(getattr(data, 'text', '') or ''), 4000)
                else:
                    tool['progress'] = _short(str(getattr(data, 'progress_message', '') or ''), 300)
                job.last_activity = time.time()
        elif kind == T.TOOL_EXECUTION_COMPLETE:
            success = bool(getattr(data, 'success', False))
            error = getattr(data, 'error', None)
            result = getattr(data, 'result', None)
            detail = getattr(error, 'message', None) or error or getattr(result, 'content', None) or result or ''
            edits = []
            for edit in getattr(data, 'file_edits', None) or []:
                path = str(getattr(edit, 'path', '') or getattr(edit, 'file_name', '') or '')
                inside, rel = _inside(job.workspace, path)
                if inside:
                    edit_kind = getattr(edit, 'kind', '')
                    edits.append({'kind': str(getattr(edit_kind, 'value', edit_kind) or 'edit'), 'path': rel})
                    if rel not in job.edited:
                        job.edited.append(rel)
            call_id = str(getattr(data, 'tool_call_id', '') or '')
            tool = job.tools.pop(call_id, None) or {'title': 'Werkzeug', 'action': 'other'}
            if tool['action'] == 'intent':
                return
            diff = ''
            if tool['action'] in ('edit', 'create', 'delete') or edits:
                diff = str(getattr(result, 'detailed_content', '') or '') if result is not None else ''
                diff = _short(_relative_text(diff, job.workspace, job.scratch).strip('\n'), 6000) if diff.strip() else tool.get('preview', '')
            shell = getattr(data, 'shell_execution', None)
            exit_code = getattr(shell, 'exit_code', None) if shell is not None else None
            job.add('tool-result', ('Fertig: ' if success else 'Fehlgeschlagen: ') + tool['title'],
                    _short(_relative_text(detail, job.workspace, job.scratch), 1500), ok=success, id=call_id, action=tool['action'], diff=diff,
                    edits=edits, output=_tail(_relative_text(tool.get('output', ''), job.workspace, job.scratch), 3000), exitCode=exit_code,
                    image=job.images.pop(call_id, ''))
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
            job.flush_reasoning()
            if job.turn_done is not None and not job.turn_done.is_set():
                _HOST.loop.call_soon_threadsafe(job.turn_done.set)
    return on_event


def _permission_handler(job):
    from copilot._generated.rpc import PermissionDecisionApproveOnce, PermissionDecisionReject

    def on_request(request, _invocation=None):
        kind = str(getattr(request, 'kind', '') or '')
        allowed, reason = decide_permission(kind, request, job.workspace, job.allow_shell, job.mode, job.scratch, job.blocked_ports)
        if kind != 'read' or not allowed:
            job.add('permission', ('Erlaubt – ' if allowed else 'Abgelehnt – ') + _relative_text(reason, job.workspace, job.scratch), '', ok=allowed)
        if kind == 'write' and allowed:
            inside, rel = _inside(job.workspace, getattr(request, 'file_name', '') or getattr(request, 'path', ''))
            if inside and rel not in job.edited:
                job.edited.append(rel)
        return PermissionDecisionApproveOnce() if allowed else PermissionDecisionReject(feedback=reason)
    return on_request


def _browser_report_text(report):
    lines = ['Seite: ' + report.get('finalUrl', report.get('url', '')) + (' (HTTP ' + str(report['status']) + ')' if report.get('status') else ''),
             'Titel: ' + report.get('title', '')]
    for step in report.get('steps', []):
        lines.append('Schritt ' + str(step['index'] + 1) + ' ' + step['action'] + ' ' + step.get('target', '') + ': ' + step['status']
                     + (' – ' + step['error'] if step.get('error') else ''))
    if report.get('pageErrors'):
        lines.append('JavaScript-Fehler:\n- ' + '\n- '.join(report['pageErrors'][:10]))
    if report.get('console'):
        lines.append('Konsole:\n- ' + '\n- '.join(item['type'] + ': ' + item['text'] for item in report['console'][:15]))
    if report.get('network'):
        lines.append('Fehlgeschlagene Anfragen:\n- ' + '\n- '.join(
            item['method'] + ' ' + item['url'] + ' -> ' + str(item.get('status') or item.get('error')) for item in report['network'][:15]))
    if not (report.get('pageErrors') or report.get('console') or report.get('network')):
        lines.append('Keine Konsolen-, JavaScript- oder Netzwerkfehler.')
    lines.append('Sichtbarer Text (Auszug):\n' + report.get('text', ''))
    return '\n'.join(lines)


def _browser_tool(job):
    """Custom Copilot tool: opens a local page headless (Playwright) and returns screenshot, text and errors."""
    from typing import List, Optional

    from pydantic import BaseModel, Field

    from copilot.tools import ToolBinaryResult, ToolResult, define_tool

    import dev_browser

    class BrowserStep(BaseModel):
        action: str = Field(description='Eine von: ' + ', '.join(dev_browser.ACTIONS))
        selector: Optional[str] = Field(default=None, description='CSS-/Playwright-Selektor fuer click, fill, press, select, check, waitFor, expectVisible, expectHidden, expectText')
        value: Optional[str] = Field(default=None, description='Wert fuer fill/select, erwarteter Text oder Wartezeit in ms')
        text: Optional[str] = Field(default=None, description='Erwarteter Text fuer expectText/expectUrl')
        key: Optional[str] = Field(default=None, description='Taste fuer press, z. B. Enter')
        path: Optional[str] = Field(default=None, description='Pfad fuer goto, z. B. /settings (nur bei http-Seiten)')

    class BrowserCheckParams(BaseModel):
        url: str = Field(description='http://127.0.0.1:<port>/pfad eines lokal gestarteten Servers oder Pfad einer HTML-Datei '
                                     'in der Arbeitskopie bzw. im Scratch-Verzeichnis')
        steps: List[BrowserStep] = Field(default_factory=list, description='Optionale Interaktionen nach dem Laden')
        full_page: bool = Field(default=False, description='Ganze Seite statt nur des sichtbaren Bereichs aufnehmen')

    roots = [root for root in (job.workspace, job.scratch) if root]

    async def handler(params, invocation):
        steps = [step.model_dump(exclude_none=True) for step in params.steps]
        try:
            report = await asyncio.to_thread(dev_browser.inspect_page, params.url, steps, roots, params.full_page, job.blocked_ports)
        except dev_browser.BrowserError as exc:
            return ToolResult(text_result_for_llm=str(exc), result_type='failure', error=str(exc))
        image = base64.b64encode(report.pop('screenshot', b'')).decode('ascii')
        if image:
            job.images[str(invocation.tool_call_id or '')] = 'data:image/jpeg;base64,' + image
        failed = report.get('pageErrors') or any(step['status'] == 'failed' for step in report.get('steps', []))
        return ToolResult(text_result_for_llm=_browser_report_text(report), result_type='success',
                          binary_results_for_llm=[ToolBinaryResult(data=image, mime_type='image/jpeg', type='image',
                                                                   description='Screenshot von ' + report.get('finalUrl', ''))] if image else None,
                          session_log=('Fehler auf der Seite' if failed else 'Seite geprueft'))

    return define_tool('browser_check', handler=handler, params_type=BrowserCheckParams, skip_permission=True,
                       description=('Oeffnet eine lokale Webseite in einem Headless-Chromium auf dem Server, fuehrt optionale '
                                    'Schritte aus und liefert Screenshot, Titel, sichtbaren Text sowie Konsolen-, JavaScript- '
                                    'und Netzwerkfehler. Fuer die Pruefung von Oberflaechen, Vorschauseiten und gestarteten Servern.'))


def _environment_notes(job):
    """Facts about this server the prompt from the browser cannot know: scratch directory, shell and browser."""
    notes = ['## Umgebung (Dashboard-Server)']
    if job.scratch:
        notes.append('- Scratch-Verzeichnis fuer temporaere Dateien (Vorschauseiten, Testskripte, Logs): ' + job.scratch
                     + ' – wird danach geloescht und nie committet. Lege dort alles Temporaere an, nicht in der Arbeitskopie.')
    if job.allow_shell:
        notes.append('- Shell-Befehle sind erlaubt (Tests, Build, Linter, Skripte, lokale Server). Starte Server nur auf 127.0.0.1 mit '
                     'einem freien Port im Hintergrund und beende alles, was du gestartet hast, bevor du fertig bist.')
    if job.browser:
        notes.append('- Werkzeug browser_check: oeffnet http://127.0.0.1:<port>/… oder eine HTML-Datei der Arbeitskopie/des '
                     'Scratch-Verzeichnisses und liefert Screenshot, sichtbaren Text und Fehler. Pruefe Oberflaechen damit aktiv.')
    if job.mode == 'verify':
        notes.append('- Pruefmodus: Dateien der Arbeitskopie werden nicht geaendert (Schreiben dort ist gesperrt).')
    return '\n'.join(notes) if len(notes) > 1 else ''


async def _create_session(client, job, options):
    """Creates the session; options the runtime rejects (reasoning summaries, custom agents) are dropped step by step."""
    attempts = [dict(options, inference={'reasoning_summary': 'detailed'}), dict(options)]
    if 'agents' in options:
        attempts.append({key: value for key, value in options.items() if key != 'agents'})
    for index, attempt in enumerate(attempts):
        try:
            session = await client.create_session(**attempt)
        except Exception as exc:  # noqa: BLE001
            if index == len(attempts) - 1:
                raise
            last_error = exc
            continue
        if 'agents' in options and 'agents' not in attempt:
            job.agent_definitions, job.agent_leads = [], {}
            job.add('warn', 'Spezialisierte Copilot-Agents konnten nicht geladen werden – es arbeitet der Standard-Agent.',
                    _short(str(last_error), 500))
        return session


async def _select_agent(job):
    """Hands a follow-up to the agent leading its role (e.g. debugger after the implementer)."""
    wanted = job.agent_leads.get(job.role, '')
    if not job.agent_definitions or wanted == job.agent:
        return
    from copilot._generated.rpc import AgentSelectRequest
    try:
        if wanted:
            await job.session.rpc.agent.select(AgentSelectRequest(name=wanted))
        else:
            await job.session.rpc.agent.deselect()
    except Exception as exc:  # noqa: BLE001 - the session keeps working with the previous agent
        job.add('warn', 'Agentwechsel nicht möglich – ' + (job.agent_label(job.agent) or 'Standard-Agent') + ' arbeitet weiter.',
                _short(str(exc), 300))
        return
    job.agent = wanted
    job.add('agent', 'Agent: ' + (job.agent_label(wanted) or 'Standard-Agent'), phase='lead', agent=wanted, role=job.role)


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
            if job.browser:
                options['tools'] = {'definitions': [_browser_tool(job)]}
            if job.agent_definitions:
                options['agents'] = {'definitions': job.agent_definitions}
                if job.agent_leads.get(job.role):
                    options['agents']['selected'] = job.agent_leads[job.role]
            job.session = await _create_session(client, job, options)
            job.session.on(_event_handler(job))
            job.add('info', 'Copilot-Sitzung gestartet in der Arbeitskopie' + (' mit Modell ' + job.model if job.model else '') + '.')
            if job.agent_definitions:
                job.agent = job.agent_leads.get(job.role, '')
                helpers = [item['display_name'] for item in job.agent_definitions if item['infer']]
                job.add('agent', 'Agent: ' + (job.agent_label(job.agent) or 'Standard-Agent'),
                        ('Subagents: ' + ', '.join(helpers)) if helpers else '', phase='lead', agent=job.agent, role=job.role)
        else:
            await _select_agent(job)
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
    if job.scratch:
        shutil.rmtree(job.scratch, ignore_errors=True)


def _reap_idle_jobs():
    now = time.time()
    with _JOBS_LOCK:
        stale = [key for key, job in _JOBS.items() if job.status != 'running' and now - job.last_activity > JOB_IDLE_CLOSE_SECONDS]
        jobs = [_JOBS.pop(key) for key in stale]
    for job in jobs:
        _HOST.submit(_close_session(job))


def run(session_id, workspace, prompt, model='', allow_shell=False, follow_up=False, mode='implement', scratch_root='',
        browser=False, blocked_ports=(), role='', agents=True):
    """Starts Copilot on the workspace, or continues the existing Copilot session with ``follow_up``.

    ``mode='verify'`` keeps the working copy read-only for an active check; ``scratch_root`` gets a per-job directory for
    temporary files (preview pages, test scripts); ``browser`` registers the browser_check tool (needs ``allow_shell``,
    because the page runs project code). ``role`` (``implement``/``fix``; ``verify`` in verify mode) picks the leading
    specialised agent, a follow-up with another role switches to it; ``agents=False`` keeps Copilot's default agent."""
    if not sdk_available():
        raise CopilotError('Copilot SDK nicht installiert: pip install microsoft-copilot-sdk', status=503)
    prompt = str(prompt or '').strip()
    if not prompt or len(prompt) > 200000:
        raise CopilotError('Auftrag fuer Copilot fehlt oder ist zu gross.')
    mode = 'verify' if mode == 'verify' else 'implement'
    role = 'verify' if mode == 'verify' else ('fix' if role == 'fix' else 'implement')
    agents = bool(agents)
    browser = bool(browser and allow_shell)
    _reap_idle_jobs()
    with _JOBS_LOCK:
        job = _JOBS.get(session_id)
        if job and job.status in ('starting', 'running'):
            raise CopilotError('Copilot arbeitet fuer diese Sitzung bereits.', status=409)
        fresh = not (follow_up and job and job.session is not None and job.workspace == workspace and job.mode == mode
                     and (job.agent_files is not None) == agents)
        if fresh:
            if job:
                _HOST.submit(_close_session(job))
            scratch = ''
            if scratch_root:
                scratch = os.path.join(scratch_root, session_id + '-' + format(int(time.time() * 1000), 'x'))
                os.makedirs(scratch, exist_ok=True)
            job = Job(session_id, workspace, str(model or '').strip(), bool(allow_shell), mode, scratch, browser, blocked_ports,
                      role, load_agents() if agents else None)
            _JOBS[session_id] = job
        job.role = role
        job.status = 'starting'
        job.edited = []
        job.live, job.reasoning, job.intent = '', '', ''
    if fresh:
        notes = _environment_notes(job)
        if notes:
            prompt = prompt + '\n\n' + notes
    job.add('prompt', 'Auftrag an Copilot' + (' (Folgeauftrag)' if follow_up and not fresh else ''), prompt)
    job.task = _HOST.submit(_run_turn(job, prompt))
    return {'ok': True, 'status': job.status, 'seq': job.seq, 'mode': job.mode, 'shell': job.allow_shell, 'browser': job.browser,
            'role': job.role, 'agents': job.agent_files is not None}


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
