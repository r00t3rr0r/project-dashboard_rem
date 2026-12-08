"""Isolated runtime of a project under development (KI-Entwicklung › Prüfung).

Starts the project's app from a session working copy as its own process group on a free 127.0.0.1 port, with an
environment stripped of dashboard settings and secrets. HTTP requests from the verification step are only sent to
that port and never follow redirects, so tests cannot reach other hosts. Runtimes stop on request, when idle for
IDLE_SECONDS, or when the dashboard server exits; stopping ends the whole process tree of the project (also services
that left the process group) and releases the port. Running project code is only allowed when the server enables it
(PROJECT_DASHBOARD_DEV_CHECKS=1, checked by the caller).

Before the start the instance is prepared for use: a missing .env is created from the project's template (placeholder
secrets get random test values), test environment variables are applied and a setup command and/or seed script creates
schema, test data and test logins. Setup runs once per configuration (marker in .git). Files created by installation,
preparation or start are excluded locally via .git/info/exclude, so test data never ends up in a commit.
"""

import atexit
import collections
import contextlib
import hashlib
import http.client
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import threading
import time

import dev_testdata
import repo_search

MAX_RUNTIMES = 3
IDLE_SECONDS = 30 * 60
READY_TIMEOUT_SECONDS = 120
# Once the port accepts connections, the first response may take long (dev servers compile on demand).
PROBE_TIMEOUT_SECONDS = 30
INSTALL_TIMEOUT_SECONDS = 900
MAX_LOG_LINES = 600
MAX_BODY_CHARS = 30000
MAX_REQUEST_BODY = 200 * 1024
METHODS = ('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS')
MAX_ENV_VARS = 60
MAX_SCRIPT_CHARS = 40000
ENV_TEMPLATES = ('.env.example', '.env.sample', '.env.template', '.env.dist', '.env.defaults', 'example.env', '.env.local.example')
SCRIPT_RUNNERS = {'python': ('py', 'python3'), 'node': ('js', 'node'), 'bash': ('sh', 'bash')}
SCRIPT_DIR = '.pd-testdata'
SETUP_MARKER = os.path.join('.git', 'pd-testdata.json')
_EXCLUDE_MARKER = '# Prüfserver: Testdaten und Laufzeitdateien'
_RESERVED_ENV = ('PORT', 'HOST', 'HOSTNAME', 'BIND', 'PATH', 'HOME', 'PYTHONPATH', 'NODE_OPTIONS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES')
_PLACEHOLDER = re.compile(r'^$|change|your|replace|xxx|todo|example|secret$|<|\*\*\*', re.IGNORECASE)
_SECRETISH = re.compile(r'SECRET|KEY|TOKEN|SALT|PASSWORD|PASSWD|PEPPER|SIGNING|ENCRYPT', re.IGNORECASE)
_SECRET_ENV = re.compile(r'(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE|CREDENTIAL|AUTH)', re.IGNORECASE)
_DROPPED_ENV_PREFIXES = ('PROJECT_DASHBOARD_', 'OLLAMA_', 'GITHUB_', 'GH_', 'AWS_', 'AZURE_', 'GOOGLE_', 'OPENAI_', 'ANTHROPIC_')

_runtimes = {}
_lock = threading.RLock()
_operation_locks = {}


def _operation_lock(session_id):
    with _lock:
        return _operation_locks.setdefault(session_id, threading.RLock())


@contextlib.contextmanager
def stopped_session(session_id):
    """Prevent runtime start/stop while changing an explicitly stopped instance."""
    with _operation_lock(session_id):
        with _lock:
            if session_id in _runtimes:
                raise RuntimeError_('Bitte den Prüfserver vor dem Löschen stoppen.', status=409)
        yield


class RuntimeError_(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _now():
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def _free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def isolated_env(port):
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(_DROPPED_ENV_PREFIXES) and not _SECRET_ENV.search(key)}
    env.update(PORT=str(port), HOST='127.0.0.1', HOSTNAME='127.0.0.1', BIND='127.0.0.1', NODE_ENV='development',
               CI='1', BROWSER='none', GIT_TERMINAL_PROMPT='0', PYTHONUNBUFFERED='1')
    return env


def normalize_env(env):
    """Test environment variables of the instance; reserved process variables cannot be overridden."""
    if env in (None, '', {}):
        return {}
    if isinstance(env, str):
        pairs = [line.split('=', 1) for line in env.splitlines() if '=' in line and not line.strip().startswith('#')]
        env = {key.strip(): value.strip() for key, value in pairs}
    if not isinstance(env, dict):
        raise RuntimeError_('Testumgebung: Variablen als Objekt oder KEY=VALUE-Zeilen angeben.')
    result = {}
    for key, value in list(env.items())[:MAX_ENV_VARS]:
        key = str(key).strip()
        if key.startswith('export '):
            key = key[7:].strip()
        if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,100}', key) or key.upper() in _RESERVED_ENV:
            continue
        value = '' if value is None else str(value)
        if len(value) > 4000 or '\x00' in value:
            raise RuntimeError_('Testumgebung: Wert von ' + key + ' ist zu lang.')
        result[key] = value
    return result


def normalize_script(script):
    if not script:
        return None
    if not isinstance(script, dict):
        raise RuntimeError_('Testdaten-Skript ungültig.')
    language = str(script.get('language') or 'python').strip().lower()
    content = str(script.get('content') or '')
    if language not in SCRIPT_RUNNERS:
        raise RuntimeError_('Testdaten-Skript: Sprache muss python, node oder bash sein.')
    if not content.strip():
        return None
    if len(content) > MAX_SCRIPT_CHARS:
        raise RuntimeError_('Testdaten-Skript ist zu lang.')
    return {'language': language, 'content': content}


