"""Isolated runtime of a project under development (KI-Entwicklung › Prüfung).

Starts the project's app from a session working copy as its own process group on a free 127.0.0.1 port, with an
environment stripped of dashboard settings and secrets. HTTP requests from the verification step are only sent to
that port and never follow redirects, so tests cannot reach other hosts. Runtimes stop on request, when idle for
IDLE_SECONDS, or when the dashboard server exits; stopping ends the whole process tree of the project (also services
that left the process group) and releases the port. Running project code is only allowed when the server enables it
(PROJECT_DASHBOARD_DEV_CHECKS=1, checked by the caller).
"""

import atexit
import collections
import http.client
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import threading
import time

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
_SECRET_ENV = re.compile(r'(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE|CREDENTIAL|AUTH)', re.IGNORECASE)
_DROPPED_ENV_PREFIXES = ('PROJECT_DASHBOARD_', 'OLLAMA_', 'GITHUB_', 'GH_', 'AWS_', 'AZURE_', 'GOOGLE_', 'OPENAI_', 'ANTHROPIC_')

_runtimes = {}
_lock = threading.RLock()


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


class _Runtime(object):
    def __init__(self, session_id, path, start_command, install_command, ready_path):
        self.session_id = session_id
        self.path = path
        self.start_command = start_command
        self.install_command = install_command
        self.ready_path = ready_path
        self.port = _free_port()
        self.state = 'installing' if install_command else 'starting'
        self.logs = collections.deque(maxlen=MAX_LOG_LINES)
        self.log_seq = 0
        self.process = None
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
            return {'ok': True, 'state': self.state, 'phase': phase, 'port': self.port, 'baseUrl': 'http://127.0.0.1:' + str(self.port),
                    'startCommand': self.start_command, 'installCommand': self.install_command, 'readyPath': self.ready_path,
                    'startedAt': self.started_at, 'readyAt': self.ready_at, 'readyStatus': self.ready_status, 'readyMs': self.ready_ms,
                    'exitCode': self.exit_code, 'error': self.error, 'logSeq': self.log_seq}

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
    runtime.log('$ ' + runtime.install_command, 'system')
    first_seq = runtime.log_seq
    try:
        install = _spawn(runtime, runtime.install_command, env)
        if not install:
            return -1, ''
        reader = threading.Thread(target=_pump, args=(runtime, install.stdout, 'install'), daemon=True)
        reader.start()
        code = install.wait(timeout=INSTALL_TIMEOUT_SECONDS)
        reader.join(timeout=2)
    except subprocess.TimeoutExpired:
        _kill(runtime.process)
        code = -1
        runtime.log('Installation nach ' + str(INSTALL_TIMEOUT_SECONDS) + ' s abgebrochen.', 'system')
    with _lock:
        output = '\n'.join(entry['text'] for entry in runtime.logs if entry['seq'] > first_seq and entry['source'] == 'install')
    return code, output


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
        with _lock:
            runtime.state = 'starting'
    runtime.log('$ ' + runtime.start_command + '   (PORT=' + str(runtime.port) + ')', 'system')
    process = _spawn(runtime, runtime.start_command, env)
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
        threading.Thread(target=_watch_exit, args=(runtime,), daemon=True).start()
        return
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


def start(session_id, path, start_command, install_command='', ready_path='/'):
    start_command = str(start_command or '').strip()
    install_command = str(install_command or '').strip()
    ready_path = str(ready_path or '/').strip() or '/'
    if not start_command or len(start_command) > 2000 or len(install_command) > 2000:
        raise RuntimeError_('Startbefehl fehlt oder ist zu lang.')
    if not ready_path.startswith('/') or len(ready_path) > 500:
        raise RuntimeError_('Der Bereitschaftspfad muss mit / beginnen.')
    if not os.path.isdir(path):
        raise RuntimeError_('Arbeitskopie nicht gefunden.', status=404)
    stop(session_id)
    with _lock:
        active = [item for item in _runtimes.values() if item.state in ('installing', 'starting', 'running')]
        if len(active) >= MAX_RUNTIMES:
            raise RuntimeError_('Es laufen bereits ' + str(MAX_RUNTIMES) + ' Prüfserver. Bitte einen davon stoppen.', status=409)
        runtime = _Runtime(session_id, path, start_command, install_command, ready_path)
        _runtimes[session_id] = runtime
    threading.Thread(target=_boot, args=(runtime,), daemon=True).start()
    return runtime.snapshot()


def stop(session_id):
    """Stops the runtime with its whole process tree and reports whether its port was released."""
    with _lock:
        runtime = _runtimes.pop(session_id, None)
        if not runtime:
            return {'ok': True, 'state': 'stopped'}
        runtime.stopping = True
        process = runtime.process
    survivors = _kill(process)
    port_free, escaped = _release_port(runtime)
    survivors |= escaped
    with _lock:
        runtime.state = 'stopped'
    runtime.log('Gestoppt' + ('' if port_free else ' – Port ' + str(runtime.port) + ' ist weiterhin belegt') + '.', 'system')
    return {'ok': True, 'state': 'stopped', 'port': runtime.port, 'portFree': port_free, 'leftoverProcesses': len(survivors)}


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