class _Runtime(object):
    def __init__(self, session_id, path, start_command, install_command, ready_path, setup_command='', env=None,
                 setup_script=None, reset_setup=False, testdata=None):
        self.session_id = session_id
        self.path = path
        self.start_command = start_command
        self.install_command = install_command
        self.setup_command = setup_command
        self.env = env or {}
        self.setup_script = setup_script
        self.reset_setup = reset_setup
        self.testdata = testdata
        self.testdata_result = None
        # Databases the running app was seen using: {relative file or host:port: last seen}.
        self.db_files = {}
        self.db_remotes = {}
        self.db_checked_at = ''
        self.db_log = ''
        self.db_log_offset = 0
        # none (nothing to prepare) | running | done | skipped (unchanged, already prepared) | failed
        self.setup_state = 'none'
        self.setup_ms = None
        self.env_file = ''
        self.ready_path = ready_path
        self.port = _free_port()
        self.state = 'installing' if install_command else 'starting'
        self.logs = collections.deque(maxlen=MAX_LOG_LINES)
        self.log_seq = 0
        self.process = None
        self.boot_thread = None
        self.exit_code = None
        self.error = ''
        self.started_at = _now()
        self.ready_at = ''
        self.port_open = False
        self.ready_status = None
        self.ready_ms = None
        self.last_used = time.monotonic()
        self.stopping = False

    def log(self, line, source='app'):
        text = repo_search.mask_secrets(str(line).rstrip('\n'))[:2000]
        with _lock:
            self.log_seq += 1
            self.logs.append({'seq': self.log_seq, 'source': source, 'text': text})

    def brief(self):
        """State without logs; `phase` tells apart a started process ('starting'), an open port that has not
        answered yet ('responding') and a server that answered the ready path ('running')."""
        with _lock:
            phase = 'responding' if self.state == 'starting' and self.port_open else self.state
            return {'ok': True, 'state': self.state, 'phase': phase, 'setupState': self.setup_state, 'setupMs': self.setup_ms,
                    'envFile': self.env_file, 'envKeys': sorted(self.env), 'setupCommand': self.setup_command,
                    'setupScript': bool(self.setup_script), 'testdata': self.testdata_result, 'db': self.db_state(),
                    'testdataSets': len((self.testdata or {}).get('datasets') or []), 'port': self.port, 'baseUrl': 'http://127.0.0.1:' + str(self.port),
                    'startCommand': self.start_command, 'installCommand': self.install_command, 'readyPath': self.ready_path,
                    'startedAt': self.started_at, 'readyAt': self.ready_at, 'readyStatus': self.ready_status, 'readyMs': self.ready_ms,
                    'exitCode': self.exit_code, 'error': self.error, 'logSeq': self.log_seq}

    def db_state(self):
        """Which database the running app uses compared to the configured test database."""
        config = (self.testdata or {}).get('config') or {}
        target = config.get('target') or ''
        files = sorted(self.db_files)
        remotes = sorted(self.db_remotes)
        outside = [item for item in files if os.path.isabs(item)]
        if outside:
            verdict = 'outside'
        elif target and config.get('engine', 'sqlite') == 'sqlite':
            verdict = 'connected' if target in files else 'other' if files else 'unconfirmed'
        elif remotes:
            verdict = 'remote' if any(not _loopback(item) for item in remotes) else 'connected'
        else:
            verdict = 'connected' if files else 'none'
        return {'target': target, 'engine': config.get('engine', 'sqlite'), 'files': files, 'remotes': remotes,
                'systems': sorted({system for system in (dev_testdata.PORT_SYSTEMS.get(_remote_port(item)) for item in remotes) if system}),
                'outside': outside, 'verdict': verdict, 'checkedAt': self.db_checked_at}

    def snapshot(self, since=0):
        data = self.brief()
        with _lock:
            data['logs'] = [entry for entry in self.logs if entry['seq'] > since][-300:]
        return data


def _pump(runtime, stream, source):
    for raw in iter(stream.readline, b''):
        runtime.log(raw.decode('utf-8', errors='replace'), source)
    stream.close()


def _process_table():
    try:
        output = subprocess.run(['ps', '-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'pgid=', '-o', 'stat='],
                                capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    rows = []
    for line in output.splitlines():
        parts = line.split()
        if len(parts) >= 4 and parts[0].isdigit() and parts[1].isdigit() and parts[2].isdigit() and not parts[3].startswith('Z'):
            rows.append((int(parts[0]), int(parts[1]), int(parts[2])))
    return rows


def _tree(roots, known=()):
    """Live processes of a runtime: the process groups led by `roots` and every descendant, including processes that
    left the group (setsid, daemonised backends) while their parent was still known."""
    roots = set(roots)
    rows = _process_table()
    alive = {pid for pid, _ppid, _pgid in rows}
    members = {pid for pid, _ppid, pgid in rows if pid in roots or pgid in roots} | (set(known) & alive)
    children = collections.defaultdict(list)
    for pid, ppid, _pgid in rows:
        children[ppid].append(pid)
    stack = list(members)
    while stack:
        for child in children[stack.pop()]:
            if child not in members:
                members.add(child)
                stack.append(child)
    members.difference_update({os.getpid(), os.getppid(), 0, 1})
    return members


def _signal(pids, sig, groups=()):
    for pgid in groups:
        try:
            os.killpg(pgid, sig)
        except (ProcessLookupError, PermissionError, OSError):
            pass
    for pid in pids:
        try:
            os.kill(pid, sig)
        except (ProcessLookupError, PermissionError):
            pass


def _terminate(roots, process=None, grace=5):
    """SIGTERM to the process trees of `roots`, SIGKILL after `grace` seconds; returns the pids that survived."""
    roots = {pid for pid in roots if pid and pid not in (os.getpid(), os.getpgrp())}
    if not roots:
        return set()
    pids = _tree(roots)
    _signal(pids, signal.SIGTERM, roots)
    deadline = time.monotonic() + grace
    while True:
        if process:
            process.poll()
        pids = _tree(roots, pids)
        if not pids or time.monotonic() >= deadline:
            break
        time.sleep(0.2)
    if pids:
        _signal(pids, signal.SIGKILL, roots)
        time.sleep(0.3)
    if process:
        try:
            process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            pass
    return _tree(roots, pids)


def _kill(process, grace=5):
    """Stops the whole process tree of a runtime command, also after its leader exited."""
    return _terminate({process.pid}, process, grace) if process else set()


def _port_in_use(port):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.5)
        return sock.connect_ex(('127.0.0.1', port)) == 0


def _port_owners(port):
    try:
        output = subprocess.run(['lsof', '-nP', '-t', '-iTCP:' + str(port), '-sTCP:LISTEN'],
                                capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return set()
    return {int(line) for line in output.split() if line.isdigit()}


def _wait_port_free(port, timeout=3):
    deadline = time.monotonic() + timeout
    while _port_in_use(port):
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.2)
    return True


def _release_port(runtime):
    """The port was assigned to this runtime only: a process still listening on it after the process tree was ended
    escaped the tree (double fork) and is ended as well."""
    if _wait_port_free(runtime.port, 1.5):
        return True, set()
    owners = _port_owners(runtime.port)
    if owners:
        runtime.log('Port ' + str(runtime.port) + ' ist nach dem Stoppen noch belegt (PID ' + ', '.join(map(str, sorted(owners)))
                    + ') – der abgelöste Prozess wird beendet.', 'system')
    survivors = _terminate(owners, grace=3)
    return _wait_port_free(runtime.port, 2), survivors


def _loopback(endpoint):
    host = endpoint.rsplit(':', 1)[0].strip('[]')
    return host in ('127.0.0.1', 'localhost', '::1') or host.startswith('127.')


def _remote_port(endpoint):
    try:
        return int(endpoint.rsplit(':', 1)[1])
    except (IndexError, ValueError):
        return None


_DB_FILE = re.compile(r'\.(?:sqlite3?|db3?)(?:-wal|-journal|-shm)?$', re.IGNORECASE)
# Temporary copies and backups an app writes next to its database are not the database it works with.
_DB_NOISE = re.compile(r'\.tmp$|[._-]backup[._-]|[._-]bak$', re.IGNORECASE)


def _open_files_proc(pids):
    found = set()
    for pid in pids:
        try:
            for fd in os.listdir('/proc/%d/fd' % pid):
                try:
                    found.add(os.readlink('/proc/%d/fd/%s' % (pid, fd)))
                except OSError:
                    pass
        except OSError:
            continue
    return found


def _lsof(pids, network):
    if not pids:
        return []
    args = ['lsof', '-nP', '-F', 'n', '-a', '-p', ','.join(str(pid) for pid in pids)] + (['-i', 'TCP'] if network else [])
    try:
        output = subprocess.run(args, capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    return [line[1:] for line in output.splitlines() if line.startswith('n')]


# Probes injected into the app process: they report every database file and connection the app opens, so even
# connections that live only for one request are seen. They never raise and only append to PD_DBWATCH_FILE.
PY_PROBE = r'''
import os as _pd_os, sys as _pd_sys
_pd_out = _pd_os.environ.get('PD_DBWATCH_FILE', '')
_pd_seen = set()
_pd_busy = [False]


def _pd_record(kind, value):
    if not _pd_out or _pd_busy[0]:
        return
    key = kind + '\t' + str(value)
    if key in _pd_seen:
        return
    _pd_seen.add(key)
    _pd_busy[0] = True
    try:
        with open(_pd_out, 'a', encoding='utf-8') as handle:
            handle.write(key + '\n')
    except Exception:
        pass
    finally:
        _pd_busy[0] = False


def _pd_hook(event, args):
    try:
        if event == 'sqlite3.connect' and args:
            database = args[0]
            if isinstance(database, bytes):
                database = database.decode('utf-8', 'replace')
            database = str(database)
            if database and not database.startswith(':memory:') and database != '':
                if database.startswith('file:'):
                    database = database[5:].split('?', 1)[0]
                _pd_record('file', _pd_os.path.abspath(database))
        elif event == 'socket.connect' and len(args) > 1 and isinstance(args[1], tuple) and len(args[1]) >= 2:
            _pd_record('tcp', str(args[1][0]) + ':' + str(args[1][1]))
    except Exception:
        pass


if _pd_out:
    _pd_sys.addaudithook(_pd_hook)
    if _pd_sys.version_info < (3, 10):
        try:
            import sqlite3 as _pd_sqlite3
            _pd_connect = _pd_sqlite3.connect

            def _pd_wrapped(database, *args, **kwargs):
                _pd_hook('sqlite3.connect', (database,))
                return _pd_connect(database, *args, **kwargs)
            _pd_sqlite3.connect = _pd_sqlite3.dbapi2.connect = _pd_wrapped
        except Exception:
            pass
'''

NODE_PROBE = r'''
'use strict';
const pdFs = require('fs'), pdNet = require('net'), pdPath = require('path'), PdModule = require('module');
const pdOut = process.env.PD_DBWATCH_FILE || '';
const pdSeen = new Set();
function pdRecord(kind, value) {
  try {
    const key = kind + '\t' + value;
    if (!pdOut || pdSeen.has(key)) return;
    pdSeen.add(key);
    pdFs.appendFileSync(pdOut, key + '\n');
  } catch (_err) {}
}
function pdFile(file) {
  try {
    const name = String(file || '');
    if (name && name !== ':memory:') pdRecord('file', pdPath.resolve(name.replace(/^file:/, '').split('?')[0]));
  } catch (_err) {}
}
const pdConnect = pdNet.Socket.prototype.connect;
pdNet.Socket.prototype.connect = function (...args) {
  try {
    let options = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (options && typeof options === 'object' && options.port) pdRecord('tcp', (options.host || 'localhost') + ':' + options.port);
    else if (typeof options === 'number' || /^\d+$/.test(String(options))) pdRecord('tcp', (typeof args[1] === 'string' ? args[1] : 'localhost') + ':' + options);
  } catch (_err) {}
  return pdConnect.apply(this, args);
};
function pdWrap(Original) {
  if (typeof Original !== 'function' || Original.__pdWrapped) return Original;
  const Wrapped = function (file, ...rest) { pdFile(file); return Reflect.construct(Original, [file, ...rest], new.target || Original); };
  Wrapped.prototype = Original.prototype;
  Object.setPrototypeOf(Wrapped, Original);
  Wrapped.__pdWrapped = true;
  return Wrapped;
}
const pdLoad = PdModule._load;
PdModule._load = function (request) {
  const exported = pdLoad.apply(this, arguments);
  try {
    if (request === 'better-sqlite3') return pdWrap(exported);
    if (request === 'sqlite3' && exported && exported.Database) exported.Database = pdWrap(exported.Database);
    if ((request === 'node:sqlite' || request === 'sqlite') && exported && exported.DatabaseSync) exported.DatabaseSync = pdWrap(exported.DatabaseSync);
  } catch (_err) {}
  return exported;
};
'''


def install_probes(runtime, env):
    """Adds the database probes to the start environment of the app (not to installation or preparation)."""
    folder = os.path.join(runtime.path, SCRIPT_DIR, 'probe')
    os.makedirs(folder, exist_ok=True)
    exclude_locally(runtime.path, [SCRIPT_DIR + '/'])
    with open(os.path.join(folder, 'sitecustomize.py'), 'w', encoding='utf-8') as handle:
        handle.write(PY_PROBE)
    with open(os.path.join(folder, 'pd-dbwatch.cjs'), 'w', encoding='utf-8') as handle:
        handle.write(NODE_PROBE)
    runtime.db_log = os.path.join(runtime.path, SCRIPT_DIR, 'db-access.log')
    runtime.db_log_offset = 0
    try:
        os.unlink(runtime.db_log)
    except OSError:
        pass
    probe_env = dict(env, PD_DBWATCH_FILE=runtime.db_log)
    probe_env['PYTHONPATH'] = folder + (os.pathsep + env['PYTHONPATH'] if env.get('PYTHONPATH') else '')
    probe_env['NODE_OPTIONS'] = ('--require=' + os.path.join(folder, 'pd-dbwatch.cjs') + ' ' + env.get('NODE_OPTIONS', '')).strip()
    return probe_env


def _db_entry(runtime, path):
    """Path relative to the working copy; databases outside it keep their absolute path (e.g. production data)."""
    root = os.path.realpath(runtime.path)
    real = os.path.realpath(path)
    return os.path.relpath(real, root).replace(os.sep, '/') if real.startswith(root + os.sep) else real


def _read_probe_log(runtime):
    log_path = getattr(runtime, 'db_log', '')
    if not log_path:
        return
    try:
        with open(log_path, encoding='utf-8', errors='replace') as handle:
            handle.seek(runtime.db_log_offset)
            lines = handle.read().splitlines()
            runtime.db_log_offset = handle.tell()
    except OSError:
        return
    now = _now()
    with _lock:
        for line in lines:
            kind, _sep, value = line.partition('\t')
            if kind == 'file' and value and not _DB_NOISE.search(value):
                runtime.db_files[re.sub(r'-(?:wal|journal|shm)$', '', _db_entry(runtime, value))] = now
            elif kind == 'tcp' and value and _remote_port(value) in dev_testdata.PORT_SYSTEMS:
                runtime.db_remotes[value] = now


def sample_db(runtime):
    """Records database files and TCP connections the app's processes currently hold open."""
    process = runtime.process
    if not process or process.poll() is not None:
        return
    _read_probe_log(runtime)
    pids = _tree({process.pid})
    files = _open_files_proc(pids) if os.path.isdir('/proc/self/fd') else set(_lsof(pids, False))
    now = _now()
    with _lock:
        for name in files:
            if _DB_FILE.search(name) and not _DB_NOISE.search(name):
                runtime.db_files[re.sub(r'-(?:wal|journal|shm)$', '', _db_entry(runtime, name))] = now
        runtime.db_checked_at = now
    for name in _lsof(pids, True):
        if '->' in name:
            remote = name.split('->', 1)[1].split()[0]
            if _remote_port(remote) in dev_testdata.PORT_SYSTEMS:
                with _lock:
                    runtime.db_remotes[remote] = now


def _watch_db(runtime):
    """Samples often right after the start (pages and logins open the database), then less often."""
    started = time.monotonic()
    while not runtime.stopping and runtime.state == 'running':
        sample_db(runtime)
        time.sleep(0.5 if time.monotonic() - started < 120 else 3.0)


def probe_db(session_id, duration=3.0):
    """Samples densely while requests reach the app, so short-lived database connections are noticed."""
    with _lock:
        runtime = _runtimes.get(session_id)
    if not runtime or runtime.state != 'running':
        raise RuntimeError_('Der Prüfserver läuft nicht.', status=409)
    deadline = time.monotonic() + duration

    def traffic():
        while time.monotonic() < deadline:
            try:
                _probe(runtime.port, runtime.ready_path, timeout=2)
            except (OSError, http.client.HTTPException):
                pass
            time.sleep(0.3)
    threading.Thread(target=traffic, daemon=True).start()
    while time.monotonic() < deadline:
        sample_db(runtime)
        time.sleep(0.1)
    sample_db(runtime)
    return runtime.db_state()


def env_overrides(session_id):
    with _lock:
        runtime = _runtimes.get(session_id)
    return dict(runtime.env) if runtime else {}


def _probe(port, path, timeout=3):
    connection = http.client.HTTPConnection('127.0.0.1', port, timeout=timeout)
    try:
        connection.request('GET', path or '/')
        return connection.getresponse().status
    finally:
        connection.close()


# npm leaves half-renamed folders in node_modules when an install is interrupted (e.g. the runtime was restarted);
# every later install then fails with ENOTEMPTY until node_modules is removed.
_BROKEN_NODE_MODULES = re.compile(r'ENOTEMPTY|errno -39|EEXIST: file already exists|ERR_PNPM_ENOENT', re.IGNORECASE)


def _spawn(runtime, command, env):
    """Starts a command of the runtime unless it is being stopped; spawning and stop() share the lock, so a stop that
    arrives between installation and start can never leave an unowned server behind."""
    with _lock:
        if runtime.stopping:
            return None
        process = subprocess.Popen(['/bin/bash', '-c', command], cwd=runtime.path, env=env,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
        runtime.process = process
        return process


def _run_install(runtime, env):
    return _run_step(runtime, runtime.install_command, env, 'install', 'Installation')


def _run_step(runtime, command, env, source, label):
    runtime.log('$ ' + command, 'system')
    first_seq = runtime.log_seq
    try:
        step = _spawn(runtime, command, env)
        if not step:
            return -1, ''
        reader = threading.Thread(target=_pump, args=(runtime, step.stdout, source), daemon=True)
        reader.start()
        code = step.wait(timeout=INSTALL_TIMEOUT_SECONDS)
        reader.join(timeout=2)
    except subprocess.TimeoutExpired:
        _kill(runtime.process)
        code = -1
        runtime.log(label + ' nach ' + str(INSTALL_TIMEOUT_SECONDS) + ' s abgebrochen.', 'system')
    with _lock:
        output = '\n'.join(entry['text'] for entry in runtime.logs if entry['seq'] > first_seq and entry['source'] == source)
    return code, output


# ----- preparation of the test instance -----

def _git_lines(path, args):
    try:
        output = subprocess.run(['git'] + args, cwd=path, capture_output=True, text=True, timeout=30).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    return [line for line in output.split('\x00' if '-z' in args else '\n') if line]


def _untracked(path):
    return set(_git_lines(path, ['ls-files', '-z', '--others', '--exclude-standard']) or [])


def _modified(path):
    return set(_git_lines(path, ['diff', '--name-only']) or [])


def exclude_locally(path, entries):
    """Keeps generated files out of commits (.git/info/exclude is local and never committed)."""
    entries = [entry for entry in entries if entry]
    if not entries or not os.path.isdir(os.path.join(path, '.git')):
        return 0
    exclude = os.path.join(path, '.git', 'info', 'exclude')
    try:
        with open(exclude, encoding='utf-8') as handle:
            current = handle.read()
    except OSError:
        current = ''
    known = set(current.splitlines())
    lines = []
    for entry in entries[:1000]:
        line = '/' + entry.lstrip('/').replace('\\', '/')
        line = re.sub(r'([*?\[\]!#])', r'\\\1', line) if not entry.endswith('/') else line
        if line not in known:
            lines.append(line)
    if not lines:
        return 0
    os.makedirs(os.path.dirname(exclude), exist_ok=True)
    with open(exclude, 'a', encoding='utf-8') as handle:
        prefix = '' if not current or current.endswith('\n') else '\n'
        handle.write(prefix + ('' if _EXCLUDE_MARKER in current else _EXCLUDE_MARKER + '\n') + '\n'.join(lines) + '\n')
    return len(lines)


def _tracked(path, rel):
    return bool(_git_lines(path, ['ls-files', '--', rel]))


def prepare_env_file(path, env):
    """Creates .env from the project's template when it is missing. Returns (state, generated secret keys)."""
    target = os.path.join(path, '.env')
    if os.path.lexists(target):
        return 'existing', []
    template = next((name for name in ENV_TEMPLATES if os.path.isfile(os.path.join(path, name))), None)
    if not template:
        return 'none', []
    with open(os.path.join(path, template), encoding='utf-8', errors='replace') as handle:
        lines = handle.read().splitlines()
    generated, out, seen = [], [], set()
    for line in lines:
        match = re.match(r'^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$', line)
        if not match:
            out.append(line)
            continue
        prefix, key, value = match.groups()
        seen.add(key)
        bare = value.strip().strip('"\'')
        if key in env:
            value = env[key]
        elif _SECRETISH.search(key) and _PLACEHOLDER.search(bare):
            value = secrets.token_hex(24)
            generated.append(key)
        out.append(prefix + key + '=' + value)
    extra = [key + '=' + value for key, value in env.items() if key not in seen and '\n' not in value]
    if extra:
        out += ['', '# Testumgebung der Prüfinstanz (KI-Entwicklung)'] + extra
    with open(target, 'w', encoding='utf-8') as handle:
        handle.write('\n'.join(out) + '\n')
    exclude_locally(path, ['.env'])
    return 'created:' + template, generated


def _setup_fingerprint(runtime):
    data = json.dumps([runtime.setup_command, runtime.setup_script, sorted(runtime.env.items()), dev_testdata.fingerprint(runtime.testdata)],
                      sort_keys=True)
    return hashlib.sha256(data.encode('utf-8')).hexdigest()


def _setup_done(runtime):
    try:
        with open(os.path.join(runtime.path, SETUP_MARKER), encoding='utf-8') as handle:
            return json.load(handle).get('fingerprint') == _setup_fingerprint(runtime)
    except (OSError, ValueError, AttributeError):
        return False


def _setup_commands(runtime):
    commands = []
    if runtime.setup_command:
        commands.append(runtime.setup_command)
    if runtime.setup_script:
        ext, runner = SCRIPT_RUNNERS[runtime.setup_script['language']]
        folder = os.path.join(runtime.path, SCRIPT_DIR)
        os.makedirs(folder, exist_ok=True)
        exclude_locally(runtime.path, [SCRIPT_DIR + '/'])
        content, notes = dev_testdata.prepare_script(runtime.setup_script['content'], runtime.setup_script['language'])
        for note in notes:
            runtime.log('Testdaten-Skript: ' + note + '.', 'system')
        with open(os.path.join(folder, 'setup.' + ext), 'w', encoding='utf-8') as handle:
            handle.write(content)
        commands.append(runner + ' ' + SCRIPT_DIR + '/setup.' + ext)
    return commands


def _fail_preparation(runtime, started, baseline, code, message):
    with _lock:
        runtime.state, runtime.setup_state, runtime.exit_code = 'failed', 'failed', code
        runtime.setup_ms = int((time.monotonic() - started) * 1000)
        runtime.error = message
    _protect_generated(runtime, baseline)
    return False


def _import_testdata(runtime, env, phase):
    def run_command(command, extra_env, label):
        return _run_step(runtime, command, extra_env, 'setup', label)[0]
    result = dev_testdata.apply(runtime.path, runtime.testdata, phase, env, lambda text: runtime.log(text, 'system'),
                                run_command, exclude_locally)
    if result:
        with _lock:
            previous = runtime.testdata_result or {}
            counts = dict(previous.get('counts') or {}, **(result.get('counts') or {}))
            merged = dict(previous)
            merged.update(result)
            merged['counts'] = counts
            runtime.testdata_result = merged


def _prepare(runtime, env, baseline):
    """Imports the test database and runs setup command and seed script once per configuration. Returns False when
    the start must not continue. A complete imported database is authoritative: the setup command (schema/seeds)
    is skipped, only the seed script (test logins, additions) and further datasets are applied on top of it."""
    try:
        script_commands = _setup_commands(runtime) if runtime.setup_script else []
    except dev_testdata.TestDataError as exc:
        return _fail_preparation(runtime, time.monotonic(), baseline, -1, 'Vorbereitung (Testdaten/Zugänge) fehlgeschlagen: Testdaten-Skript – ' + str(exc))
    script_commands = [command for command in script_commands if command != runtime.setup_command]
    full = dev_testdata.has_full_database(runtime.testdata)
    commands = ([runtime.setup_command] if runtime.setup_command and not full else []) + script_commands
    if not commands and not (runtime.testdata or {}).get('datasets') and not runtime.setup_command:
        return True
    if not runtime.reset_setup and _setup_done(runtime):
        with _lock:
            runtime.setup_state = 'skipped'
        runtime.log('Testdaten und Zugänge sind bereits vorbereitet (Konfiguration unverändert) – Vorbereitung übersprungen.', 'system')
        return True
    with _lock:
        runtime.state, runtime.setup_state = 'preparing', 'running'
    started = time.monotonic()
    modified_before = _modified(runtime.path)
    try:
        _import_testdata(runtime, env, 'base')
    except (dev_testdata.TestDataError, OSError, subprocess.SubprocessError) as exc:
        return _fail_preparation(runtime, started, baseline, -1, 'Testdatenbank konnte nicht eingespielt werden: ' + str(exc)[:500])
    database = dev_testdata.target_path(runtime.path, runtime.testdata) if full else ''
    imported = dev_testdata.table_digests(database) if database else {}
    imported_counts = dev_testdata.table_counts(database) if database else {}
    if full and runtime.setup_command:
        runtime.log('Vorbereitungsbefehl übersprungen („' + runtime.setup_command[:120] + '“) – die vollständige Testdatenbank '
                    'wird unverändert übernommen; nur Test-Logins und Ergänzungen werden angewendet.', 'system')
    for command in commands:
        code, output = _run_step(runtime, command, env, 'setup', 'Vorbereitung')
        if runtime.stopping:
            return False
        if code != 0:
            last = next((line.strip() for line in reversed(output.splitlines()) if line.strip()), '')
            return _fail_preparation(runtime, started, baseline, code,
                                     'Vorbereitung (Testdaten/Zugänge) fehlgeschlagen (Exit ' + str(code) + '): ' + command[:200]
                                     + (' – ' + last[:300] if last else ''))
    if imported:
        _report_completeness(runtime, database, imported, imported_counts)
    try:
        _import_testdata(runtime, env, 'merge')
    except (dev_testdata.TestDataError, OSError, subprocess.SubprocessError) as exc:
        if runtime.stopping:
            return False
        return _fail_preparation(runtime, started, baseline, -1, 'Testdatenbank konnte nicht eingespielt werden: ' + str(exc)[:500])
    if runtime.stopping:
        return False
    with _lock:
        runtime.setup_state, runtime.setup_ms = 'done', int((time.monotonic() - started) * 1000)
    try:
        with open(os.path.join(runtime.path, SETUP_MARKER), 'w', encoding='utf-8') as handle:
            json.dump({'fingerprint': _setup_fingerprint(runtime), 'at': _now()}, handle)
    except OSError:
        pass
    target = (runtime.testdata or {}).get('config', {}).get('target', '')
    changed = sorted(path for path in _modified(runtime.path) - modified_before if path != target)
    if changed:
        runtime.log('Achtung: Die Vorbereitung hat versionierte Dateien geändert (' + ', '.join(changed[:8])
                    + ') – diese Änderungen würden mitcommittet. Testdaten besser in nicht versionierte Dateien schreiben.', 'system')
    runtime.log('Vorbereitung abgeschlossen nach ' + '{:.1f}'.format(runtime.setup_ms / 1000.0) + ' s.', 'system')
    return True


def _report_completeness(runtime, database, imported, imported_counts):
    """Tells whether the complete database survived the seed script unchanged (tables, rows, contents)."""
    after = dev_testdata.table_digests(database)
    counts = dev_testdata.table_counts(database)
    missing = sorted(name for name in imported if name not in after)
    fewer = sorted(name for name in imported if name in counts and counts[name] < imported_counts.get(name, 0))
    changed = sorted(name for name in imported if name in after and after[name] != imported[name] and name not in fewer)
    rows = {name: dev_testdata.changed_rows(imported[name], after[name]) for name in changed}
    with _lock:
        runtime.testdata_result = dict(runtime.testdata_result or {}, complete={
            'tables': len(imported), 'rows': sum(imported_counts.values()), 'missing': missing, 'fewer': fewer, 'changed': changed,
            'changedRows': {name: count for name, count in rows.items() if count is not None}})
    if missing or fewer:
        runtime.log('Achtung: Die Vorbereitung hat Daten der importierten Datenbank entfernt – '
                    + ', '.join(['Tabelle ' + name + ' fehlt' for name in missing]
                                + [name + ' (' + str(imported_counts[name]) + ' → ' + str(counts.get(name, 0)) + ' Zeilen)' for name in fewer])
                    + '. Das Testdaten-Skript sollte nur ergänzen.', 'system')
    else:
        runtime.log('Vollständige Testdatenbank erhalten: alle ' + str(len(imported)) + ' Tabellen mit '
                    + str(sum(imported_counts.values())) + ' Zeilen'
                    + (' (ergänzt/geändert: ' + ', '.join(name + (' – ' + str(rows[name]) + ' von ' + str(imported_counts.get(name, 0)) + ' Zeilen geändert'
                                                                    if rows.get(name) is not None else '') for name in changed) + ')' if changed else ', unverändert') + '.',
                    'system')


def _protect_generated(runtime, baseline):
    if baseline is None:
        return
    created = sorted(_untracked(runtime.path) - baseline)
    count = exclude_locally(runtime.path, created)
    if count:
        runtime.log(str(count) + ' erzeugte Datei(en) der Prüfinstanz (z. B. ' + ', '.join(created[:3])
                    + ') werden nicht committet.', 'system')


def _reset_node_modules(runtime):
    """Removes every node_modules folder of the working copy (workspaces keep their own, e.g. apps/api/node_modules)."""
    targets = []
    for root, dirs, _files in os.walk(runtime.path):
        if '.git' in dirs:
            dirs.remove('.git')
        if 'node_modules' in dirs:
            dirs.remove('node_modules')
            target = os.path.join(root, 'node_modules')
            if not os.path.islink(target):
                targets.append(target)
    if not targets:
        return False
    runtime.log('node_modules ist von einer abgebrochenen Installation beschädigt – '
                + ', '.join(os.path.relpath(target, runtime.path) for target in targets)
                + ' wird entfernt und die Installation wiederholt.', 'system')
    for target in targets:
        shutil.rmtree(target, ignore_errors=True)
    return not any(os.path.exists(target) for target in targets)


def _boot(runtime):
    env = isolated_env(runtime.port)
    env.update(runtime.env)
    git_repo = os.path.isdir(os.path.join(runtime.path, '.git'))
    baseline = _untracked(runtime.path) if git_repo else None
    if runtime.install_command:
        code, output = _run_install(runtime, env)
        if code not in (0, -1) and not runtime.stopping and _BROKEN_NODE_MODULES.search(output) and _reset_node_modules(runtime) \
                and not runtime.stopping:
            code, output = _run_install(runtime, env)
        if runtime.stopping:
            return
        if code != 0:
            with _lock:
                runtime.state, runtime.exit_code = 'failed', code
                runtime.error = 'Installation fehlgeschlagen (Exit ' + str(code) + ').'
            return
    try:
        state, generated = prepare_env_file(runtime.path, runtime.env)
    except OSError as exc:
        state, generated = 'none', []
        runtime.log('.env konnte nicht erzeugt werden: ' + str(exc), 'system')
    runtime.env_file = state
    if state.startswith('created:'):
        runtime.log('.env aus ' + state.split(':', 1)[1] + ' erzeugt' + (' – Test-Secrets generiert für ' + ', '.join(generated) if generated else '')
                    + ' (nur lokal, wird nicht committet).', 'system')
    if runtime.env:
        runtime.log('Testumgebung: ' + ', '.join(sorted(runtime.env)) + '.', 'system')
    if not _prepare(runtime, env, baseline):
        return
    with _lock:
        runtime.state = 'starting'
    runtime.log('$ ' + runtime.start_command + '   (PORT=' + str(runtime.port) + ')', 'system')
    try:
        start_env = install_probes(runtime, env)
    except OSError as exc:
        start_env = env
        runtime.log('Datenbank-Sonde konnte nicht eingerichtet werden: ' + str(exc), 'system')
    process = _spawn(runtime, runtime.start_command, start_env)
    if not process:
        return
    threading.Thread(target=_pump, args=(runtime, process.stdout, 'app'), daemon=True).start()
    booted = time.monotonic()
    deadline = booted + READY_TIMEOUT_SECONDS
    while not runtime.stopping:
        if process.poll() is not None:
            # Services the start command spawned (e.g. a backend next to the frontend) must not outlive it.
            _kill(process, grace=2)
            with _lock:
                runtime.state, runtime.exit_code = 'failed', process.returncode
                runtime.error = 'Der Server hat sich beendet (Exit ' + str(process.returncode) + '), bevor er erreichbar war.'
            _protect_generated(runtime, baseline)
            return
        # A server that already accepts connections gets extra time for its first (possibly slow) answer.
        limit = deadline + (PROBE_TIMEOUT_SECONDS if runtime.port_open else 0)
        if time.monotonic() >= limit:
            break
        if not runtime.port_open:
            if not _port_in_use(runtime.port):
                time.sleep(0.5)
                continue
            with _lock:
                runtime.port_open = True
            runtime.log('Port ' + str(runtime.port) + ' ist offen – warte auf die erste Antwort auf ' + runtime.ready_path + ' …', 'system')
        try:
            status = _probe(runtime.port, runtime.ready_path, timeout=max(1.0, min(PROBE_TIMEOUT_SECONDS, limit - time.monotonic())))
        except socket.timeout:
            runtime.log('Noch keine Antwort auf ' + runtime.ready_path + ' nach ' + str(int(time.monotonic() - booted))
                        + ' s – der Server antwortet langsam, es wird weiter gewartet.', 'system')
            continue
        except (OSError, http.client.HTTPException):
            time.sleep(0.5)
            continue
        with _lock:
            runtime.state, runtime.ready_at = 'running', _now()
            runtime.ready_status, runtime.ready_ms = status, int((time.monotonic() - booted) * 1000)
        runtime.log('Erreichbar auf Port ' + str(runtime.port) + ' (HTTP ' + str(status) + ' auf ' + runtime.ready_path
                    + ' nach ' + '{:.1f}'.format(runtime.ready_ms / 1000.0) + ' s).', 'system')
        _protect_generated(runtime, baseline)
        threading.Thread(target=_watch_exit, args=(runtime,), daemon=True).start()
        threading.Thread(target=_watch_db, args=(runtime,), daemon=True).start()
        return
    _protect_generated(runtime, baseline)
    if not runtime.stopping:
        _kill(process)
        with _lock:
            runtime.state = 'failed'
            runtime.error = (('Der Server hat auf Port ' + str(runtime.port) + ' nicht innerhalb von '
                              + str(READY_TIMEOUT_SECONDS + PROBE_TIMEOUT_SECONDS) + ' s auf ' + runtime.ready_path + ' geantwortet.')
                             if runtime.port_open else
                             ('Der Server war nach ' + str(READY_TIMEOUT_SECONDS) + ' s nicht auf Port ' + str(runtime.port)
                              + ' erreichbar. Lauscht er auf $PORT und 127.0.0.1?'))


def _watch_exit(runtime):
    process = runtime.process
    code = process.wait()
    with _lock:
        crashed = runtime.state == 'running' and not runtime.stopping
        if crashed:
            runtime.state, runtime.exit_code = 'failed', code
            runtime.error = 'Der Server hat sich unerwartet beendet (Exit ' + str(code) + ').'
    runtime.log('Prozess beendet (Exit ' + str(code) + ').', 'system')
    if crashed:
        _kill(process, grace=2)


def start(session_id, path, start_command, install_command='', ready_path='/', setup_command='', env=None, setup_script=None,
          reset_setup=False, testdata=None):
    with _operation_lock(session_id):
        return _start(session_id, path, start_command, install_command, ready_path, setup_command, env, setup_script,
                      reset_setup, testdata)


def _start(session_id, path, start_command, install_command='', ready_path='/', setup_command='', env=None, setup_script=None,
           reset_setup=False, testdata=None):
    start_command = str(start_command or '').strip()
    install_command = str(install_command or '').strip()
    setup_command = str(setup_command or '').strip()
    if len(setup_command) > 4000:
        raise RuntimeError_('Vorbereitungsbefehl ist zu lang.')
    env = normalize_env(env)
    setup_script = normalize_script(setup_script)
    ready_path = str(ready_path or '/').strip() or '/'
    if not start_command or len(start_command) > 2000 or len(install_command) > 2000:
        raise RuntimeError_('Startbefehl fehlt oder ist zu lang.')
    if not ready_path.startswith('/') or len(ready_path) > 500:
        raise RuntimeError_('Der Bereitschaftspfad muss mit / beginnen.')
    if not os.path.isdir(path):
        raise RuntimeError_('Arbeitskopie nicht gefunden.', status=404)
    stopped = stop(session_id)
    if stopped.get('portFree') is False or stopped.get('leftoverProcesses', 0):
        raise RuntimeError_('Der vorherige Prüfserver konnte nicht vollständig gestoppt werden.', status=409)
    with _lock:
        active = [item for item in _runtimes.values() if item.state in ('installing', 'preparing', 'starting', 'running')]
        if len(active) >= MAX_RUNTIMES:
            raise RuntimeError_('Es laufen bereits ' + str(MAX_RUNTIMES) + ' Prüfserver. Bitte einen davon stoppen.', status=409)
        runtime = _Runtime(session_id, path, start_command, install_command, ready_path, setup_command, env, setup_script,
                           bool(reset_setup), testdata)
        _runtimes[session_id] = runtime
    runtime.boot_thread = threading.Thread(target=_boot, args=(runtime,), daemon=True)
    runtime.boot_thread.start()
    return runtime.snapshot()


def stop(session_id):
    """Stops the runtime with its whole process tree and reports whether its port was released."""
    with _operation_lock(session_id):
        return _stop(session_id)


def _stop(session_id):
    with _lock:
        runtime = _runtimes.get(session_id)
        if not runtime:
            return {'ok': True, 'state': 'stopped'}
        runtime.stopping = True
        process = runtime.process
    survivors = _kill(process)
    port_free, escaped = _release_port(runtime)
    survivors |= escaped
    if runtime.boot_thread:
        runtime.boot_thread.join(timeout=10)
        if runtime.boot_thread.is_alive():
            raise RuntimeError_('Die Vorbereitung wird noch beendet. Bitte den Prüfserver erneut stoppen.', status=409)
    with _lock:
        if port_free and not survivors:
            runtime.state = 'stopped'
            _runtimes.pop(session_id, None)
        else:
            runtime.state = 'failed'
            runtime.error = 'Prüfserver konnte nicht vollständig gestoppt werden.'
    runtime.log('Gestoppt.' if runtime.state == 'stopped' else runtime.error, 'system')
    return {'ok': True, 'state': runtime.state, 'port': runtime.port, 'portFree': port_free, 'leftoverProcesses': len(survivors)}


def status(session_id, since=0):
    with _lock:
        runtime = _runtimes.get(session_id)
    if not runtime:
        return {'ok': True, 'state': 'stopped', 'phase': 'stopped', 'logs': [], 'logSeq': 0}
    return runtime.snapshot(since)


def brief(session_id):
    with _lock:
        runtime = _runtimes.get(session_id)
    return runtime.brief() if runtime else {'ok': True, 'state': 'stopped', 'phase': 'stopped', 'logSeq': 0}


def base_url(session_id):
    with _lock:
        runtime = _runtimes.get(session_id)
        if not runtime or runtime.state != 'running':
            raise RuntimeError_('Der Prüfserver läuft nicht.', status=409)
        runtime.last_used = time.monotonic()
        return 'http://127.0.0.1:' + str(runtime.port)


def request(session_id, method, path, headers=None, body=None, timeout=45):
    method = str(method or 'GET').upper()
    path = str(path or '/')
    if method not in METHODS:
        raise RuntimeError_('Nicht unterstützte HTTP-Methode.')
    if not path.startswith('/') or path.startswith('//') or len(path) > 2000 or re.search(r'[\s\x00-\x1f]', path):
        raise RuntimeError_('Der Pfad muss relativ sein und mit / beginnen.')
    port = int(base_url(session_id).rsplit(':', 1)[1])
    clean_headers = {}
    for key, value in (headers or {}).items() if isinstance(headers, dict) else []:
        key, value = str(key).strip(), str(value)
        if re.fullmatch(r'[A-Za-z0-9-]{1,100}', key) and key.lower() not in ('host', 'content-length') and '\n' not in value:
            clean_headers[key] = value[:2000]
    payload = None
    if body is not None and body != '':
        payload = (body if isinstance(body, str) else json.dumps(body)).encode('utf-8')
        if len(payload) > MAX_REQUEST_BODY:
            raise RuntimeError_('Anfrage-Body ist zu groß.')
        if not any(key.lower() == 'content-type' for key in clean_headers):
            clean_headers['Content-Type'] = 'application/json' if not isinstance(body, str) or body.lstrip()[:1] in '{[' else 'text/plain'
    started = time.monotonic()
    connection = http.client.HTTPConnection('127.0.0.1', port, timeout=max(1, min(60, int(timeout or 45))))
    try:
        connection.request(method, path, body=payload, headers=clean_headers)
        response = connection.getresponse()
        raw = response.read(MAX_BODY_CHARS * 4 + 1)
        text = raw.decode('utf-8', errors='replace')
        result = {'ok': True, 'status': response.status, 'reason': response.reason,
                  'headers': {key: value[:500] for key, value in list(response.getheaders())[:40]},
                  'body': '\n'.join(repo_search.mask_secrets(line) for line in text[:MAX_BODY_CHARS].split('\n')),
                  'truncated': len(text) > MAX_BODY_CHARS}
    except (OSError, http.client.HTTPException) as exc:
        result = {'ok': True, 'status': 0, 'error': 'Keine Antwort: ' + str(exc), 'headers': {}, 'body': ''}
    finally:
        connection.close()
    result['durationMs'] = int((time.monotonic() - started) * 1000)
    return result


def _idle_watchdog():
    while True:
        time.sleep(60)
        with _lock:
            idle = [key for key, item in _runtimes.items() if time.monotonic() - item.last_used > IDLE_SECONDS]
        for key in idle:
            stop(key)


def touch(session_id):
    with _lock:
        runtime = _runtimes.get(session_id)
        if runtime:
            runtime.last_used = time.monotonic()


def stop_all():
    for key in list(_runtimes):
        stop(key)


threading.Thread(target=_idle_watchdog, daemon=True).start()
atexit.register(stop_all)
