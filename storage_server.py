import json
import base64
import gzip
import os
import re
import hmac
import hashlib
import secrets
import ipaddress
from http.cookies import SimpleCookie
from contextlib import contextmanager
import queue
import sqlite3
import shutil
import signal
import socket
import sys
import threading
import uuid
import urllib.error
import subprocess
import tempfile
import time
import urllib.request
import hosting_monitor
import hosting_dns
import repo_search
import dev_workspace
import dev_runtime
import dev_browser
import dev_live
import dev_copilot
import dev_testdata
import screenshot_capture
import voice_inbox
from datetime import date, datetime, time as datetime_time, timedelta, timezone
from concurrent.futures import ThreadPoolExecutor
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlparse, quote

ROOT = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(ROOT, 'data', 'projekt-dashboard.sqlite')
BACKUP_PATH = os.path.join(ROOT, 'data', 'projekt-dashboard.backup.sqlite')
BACKUP_JSON_PATH = os.path.join(ROOT, 'data', 'projekt-dashboard.backup.json')
BACKUP_STAMP_PATH = os.path.join(ROOT, 'data', 'projekt-dashboard.backup.stamp')
KV_SNAPSHOT_PATH = os.path.join(ROOT, 'data', '.projekt-dashboard.snapshot.json')
KV_SNAPSHOT_GZIP_PATH = KV_SNAPSHOT_PATH + '.gz'
KNOWLEDGE_DIR = os.path.join(ROOT, 'data', 'project-knowledge')
REPO_CACHE_DIR = os.path.join(ROOT, 'data', 'repo-cache')
KNOWLEDGE_DRAFT_DIR = os.path.join(ROOT, 'data', 'project-knowledge-drafts')
MEETINGS_DIR = os.path.join(ROOT, 'data', 'meetings')
TASK_ATTACHMENT_DIR = os.path.join(ROOT, 'data', 'task-attachments')
VOICE_DB_PATH = os.path.join(ROOT, 'data', 'voice-inbox.sqlite')
DEV_WORKSPACE_DIR = os.path.join(ROOT, 'data', 'dev-workspaces')
# Temporary files of Copilot runs (preview pages, test scripts); one directory per run, removed when the run ends.
DEV_SCRATCH_DIR = os.path.join(ROOT, 'data', 'dev-scratch')
DEV_TESTDATA_DIR = os.path.join(ROOT, 'data', 'dev-testdata')
DEV_SESSIONS_DIR = os.path.join(ROOT, 'data', 'dev-sessions')
HOST = os.environ.get('PROJECT_DASHBOARD_STORAGE_HOST', '0.0.0.0')
PORT = int(os.environ.get('PROJECT_DASHBOARD_STORAGE_PORT', '8766'))
AUTH_COOKIE = 'pd_session'
SESSION_REMEMBER_SECONDS = 30 * 86400
SESSION_DEFAULT_SECONDS = 8 * 3600
MAX_AUTH_SESSIONS_PER_EMPLOYEE = 10
AUTH_ATTEMPTS = {}
AUTH_LOCK = threading.RLock()
SESSION_AI_REQUESTS = {}
SESSION_COPILOT_JOBS = {}
SESSION_ONLINE_SECONDS = 90
KNOWLEDGE_RUN_LOCK = threading.Lock()
KNOWLEDGE_RUNS = {}
KNOWLEDGE_RUN_TTL = 120
DEV_RUN_LOCK = threading.Lock()
DEV_RUNS = {}
DEV_SESSION_LEASES = {}
DEV_SESSION_LEASE_LOCK = threading.Lock()
DEV_RUN_STATUSES = ('pending', 'running', 'active', 'done', 'skipped', 'failed', 'error')
OLLAMA_BASE_URL = os.environ.get('OLLAMA_BASE_URL', 'http://127.0.0.1:11434').rstrip('/')
OLLAMA_BASE_URLS = tuple(
    url.strip().rstrip('/')
    for url in str(os.environ.get('OLLAMA_BASE_URLS', OLLAMA_BASE_URL) or '').split(',')
    if url.strip()
) or (OLLAMA_BASE_URL,)
def _parse_ollama_urls(value):
    return tuple(url.strip().rstrip('/') for url in str(value or '').split(',') if url.strip())


OLLAMA_TAILSCALE_URLS = _parse_ollama_urls(os.environ.get('OLLAMA_TAILSCALE_URLS', 'http://100.68.192.31:11434'))
OLLAMA_TAILSCALE_2_URLS = _parse_ollama_urls(os.environ.get('OLLAMA_TAILSCALE_2_URLS', 'http://100.95.253.36:11434'))
OLLAMA_INSTANCE_HEADER = 'X-Ollama-Instance'
OLLAMA_INSTANCE_IDS = ('local', 'tailscale', 'tailscale-2')
# Counts AI requests this server is currently proxying per instance; Ollama itself exposes no in-flight request count.
OLLAMA_ACTIVE_REQUESTS = {instance: 0 for instance in OLLAMA_INSTANCE_IDS}
OLLAMA_ACTIVE_LOCK = threading.Lock()
OLLAMA_STATUS_LOCK = threading.Lock()
OLLAMA_STATUS_CACHE = {}


def ollama_instance_urls(instance):
    if instance == 'tailscale':
        return OLLAMA_TAILSCALE_URLS
    if instance == 'tailscale-2':
        return OLLAMA_TAILSCALE_2_URLS
    return OLLAMA_BASE_URLS
OLLAMA_DEFAULT_MODEL = os.environ.get('OLLAMA_MODEL', 'hf.co/HauhauCS/Qwen3.6-35B-A3B-Uncensored-HauhauCS-Aggressive:Q4_K_M')
OLLAMA_AUTOSTART = str(os.environ.get('PROJECT_DASHBOARD_OLLAMA_AUTOSTART', '1')).strip().lower() not in ('0', 'false', 'no')
ROUTINE_EXECUTION_ENABLED = str(os.environ.get('PROJECT_DASHBOARD_ROUTINE_EXECUTION', '0')).strip().lower() in ('1', 'true', 'yes')
DEV_CHECKS_ENABLED = str(os.environ.get('PROJECT_DASHBOARD_DEV_CHECKS', '0')).strip().lower() in ('1', 'true', 'yes')
GITHUB_API_BASE = 'https://api.github.com'
GITHUB_COMMIT_PATCH_LIMIT = 60000
TRUSTED_ORIGINS_ENV = str(os.environ.get('PROJECT_DASHBOARD_TRUSTED_ORIGINS', '') or '').strip()
BOOTSTRAP_STATUS = {
    'dbRestore': {'restored': False, 'source': 'unknown', 'rows': 0},
    'ollama': {'status': 'unknown', 'autostart': OLLAMA_AUTOSTART, 'detail': ''}
}
STORAGE_LOCK = threading.RLock()
SCREENSHOT_LOCK = threading.Lock()
VOICE_EXECUTOR = ThreadPoolExecutor(max_workers=1, thread_name_prefix='voice')
VOICE_SLOTS = threading.BoundedSemaphore(5)
BACKUP_SCHEDULE_LOCK = threading.Lock()
BACKUP_RUN_LOCK = threading.Lock()
BACKUP_TIMER = None
BACKUP_DELAY_SECONDS = max(0.1, float(os.environ.get('PROJECT_DASHBOARD_BACKUP_DELAY_SECONDS', '1.0')))
KV_SNAPSHOT_LOCK = threading.Lock()
KV_SNAPSHOT_METADATA = None
KV_SNAPSHOT_REVISION = 0
KV_STREAM_CHUNK_SIZE = 64 * 1024


def utc_now_iso_z():
    return datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')


# SQLite 3.51.x can deadlock inside its unix VFS when one thread opens a connection while another closes one (ABBA
# between the global unixBigLock and the per-file mutex, seen as all requests hanging in sqlite3BtreeOpen and one in
# sqlite3WalClose). Opening and closing connections is therefore serialized process-wide; queries stay concurrent.
SQLITE_OPEN_CLOSE_LOCK = threading.RLock()


class _SerializedConnection(sqlite3.Connection):
    def close(self):
        with SQLITE_OPEN_CLOSE_LOCK:
            super().close()

    def __del__(self):
        # Connections dropped without close() would otherwise be closed unserialized by the garbage collector.
        try:
            self.close()
        except Exception:
            pass


def connect_sqlite(path, timeout=10):
    with SQLITE_OPEN_CLOSE_LOCK:
        return sqlite3.connect(path, timeout=timeout, factory=_SerializedConnection)


def open_db_connection(path=None):
    if path is None:
        path = DB_PATH
    conn = connect_sqlite(path, timeout=10)
    conn.execute('PRAGMA journal_mode=WAL')
    conn.execute('PRAGMA busy_timeout=10000')
    conn.execute('PRAGMA synchronous=FULL')
    return conn


def _fsync_directory(path):
    try:
        descriptor = os.open(path, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _fsync_file(path):
    try:
        descriptor = os.open(path, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _atomic_write_text(path, content):
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    descriptor, temp_path = tempfile.mkstemp(prefix='.' + os.path.basename(path) + '.', suffix='.tmp', dir=directory)
    try:
        with os.fdopen(descriptor, 'w', encoding='utf-8') as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_path, path)
        _fsync_directory(directory)
    except Exception:
        try:
            os.unlink(temp_path)
        except OSError:
            pass
        raise


def _commit_durably(conn):
    conn.commit()


def schedule_full_backup():
    global BACKUP_TIMER

    def run_backup():
        global BACKUP_TIMER
        try:
            ensure_daily_backup(force=True)
        except Exception as exc:
            print('[Storage] Background backup failed: ' + str(exc))
        finally:
            with BACKUP_SCHEDULE_LOCK:
                BACKUP_TIMER = None

    with BACKUP_SCHEDULE_LOCK:
        if BACKUP_TIMER is not None:
            return
        BACKUP_TIMER = threading.Timer(BACKUP_DELAY_SECONDS, run_backup)
        BACKUP_TIMER.daemon = True
        BACKUP_TIMER.start()


def _read_kv_rows(path):
    if not os.path.exists(path):
        return []
    try:
        conn = open_db_connection(path)
        try:
            rows = conn.execute('SELECT key, value, updatedAt FROM kv_store ORDER BY key').fetchall()
            return rows
        finally:
            conn.close()
    except Exception:
        return []


def _read_kv_json(path):
    if not os.path.exists(path):
        return {}
    try:
        with open(path, 'r', encoding='utf-8') as handle:
            payload = json.load(handle)
    except Exception:
        return {}

    data = payload.get('data') if isinstance(payload, dict) else None
    if not isinstance(data, dict):
        return {}

    out = {}
    for key, value in data.items():
        if value is None:
            continue
        out[str(key)] = str(value)
    return out


def restore_db_if_empty():
    with STORAGE_LOCK:
        conn = open_db_connection(DB_PATH)
        try:
            existing_count = conn.execute('SELECT COUNT(*) FROM kv_store').fetchone()[0]
            if existing_count > 0:
                return {'restored': False, 'source': 'db', 'rows': existing_count}

            rows = _read_kv_rows(BACKUP_PATH)
            if rows:
                conn.executemany(
                    'INSERT OR REPLACE INTO kv_store(key, value, updatedAt) VALUES (?, ?, ?)',
                    [(str(k), str(v), str(ts or utc_now_iso_z())) for k, v, ts in rows if k is not None and v is not None]
                )
                _commit_durably(conn)
                return {'restored': True, 'source': 'backup-sqlite', 'rows': len(rows)}

            kv_payload = _read_kv_json(BACKUP_JSON_PATH)
            if kv_payload:
                now = utc_now_iso_z()
                conn.executemany(
                    'INSERT OR REPLACE INTO kv_store(key, value, updatedAt) VALUES (?, ?, ?)',
                    [(key, value, now) for key, value in kv_payload.items()]
                )
                _commit_durably(conn)
                return {'restored': True, 'source': 'backup-json', 'rows': len(kv_payload)}

            return {'restored': False, 'source': 'none', 'rows': 0}
        finally:
            conn.close()


def _is_ollama_ready():
    for base_url in OLLAMA_BASE_URLS:
        endpoint = base_url + '/api/tags'
        request = urllib.request.Request(endpoint, method='GET')
        try:
            with urllib.request.urlopen(request, timeout=3) as response:
                if response.status >= 200 and response.status < 300:
                    return True
        except Exception:
            continue
    return False


def ensure_ollama_runtime():
    if _is_ollama_ready():
        return {'status': 'ok', 'autostart': OLLAMA_AUTOSTART, 'detail': 'already-running'}

    if not OLLAMA_AUTOSTART:
        return {'status': 'missing', 'autostart': False, 'detail': 'autostart-disabled'}
    if not shutil.which('ollama'):
        return {'status': 'missing', 'autostart': True, 'detail': 'ollama-binary-not-found'}

    try:
        subprocess.Popen(
            ['ollama', 'serve'],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True
        )
    except Exception as exc:
        return {'status': 'error', 'autostart': True, 'detail': 'start-failed: ' + str(exc)}

    # Short readiness window so startup remains fast.
    for _ in range(10):
        if _is_ollama_ready():
            return {'status': 'ok', 'autostart': True, 'detail': 'started-by-server'}
        time.sleep(0.3)

    return {'status': 'error', 'autostart': True, 'detail': 'started-but-not-ready'}


def ensure_daily_backup(force=False):
    if not BACKUP_RUN_LOCK.acquire(blocking=force):
        return False
    try:
        return _ensure_daily_backup_locked(force)
    finally:
        BACKUP_RUN_LOCK.release()


def _ensure_daily_backup_locked(force):
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    if not os.path.exists(DB_PATH):
        return False

    today = date.today().isoformat()
    last_backup_day = ''
    if os.path.exists(BACKUP_STAMP_PATH):
        try:
            with open(BACKUP_STAMP_PATH, 'r', encoding='utf-8') as handle:
                last_backup_day = handle.read().strip()
        except Exception:
            last_backup_day = ''

    if not force and last_backup_day == today and os.path.exists(BACKUP_PATH) and os.path.exists(BACKUP_JSON_PATH):
        return False

    backup_descriptor, backup_temp_path = tempfile.mkstemp(
        prefix='.projekt-dashboard.backup.', suffix='.sqlite.tmp', dir=os.path.dirname(BACKUP_PATH)
    )
    os.close(backup_descriptor)
    try:
        source_conn = open_db_connection(DB_PATH)
        backup_conn = connect_sqlite(backup_temp_path, timeout=10)
        backup_conn.execute('PRAGMA journal_mode=DELETE')
        backup_conn.execute('PRAGMA synchronous=FULL')
        try:
            source_conn.backup(backup_conn)
            backup_conn.commit()
        finally:
            backup_conn.close()
            source_conn.close()
        _fsync_file(backup_temp_path)
        os.replace(backup_temp_path, BACKUP_PATH)
        _fsync_directory(os.path.dirname(BACKUP_PATH))
    except Exception:
        try:
            os.unlink(backup_temp_path)
        except OSError:
            pass
        raise

    snapshot_conn = open_db_connection(DB_PATH)
    try:
        rows = snapshot_conn.execute('SELECT key, value FROM kv_store ORDER BY key').fetchall()
        payload = {
            'exportedAt': utc_now_iso_z(),
            'data': {key: value for key, value in rows}
        }
        _atomic_write_text(BACKUP_JSON_PATH, json.dumps(payload, ensure_ascii=False, indent=2) + '\n')
    finally:
        snapshot_conn.close()

    _atomic_write_text(BACKUP_STAMP_PATH, today)
    return True


def init_db():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    os.makedirs(KNOWLEDGE_DIR, exist_ok=True)
    os.makedirs(KNOWLEDGE_DRAFT_DIR, exist_ok=True)
    os.makedirs(MEETINGS_DIR, exist_ok=True)
    with STORAGE_LOCK:
        conn = open_db_connection(DB_PATH)
        try:
            conn.execute('CREATE TABLE IF NOT EXISTS kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL, updatedAt TEXT NOT NULL)')
            _commit_durably(conn)
        finally:
            conn.close()
    restore_result = restore_db_if_empty()
    BOOTSTRAP_STATUS['dbRestore'] = restore_result
    if restore_result.get('restored'):
        print('[Bootstrap] Restored KV store from {source} ({rows} rows).'.format(
            source=restore_result.get('source', 'unknown'),
            rows=restore_result.get('rows', 0)
        ))
    BOOTSTRAP_STATUS['ollama'] = ensure_ollama_runtime()
    if BOOTSTRAP_STATUS['ollama'].get('status') != 'ok':
        print('[Bootstrap] Ollama status: {status} ({detail})'.format(
            status=BOOTSTRAP_STATUS['ollama'].get('status', 'unknown'),
            detail=BOOTSTRAP_STATUS['ollama'].get('detail', '')
        ))
    ensure_daily_backup(force=True)


def _build_trusted_origins():
    defaults = {
        'http://127.0.0.1:' + str(PORT),
        'http://localhost:' + str(PORT)
    }
    configured = set()
    if TRUSTED_ORIGINS_ENV:
        for item in TRUSTED_ORIGINS_ENV.split(','):
            value = str(item or '').strip().rstrip('/')
            if value:
                configured.add(value)
    return defaults.union(configured)


TRUSTED_ORIGINS = _build_trusted_origins()

KV_STREAM_SUBSCRIBERS = set()
KV_STREAM_LOCK = threading.Lock()
KV_STREAM_SEQ = 0


def _next_kv_stream_event(action, key=''):
    global KV_STREAM_SEQ
    with KV_STREAM_LOCK:
        KV_STREAM_SEQ += 1
        event = {
            'seq': KV_STREAM_SEQ,
            'action': str(action or 'set'),
            'key': str(key or ''),
            'updatedAt': utc_now_iso_z()
        }
        subscribers = list(KV_STREAM_SUBSCRIBERS)

    for subscriber in subscribers:
        try:
            subscriber.put_nowait(event)
        except queue.Full:
            # Slow consumers can safely miss old events because clients refresh
            # from the full KV snapshot after receiving a newer event.
            continue


def _register_kv_stream_subscriber(subscriber):
    with KV_STREAM_LOCK:
        KV_STREAM_SUBSCRIBERS.add(subscriber)


def _unregister_kv_stream_subscriber(subscriber):
    with KV_STREAM_LOCK:
        KV_STREAM_SUBSCRIBERS.discard(subscriber)


UPDATE_LOCK = threading.Lock()
UPDATE_STATE = {'lastCheck': None, 'lastUpdate': None}
UPDATE_PROGRESS_LOCK = threading.Lock()
UPDATE_PROGRESS = {'runId': '', 'status': 'idle', 'percent': 0, 'logs': []}
UPDATE_REMOTE = os.environ.get('PROJECT_DASHBOARD_UPDATE_REMOTE', 'origin')
UPDATE_BRANCH = os.environ.get('PROJECT_DASHBOARD_UPDATE_BRANCH', 'main')
STARTED_AT = utc_now_iso_z()


def _update_progress(status, percent, message, run_id=None):
    with UPDATE_PROGRESS_LOCK:
        if run_id is not None:
            UPDATE_PROGRESS.update(runId=run_id, logs=[])
        UPDATE_PROGRESS['status'] = status
        UPDATE_PROGRESS['percent'] = percent
        if message:
            safe_message = re.sub(r'(https?://)[^/@\s]+@', r'\1[redacted]@', str(message))
            UPDATE_PROGRESS['logs'].append(safe_message[-4000:])
            UPDATE_PROGRESS['logs'] = UPDATE_PROGRESS['logs'][-50:]


def _update_progress_snapshot():
    with UPDATE_PROGRESS_LOCK:
        return {**UPDATE_PROGRESS, 'logs': list(UPDATE_PROGRESS['logs'])}


def _git(*args, timeout=60):
    env = dict(os.environ, GIT_TERMINAL_PROMPT='0')
    result = subprocess.run(['git', '-C', ROOT] + list(args), capture_output=True, text=True, timeout=timeout, env=env)
    if result.returncode != 0:
        raise RuntimeError((result.stderr or result.stdout or 'git ' + ' '.join(args) + ' fehlgeschlagen').strip())
    return result.stdout.strip()


def get_today_dashboard_commits():
    today = date.today()
    start = datetime.combine(today, datetime_time.min).astimezone()
    end = datetime.combine(today + timedelta(days=1), datetime_time.min).astimezone()
    output = _git('log', '--no-merges', '--since-as-filter=' + start.isoformat(),
                  '--format=%ct%x1f%H%x1f%s', 'HEAD')
    commits = []
    for line in output.splitlines():
        timestamp, sha, subject = line.split('\x1f', 2)
        if start.timestamp() <= int(timestamp) < end.timestamp():
            if not re.fullmatch(r'[0-9a-f]{40,64}', sha):
                raise ValueError('Ungueltige Commit-Kennung.')
            body = _git('show', '-s', '--format=%B', sha)
            files = _git('show', '--format=', '--name-only', '--no-renames',
                         '--no-ext-diff', '--no-textconv', sha, '--').splitlines()
            patch = _git('show', '--format=', '--no-renames', '--no-ext-diff',
                         '--no-textconv', '--no-color', sha, '--')
            commits.append({'sha': sha, 'subject': subject, 'message': body,
                            'files': files, 'patch': patch})
    return {'date': today.isoformat(), 'commits': commits}


def _changelog_version():
    try:
        with open(os.path.join(ROOT, 'Changelog.md'), encoding='utf-8') as handle:
            match = re.search(r'^## \[(\d[^\]]*)\](?:\s*-\s*(\S+))?', handle.read(), re.M)
        return {'version': match.group(1), 'date': match.group(2) or ''} if match else {'version': '', 'date': ''}
    except OSError:
        return {'version': '', 'date': ''}


def asset_version(asset):
    """Cache-busting version of a script in app.html (e.g. modules/dev-studio.js?v=20261206h); open tabs compare it
    with the version they loaded to notice that the server was updated after the page was opened."""
    try:
        with open(os.path.join(ROOT, 'app.html'), encoding='utf-8') as handle:
            match = re.search(re.escape(asset) + r'\?v=([\w.-]+)', handle.read())
        return match.group(1) if match else ''
    except OSError:
        return ''


def get_version_info():
    info = {'startedAt': STARTED_AT, 'remote': UPDATE_REMOTE, 'branch': UPDATE_BRANCH,
            'python': sys.version.split()[0], 'db': DB_PATH, 'gitAvailable': True}
    info.update(_changelog_version())
    try:
        info['commit'] = _git('rev-parse', 'HEAD')
        info['shortCommit'] = info['commit'][:7]
        info['currentBranch'] = _git('rev-parse', '--abbrev-ref', 'HEAD')
        info['commitDate'], info['commitAuthor'], info['commitSubject'] = _git('log', '-1', '--format=%cI%x1f%an%x1f%s').split('\x1f')
        info['dirty'] = bool(_git('status', '--porcelain', '--untracked-files=no'))
        try:
            info['describe'] = _git('describe', '--tags', '--always')
            info['remoteUrl'] = re.sub(r'//[^/@]+@', '//', _git('remote', 'get-url', UPDATE_REMOTE))
        except RuntimeError:
            info.setdefault('describe', info['shortCommit'])
    except (RuntimeError, OSError, subprocess.SubprocessError) as exc:
        info['gitAvailable'] = False
        info['error'] = str(exc)
    try:
        info['dbSizeBytes'] = os.path.getsize(DB_PATH)
    except OSError:
        info['dbSizeBytes'] = None
    info['lastCheck'] = UPDATE_STATE['lastCheck']
    info['lastUpdate'] = UPDATE_STATE['lastUpdate']
    return info


def check_for_update():
    _git('fetch', '--quiet', UPDATE_REMOTE, UPDATE_BRANCH, timeout=120)
    remote_ref = 'FETCH_HEAD'
    remote_commit = _git('rev-parse', remote_ref)
    head = _git('rev-parse', 'HEAD')
    behind = int(_git('rev-list', '--count', 'HEAD..' + remote_ref))
    ahead = int(_git('rev-list', '--count', remote_ref + '..HEAD'))
    commits = []
    if behind:
        for line in _git('log', '--max-count=30', '--format=%h%x1f%an%x1f%cI%x1f%s', 'HEAD..' + remote_ref).splitlines():
            sha, author, when, subject = line.split('\x1f', 3)
            commits.append({'sha': sha, 'author': author, 'date': when, 'subject': subject})
    result = {'checkedAt': utc_now_iso_z(), 'remoteCommit': remote_commit, 'remoteShortCommit': remote_commit[:7],
              'behind': behind, 'ahead': ahead, 'updateAvailable': behind > 0 and ahead == 0,
              'diverged': behind > 0 and ahead > 0, 'upToDate': remote_commit == head, 'commits': commits}
    UPDATE_STATE['lastCheck'] = result
    return result


def apply_update():
    """Validate and fast-forward to the remote branch. Returns (result, restart_needed)."""
    started = utc_now_iso_z()
    result = {'startedAt': started, 'from': '', 'to': '', 'ok': False, 'rolledBack': False, 'message': ''}
    try:
        _update_progress('running', 5, 'Git: Arbeitsverzeichnis und aktuellen Commit pruefen.')
        previous = _git('rev-parse', 'HEAD')
        result['from'] = previous[:7]
        if _git('status', '--porcelain', '--untracked-files=no'):
            raise RuntimeError('Lokale Aenderungen an versionierten Dateien vorhanden - Update abgebrochen.')
        _update_progress('running', 15, 'Git: Update-Quelle abrufen und Commit-Historie vergleichen.')
        check = check_for_update()
        _update_progress('running', 35, 'Git: Vergleich abgeschlossen; ' + str(check['behind']) + ' neue Commit(s).')
        if check['ahead']:
            raise RuntimeError('Lokale Commits weichen vom Repository ab - automatisches Update nicht moeglich.')
        if not check['behind']:
            result.update(ok=True, to=previous[:7], finishedAt=utc_now_iso_z(), message='Bereits auf dem neuesten Stand.')
            UPDATE_STATE['lastUpdate'] = result
            _update_progress('complete', 100, result['message'])
            return result, False
        remote_commit = check['remoteCommit']
        _update_progress('running', 40, 'Serverdatei des Ziel-Commits auf Syntax pruefen.')
        source = subprocess.run(
            ['git', '-C', ROOT, 'show', remote_commit + ':storage_server.py'],
            capture_output=True, timeout=60, env=dict(os.environ, GIT_TERMINAL_PROMPT='0')
        )
        if source.returncode:
            raise RuntimeError('Serverdatei im Update konnte nicht gelesen werden: ' + source.stderr.decode('utf-8', 'replace').strip())
        try:
            compile(source.stdout, 'storage_server.py', 'exec')
        except (SyntaxError, ValueError) as exc:
            raise RuntimeError('Syntaxpruefung des neuen Servers fehlgeschlagen: ' + str(exc)) from exc
        _update_progress('running', 55, 'Syntaxpruefung erfolgreich. Datenbank-Backup erstellen.')
        try:
            if not ensure_daily_backup(force=True):
                raise RuntimeError('Kein Datenbank-Backup erstellt.')
        except Exception as exc:
            raise RuntimeError('Datenbank-Backup vor dem Update fehlgeschlagen: ' + str(exc))
        _update_progress('running', 70, 'Datenbank-Backup erstellt. Git-Fast-Forward ausfuehren.')
        merge_output = _git('merge', '--ff-only', remote_commit, timeout=120)
        if merge_output:
            _update_progress('running', 85, merge_output)
        result.update(ok=True, to=remote_commit[:7], commits=check['behind'], finishedAt=utc_now_iso_z(),
                      message='Update installiert. Server wird neu gestartet.')
        UPDATE_STATE['lastUpdate'] = result
        _update_progress('restarting', 90, result['message'])
        return result, True
    except Exception as exc:
        result['message'] = str(exc)
        result['finishedAt'] = utc_now_iso_z()
        UPDATE_STATE['lastUpdate'] = result
        _update_progress('error', _update_progress_snapshot()['percent'], 'Fehler: ' + result['message'])
        return result, False


def _restart_server_later():
    def restart():
        time.sleep(1.0)
        try:
            os.execv(sys.executable, [sys.executable] + sys.argv)
        except OSError:
            os._exit(3)
    threading.Thread(target=restart, daemon=True).start()


class StorageConflict(Exception):
    pass


_MISSING = object()


class StorageBaseMismatch(Exception):
    pass


def _apply_storage_patch(current, patch):
    if not isinstance(patch, dict):
        raise ValueError('Ungueltige Speicherdifferenz.')
    digest, prefix, suffix, text = (patch.get('baseHash'), patch.get('prefix'),
                                    patch.get('suffix'), patch.get('text'))
    if (not isinstance(digest, str) or not re.fullmatch(r'[0-9a-f]{64}', digest)
            or type(prefix) is not int or type(suffix) is not int or prefix < 0 or suffix < 0
            or not isinstance(text, str)):
        raise ValueError('Ungueltige Speicherdifferenz.')
    if current is None or hashlib.sha256(current.encode('utf-8')).hexdigest() != digest:
        raise StorageBaseMismatch()
    encoded = current.encode('utf-16-le')
    if (prefix + suffix) * 2 > len(encoded):
        raise ValueError('Ungueltige Speicherdifferenz.')
    tail = encoded[len(encoded) - suffix * 2:] if suffix else b''
    try:
        return (encoded[:prefix * 2] + text.encode('utf-16-le', 'surrogatepass') + tail).decode('utf-16-le')
    except UnicodeError as exc:
        raise ValueError('Ungueltige Speicherdifferenz.') from exc


def _commit_import_owners(value):
    owners = {}
    tasks = json.loads(value or '[]')
    if not isinstance(tasks, list):
        return owners
    for task in tasks:
        source = task.get('githubCommitImport') if isinstance(task, dict) else None
        if not isinstance(source, dict) or not source.get('repository'):
            continue
        project_ids = task.get('projectIds')
        projects = set(str(item) for item in project_ids if isinstance(item, (str, int))) if isinstance(project_ids, list) else set()
        if task.get('projectId'):
            projects.add(str(task['projectId']))
        raw_shas, commits = source.get('shas'), source.get('commits')
        shas = set(sha.strip().lower() for sha in raw_shas if isinstance(sha, str) and sha.strip()) if isinstance(raw_shas, list) else set()
        shas.update(item['sha'].strip().lower() for item in (commits if isinstance(commits, list) else [])
                    if isinstance(item, dict) and isinstance(item.get('sha'), str))
        for project in projects:
            for sha in shas:
                owners.setdefault((project, str(source['repository']).strip().lower(), sha), set()).add(str(task.get('id')))
    return owners


def _merge_storage_value(base, local, remote, latest_wins=False):
    if local == base:
        return remote
    if remote == base or local == remote:
        return local
    if all(isinstance(item, dict) for item in (base, local, remote)):
        result = {}
        for key in base.keys() | local.keys() | remote.keys():
            values = (base.get(key, _MISSING), local.get(key, _MISSING), remote.get(key, _MISSING))
            first_task_history = (key == 'history' and base.get('id') is not None
                                  and 'status' in local and 'status' in remote
                                  and all(isinstance(value, list) and all(
                                      isinstance(entry, dict) and 'id' in entry and 'status' in entry and 'at' in entry
                                      for entry in value) for value in values[1:]))
            if (key == 'completionEvents' or first_task_history) and values[0] is _MISSING and all(isinstance(value, list) for value in values[1:]):
                values = ([], values[1], values[2])
            if (key == 'knowledgeActivity' and (values[0] is _MISSING or isinstance(values[0], list))
                    and all(isinstance(value, list) and all(isinstance(event, dict) for event in value) for value in values[1:])
                    and values[1] != values[0] and values[2] != values[0] and values[1] != values[2]):
                def event_key(event):
                    if isinstance(event.get('id'), (str, int)) and not isinstance(event.get('id'), bool):
                        return ('id', str(event['id']))
                    return ('content', json.dumps(event, sort_keys=True, ensure_ascii=False))

                value = list(values[2])
                remote_counts = Counter(event_key(event) for event in values[2])
                local_counts = Counter()
                for event in values[1]:
                    identity = event_key(event)
                    local_counts[identity] += 1
                    if local_counts[identity] > remote_counts[identity]:
                        value.append(event)
            elif key in ('dashboardPresenceAt', 'updatedAt') and all(isinstance(value, str) and re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z', value) for value in values[1:]):
                value = max(values[1:])
            else:
                value = _merge_storage_value(*values, latest_wins=latest_wins)
            if value is not _MISSING:
                result[key] = value
        return result
    if all(isinstance(item, list) for item in (base, local, remote)):
        def keyed(items):
            if not all(isinstance(item, dict) and isinstance(item.get('id'), (str, int)) and not isinstance(item.get('id'), bool) for item in items):
                return None
            result = {str(item['id']): item for item in items}
            return result if len(result) == len(items) else None

        maps = [keyed(items) for items in (base, local, remote)]
        if all(item is not None for item in maps):
            base_map, local_map, remote_map = maps
            base_order = list(base_map)
            reordered = False
            for current in (local_map, remote_map):
                if [key for key in current if key in base_map] != [key for key in base_order if key in current]:
                    if latest_wins:
                        reordered = True
                        break
                    raise StorageConflict()
            result = []
            order = (list(local_map) + [key for key in remote_map if key not in local_map]) if reordered else (
                list(remote_map) + [key for key in local_map if key not in remote_map])
            for key in order:
                value = _merge_storage_value(base_map.get(key, _MISSING), local_map.get(key, _MISSING),
                                             remote_map.get(key, _MISSING), latest_wins=latest_wins)
                if value is not _MISSING:
                    result.append(value)
            return result
    if latest_wins:
        return local
    raise StorageConflict()


def _merge_storage_text(base, local, remote, latest_wins=False):
    if local == base:
        return remote
    if remote == base or local == remote:
        return local
    if (local is None or remote is None) and not latest_wins:
        raise StorageConflict()
    try:
        local_value, remote_value = json.loads(local), json.loads(remote)
        if base is None:
            if isinstance(local_value, list) and isinstance(remote_value, list):
                base_value = []
            elif isinstance(local_value, dict) and isinstance(remote_value, dict):
                base_value = {}
            else:
                raise StorageConflict()
        else:
            base_value = json.loads(base)
    except (ValueError, TypeError):
        if latest_wins:
            return local
        raise StorageConflict()
    return json.dumps(_merge_storage_value(base_value, local_value, remote_value, latest_wins=latest_wins),
                      ensure_ascii=False, separators=(',', ':'))


class StorageHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        ensure_daily_backup()
        parsed = urlparse(self.path)
        if parsed.path == '/api/auth/users':
            with self._auth_connection() as connection:
                users = []
                for employee in self._auth_employees(connection):
                    login = employee.get('auth', {}).get('login', {})
                    if login.get('enabled') and login.get('passwordHash') and login.get('username'):
                        users.append({'username': login['username'], 'name': str(employee.get('name') or login['username'])})
            users.sort(key=lambda user: (user['name'].casefold(), user['username']))
            self._send_json({'users': users})
            return
        if parsed.path == '/api/kv/stream':
            if not self._require_session(parsed.path):
                return
            self._handle_kv_stream()
            return
        if not self._require_session(parsed.path):
            return
        if parsed.path == '/api/voice':
            self._voice_list()
            return
        if parsed.path == '/api/voice/mine':
            try:
                self._send_json({'entries': voice_inbox.list_own_entries(
                    connect_sqlite, VOICE_DB_PATH, self._verified_session[0])})
            except (sqlite3.Error, OSError) as exc:
                self._send_json({'error': 'Aufnahmestatus konnte nicht geladen werden: ' + str(exc)}, status=500)
            return
        if parsed.path.startswith('/api/voice/audio/'):
            self._voice_audio(parsed.path.rsplit('/', 1)[-1])
            return
        if parsed.path.startswith('/api/task-attachments/'):
            self._handle_task_attachment_get(parsed.path)
            return
        meeting_project_id = self._extract_meeting_project_id(parsed.path)
        if meeting_project_id:
            self._handle_meetings_get(meeting_project_id)
            return
        if parsed.path == '/api/auth/session':
            session = self._verified_session
            self._send_json({'ok': True, 'employeeId': session[0], 'remember': session[1]})
            return
        if parsed.path == '/api/auth/sessions':
            self._send_sessions()
            return
        if parsed.path == '/api/kv':
            if 'key' in parse_qs(parsed.query or '', keep_blank_values=True):
                self._send_kv_value(parsed)
                return
            self._send_kv_snapshot()
            return
        if parsed.path == '/api/github/repo':
            self._handle_github_repo_get(parsed)
            return
        if parsed.path == '/api/github/commits':
            self._handle_github_commits_get(parsed)
            return
        if parsed.path == '/api/github/commit':
            self._handle_github_commit_get(parsed)
            return
        if parsed.path == '/api/github/branches':
            self._handle_github_branches_get(parsed)
            return
        if parsed.path == '/api/system/version':
            if self._require_admin():
                self._send_json(get_version_info())
            return
        if parsed.path == '/api/system/daily-commits':
            if self._require_admin():
                try:
                    self._send_json(get_today_dashboard_commits())
                except (RuntimeError, OSError, subprocess.SubprocessError, ValueError) as exc:
                    self._send_json({'error': 'Commits konnten nicht geladen werden: ' + str(exc)}, status=502)
            return
        if parsed.path == '/api/dashboard/updates':
            self._send_dashboard_updates()
            return
        if parsed.path == '/api/system/update/progress':
            if self._require_admin():
                self._send_json(_update_progress_snapshot())
            return
        if parsed.path == '/api/ai/health':
            self._send_json(self._check_ai_health())
            return
        if parsed.path == '/api/project-knowledge/runs':
            include_details = parse_qs(parsed.query).get('details') == ['1']
            with KNOWLEDGE_RUN_LOCK:
                now = time.monotonic()
                expired = [key for key, value in KNOWLEDGE_RUNS.items() if now - value['seen'] > KNOWLEDGE_RUN_TTL]
                for key in expired:
                    del KNOWLEDGE_RUNS[key]
                runs = [dict(value['run']) for value in KNOWLEDGE_RUNS.values()]
            if not include_details:
                for run in runs:
                    run.pop('preview', None)
                    run.pop('logs', None)
            self._send_json({'runs': runs})
            return
        if parsed.path == '/api/ai/instances':
            self._send_json(self._ollama_instances_status())
            return
        if parsed.path == '/api/ai/project-knowledge':
            self._handle_project_knowledge_get(parsed)
            return
        if parsed.path == '/api/project-knowledge/history':
            self._handle_project_knowledge_history(parsed)
            return
        if parsed.path == '/api/project-knowledge/document-history':
            self._handle_knowledge_document_history_get(parsed)
            return
        if parsed.path == '/api/project-knowledge/draft':
            self._handle_project_knowledge_draft_get(parsed)
            return
        if parsed.path == '/api/project-knowledge/resume':
            self._handle_project_knowledge_resume_get(parsed)
            return
        if parsed.path.startswith('/api/dev/'):
            self._handle_dev_get(parsed)
            return
        if parsed.path == '/api/hosting/checks':
            try:
                conn = open_db_connection()
                try:
                    checks = hosting_monitor.read_checks(conn)
                    dns_info = hosting_dns.read_info(conn)
                finally:
                    conn.close()
                self._send_json({'checks': checks, 'dnsInfo': dns_info})
            except (sqlite3.Error, ValueError, json.JSONDecodeError) as exc:
                self._send_json({'error': 'Hosting-Prüfungen konnten nicht geladen werden: ' + str(exc)}, status=500)
            return
        if parsed.path == '/api/hosting/screenshot':
            self._handle_hosting_screenshot_get(parsed)
            return
        if parsed.path == '/api/health':
            self._send_json({
                'status': 'ok',
                'db': DB_PATH,
                'knowledgeDir': KNOWLEDGE_DIR,
                'bootstrap': BOOTSTRAP_STATUS
            })
            return
        self._serve_static(parsed.path)

    def do_POST(self):
        ensure_daily_backup()
        if not self._is_request_origin_allowed():
            self._send_json({'error': 'Origin not allowed.'}, status=403)
            return
        parsed = urlparse(self.path)
        if parsed.path == '/api/auth/login':
            self._handle_login()
            return
        if parsed.path == '/api/auth/logout':
            with self._auth_connection() as connection:
                connection.execute('DELETE FROM auth_sessions WHERE token = ?', (self._session_token(),))
                connection.execute('DELETE FROM auth_session_details WHERE token = ?', (self._session_token(),))
                connection.execute('DELETE FROM auth_session_clients WHERE token = ?', (self._session_token(),))
            self._auth_cookie = AUTH_COOKIE + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'
            self._send_json({'ok': True})
            return
        if not self._require_session(parsed.path):
            return
        if parsed.path == '/api/voice':
            self._voice_create()
            return
        if parsed.path == '/api/voice/retry':
            self._voice_retry()
            return
        if parsed.path == '/api/voice/approve':
            self._voice_approve()
            return
        if parsed.path == '/api/auth/presence':
            self._handle_session_presence()
            return
        if parsed.path == '/api/task-attachments':
            self._handle_task_attachment_post()
            return
        meeting_project_id = self._extract_meeting_project_id(parsed.path)
        if meeting_project_id:
            self._handle_meetings_post(meeting_project_id)
            return
        if parsed.path in ('/api/system/update/check', '/api/system/update/apply'):
            self._handle_system_update(parsed.path.endswith('/apply'))
            return
        if parsed.path == '/api/dashboard/updates':
            self._save_dashboard_updates()
            return
        if parsed.path == '/api/ai/dashboard-updates':
            self._generate_dashboard_updates()
            return
        if parsed.path == '/api/kv':
            self._handle_kv_post()
            return
        if parsed.path == '/api/hosting/screenshot':
            self._handle_hosting_screenshot_post()
            return
        if parsed.path == '/api/ai/project-knowledge':
            self._handle_project_knowledge_post()
            return
        if parsed.path == '/api/project-knowledge/runs':
            self._handle_knowledge_run_status()
            return
        if parsed.path == '/api/project-knowledge':
            self._handle_project_knowledge_save()
            return
        if parsed.path == '/api/project-knowledge/document-history':
            self._handle_knowledge_document_history_save()
            return
        if parsed.path == '/api/project-knowledge/draft':
            self._handle_project_knowledge_draft_post()
            return
        if parsed.path == '/api/project-knowledge/resume':
            self._handle_project_knowledge_resume_post()
            return
        if parsed.path == '/api/ai/project-context':
            self._handle_project_context_post()
            return
        if parsed.path == '/api/ai/meeting-to-concept':
            self._handle_meeting_to_concept_post()
            return
        if parsed.path == '/api/ai/concept-to-plan':
            self._handle_concept_to_plan_post()
            return
        if parsed.path == '/api/ai/plan-to-tasks':
            self._handle_plan_to_tasks_post()
            return
        if parsed.path == '/api/ai/meeting-task-draft':
            self._handle_meeting_task_draft_post()
            return
        if parsed.path == '/api/ai/project-milestones-draft':
            self._handle_project_milestones_draft_post()
            return
        if parsed.path == '/api/github/e2e-workflow':
            self._handle_github_e2e_workflow_post()
            return
        if parsed.path == '/api/github/repo-search':
            self._handle_github_repo_search_post()
            return
        if parsed.path == '/api/routines/execute':
            self._handle_routine_execute_post()
            return
        if parsed.path == '/api/ai/dev-generate':
            self._handle_dev_generate_post()
            return
        if parsed.path.startswith('/api/dev/'):
            self._handle_dev_post(parsed.path)
            return
        self.send_response(404)
        self.end_headers()

    def _voice_manager(self):
        with self._auth_connection() as connection:
            for employee in self._auth_employees(connection):
                if (str(employee.get('id')) == self._verified_session[0] and
                        employee.get('auth', {}).get('accessLevel') in ('admin', 'management')):
                    return True
        self._send_json({'error': 'Nur Management und Administratoren duerfen Sprachaufnahmen pruefen.'}, status=403)
        return False

    def _voice_projects(self):
        conn = open_db_connection()
        try:
            row = conn.execute('SELECT value FROM kv_store WHERE key=?', ('pd_projects',)).fetchone()
            projects = json.loads(row[0]) if row else []
            if not isinstance(projects, list):
                raise ValueError('Projektliste ist ungueltig.')
            return [{'id': str(item['id']), 'name': str(item.get('name') or item.get('title') or '')[:500]}
                    for item in projects if isinstance(item, dict) and item.get('id')]
        finally:
            conn.close()

    def _voice_list(self):
        if not self._voice_manager():
            return
        try:
            self._send_json({'entries': voice_inbox.list_entries(connect_sqlite, VOICE_DB_PATH)})
        except (sqlite3.Error, ValueError, OSError) as exc:
            self._send_json({'error': 'Sprachaufnahmen konnten nicht geladen werden: ' + str(exc)}, status=500)

    def _voice_audio(self, entry_id):
        if not self._voice_manager():
            return
        try:
            row = voice_inbox.audio_for(connect_sqlite, VOICE_DB_PATH, entry_id)
            if not row:
                self._send_json({'error': 'Aufnahme nicht gefunden.'}, status=404)
                return
            self.send_response(200)
            self.send_header('Content-Type', row[0])
            self.send_header('Content-Length', str(len(row[1])))
            self.send_header('Cache-Control', 'no-store')
            self._apply_security_headers()
            self.end_headers()
            self.wfile.write(row[1])
        except (sqlite3.Error, OSError) as exc:
            self._send_json({'error': 'Aufnahme konnte nicht geladen werden: ' + str(exc)}, status=500)

    def _voice_create(self):
        if not VOICE_SLOTS.acquire(blocking=False):
            self._send_json({'error': 'Der Spracheingang ist ausgelastet. Bitte spaeter erneut versuchen.'}, status=503)
            return
        scheduled = False
        entry_id = None
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if length <= 0 or length > voice_inbox.MAX_AUDIO_BYTES:
                raise ValueError('Die Aufnahme darf hoechstens 12 MB gross sein.')
            audio = self.rfile.read(length)
            if len(audio) != length:
                raise ValueError('Die Aufnahme wurde unvollstaendig uebertragen.')
            entry_id = voice_inbox.create(connect_sqlite, VOICE_DB_PATH, self._verified_session[0],
                                          self._session_employee_name(), self.headers.get('Content-Type', ''), audio)
            self._voice_schedule(entry_id)
            scheduled = True
            self._send_json({'ok': True, 'id': entry_id}, status=201)
        except ValueError as exc:
            self._send_json({'error': str(exc)}, status=400)
        except (sqlite3.Error, OSError, RuntimeError) as exc:
            if entry_id:
                voice_inbox.set_status(connect_sqlite, VOICE_DB_PATH, entry_id, 'error',
                                       error='Verarbeitung konnte nicht gestartet werden.')
            self._send_json({'error': 'Aufnahme konnte nicht gespeichert werden: ' + str(exc)}, status=500)
        finally:
            if not scheduled:
                VOICE_SLOTS.release()

    def _voice_schedule(self, entry_id):
        def run():
            try:
                voice_inbox.process(connect_sqlite, VOICE_DB_PATH, entry_id, self._voice_projects)
            finally:
                VOICE_SLOTS.release()
        VOICE_EXECUTOR.submit(run)

    def _voice_json(self):
        length = int(self.headers.get('Content-Length', '0'))
        if length <= 0 or length > voice_inbox.MAX_JSON_BYTES:
            raise ValueError('Ungueltige Anfragelaenge.')
        payload = json.loads(self.rfile.read(length))
        if not isinstance(payload, dict) or not re.fullmatch(r'[0-9a-f]{32}', str(payload.get('id') or '')):
            raise ValueError('Ungueltige Aufnahme-ID.')
        return payload

    def _voice_retry(self):
        if not self._voice_manager():
            return
        if not VOICE_SLOTS.acquire(blocking=False):
            self._send_json({'error': 'Der Spracheingang ist ausgelastet. Bitte spaeter erneut versuchen.'}, status=503)
            return
        scheduled = False
        entry_id = None
        try:
            payload = self._voice_json()
            if not voice_inbox.retry(connect_sqlite, VOICE_DB_PATH, payload['id']):
                self._send_json({'error': 'Aufnahme nicht gefunden oder nicht erneut verarbeitbar.'}, status=409)
                return
            entry_id = payload['id']
            self._voice_schedule(payload['id'])
            scheduled = True
            self._send_json({'ok': True})
        except (ValueError, sqlite3.Error, OSError, RuntimeError) as exc:
            if entry_id:
                voice_inbox.set_status(connect_sqlite, VOICE_DB_PATH, entry_id, 'error',
                                       error='Verarbeitung konnte nicht gestartet werden.')
            self._send_json({'error': str(exc)}, status=400)
        finally:
            if not scheduled:
                VOICE_SLOTS.release()

    def _voice_approve(self):
        if not self._voice_manager():
            return
        try:
            payload = self._voice_json()
            tasks = payload.get('tasks')
            if not isinstance(tasks, list) or not 1 <= len(tasks) <= 50:
                raise ValueError('Mindestens eine und hoechstens 50 Aufgaben sind erforderlich.')
            with voice_inbox.LOCK:
                entries = voice_inbox.list_entries(connect_sqlite, VOICE_DB_PATH)
                entry = next((item for item in entries if item['id'] == payload['id']), None)
                if not entry or entry['status'] != 'ready':
                    self._send_json({'error': 'Aufnahme ist nicht zur Uebernahme bereit.'}, status=409)
                    return
                valid_projects = {item['id'] for item in self._voice_projects()}
                with self._auth_connection() as connection:
                    valid_employees = {str(item.get('id')) for item in self._auth_employees(connection)}
                prepared = []
                now = utc_now_iso_z()
                for index, task in enumerate(tasks):
                    if not isinstance(task, dict):
                        raise ValueError('Ungueltige Aufgabe.')
                    title = str(task.get('title') or '').strip()
                    description = str(task.get('description') or '').strip()
                    project_id = str(task.get('projectId') or '')
                    assignee_id = str(task.get('assigneeId') or '')
                    subtasks = task.get('subtasks')
                    if not title or len(title) > 500 or len(description) > 10000 or project_id not in valid_projects:
                        raise ValueError('Jede Aufgabe benoetigt einen gueltigen Titel und ein Projekt.')
                    if assignee_id and assignee_id not in valid_employees:
                        raise ValueError('Mitarbeiterzuordnung ist ungueltig.')
                    if (not isinstance(subtasks, list) or len(subtasks) > 50 or
                            any(not isinstance(s, str) or len(s) > 500 for s in subtasks)):
                        raise ValueError('Ungueltige Teilaufgaben.')
                    prepared.append({'id': 'voice_' + payload['id'] + '_' + str(index), 'voiceEntryId': payload['id'],
                                     'title': title, 'description': description, 'projectId': project_id,
                                     'projectIds': [project_id], 'assigneeId': assignee_id or None,
                                     'assigneeIds': [assignee_id] if assignee_id else [], 'status': 'backlog',
                                     'assignmentResponseAssigneeIds': [assignee_id] if assignee_id else [],
                                     'assignmentResponses': ({assignee_id: {'status': 'pending', 'assignedAt': now,
                                                                             'respondedAt': '', 'text': ''}}
                                                             if assignee_id else {}),
                                     'priority': 'medium', 'urgency': 'normal', 'createdAt': now, 'updatedAt': now,
                                     'subtasks': [{'id': uuid.uuid4().hex, 'title': s.strip(), 'completed': False,
                                                   'createdAt': now} for s in subtasks if s.strip()]})
                with STORAGE_LOCK:
                    conn = open_db_connection()
                    try:
                        conn.execute('BEGIN IMMEDIATE')
                        row = conn.execute('SELECT value FROM kv_store WHERE key=?', ('pd_tasks',)).fetchone()
                        current = json.loads(row[0]) if row else []
                        if not isinstance(current, list):
                            raise ValueError('Aufgabenliste ist ungueltig.')
                        if not any(isinstance(item, dict) and item.get('voiceEntryId') == payload['id'] for item in current):
                            current.extend(prepared)
                            conn.execute('INSERT OR REPLACE INTO kv_store(key,value,updatedAt) VALUES (?,?,?)',
                                         ('pd_tasks', json.dumps(current, ensure_ascii=False), now))
                        _commit_durably(conn)
                    finally:
                        conn.close()
                self._invalidate_kv_snapshot()
                _next_kv_stream_event('set', 'pd_tasks')
                schedule_full_backup()
                if not voice_inbox.set_status(connect_sqlite, VOICE_DB_PATH, payload['id'], 'adopted'):
                    raise RuntimeError('Aufgaben gespeichert, aber Pruefstatus konnte nicht aktualisiert werden.')
            self._send_json({'ok': True})
        except (ValueError, sqlite3.Error, OSError, RuntimeError) as exc:
            self._send_json({'error': str(exc)}, status=400)

    def _hosting_screenshot_project(self, connection, project_id):
        project = next((item for item in hosting_monitor.get_projects(connection)
                        if isinstance(item, dict) and str(item.get('id', '')) == project_id), None)
        hosting = project.get('hosting') if project else None
        url = hosting.get('url', '') if isinstance(hosting, dict) else ''
        if not isinstance(url, str) or not url:
            raise ValueError('Projekt oder Live-URL nicht gefunden.')
        screenshot_capture.parse_target(url)
        return url

    def _hosting_screenshot_table(self, connection):
        connection.execute('CREATE TABLE IF NOT EXISTS hosting_screenshots '
                           '(project_id TEXT PRIMARY KEY, url TEXT NOT NULL, created_at TEXT NOT NULL, image BLOB NOT NULL)')
        connection.commit()

    def _handle_hosting_screenshot_get(self, parsed):
        project_id = (parse_qs(parsed.query).get('projectId') or [''])[0]
        try:
            connection = open_db_connection()
            try:
                self._hosting_screenshot_table(connection)
                url = self._hosting_screenshot_project(connection, project_id)
                row = connection.execute('SELECT created_at, image FROM hosting_screenshots '
                                         'WHERE project_id = ? AND url = ?', (project_id, url)).fetchone()
            finally:
                connection.close()
            if not row:
                self._send_json({'error': 'Noch kein Screenshot vorhanden.'}, status=404)
                return
            if parse_qs(parsed.query).get('meta') == ['1']:
                self._send_json({'createdAt': row[0]})
                return
            self.send_response(200)
            self.send_header('Content-Type', 'image/png')
            self.send_header('Content-Length', str(len(row[1])))
            self.send_header('Cache-Control', 'no-store')
            self._apply_security_headers()
            self.end_headers()
            self.wfile.write(row[1])
        except ValueError as exc:
            self._send_json({'error': str(exc)}, status=404)
        except (sqlite3.Error, OSError) as exc:
            self._send_json({'error': 'Screenshot konnte nicht geladen werden: ' + str(exc)}, status=500)

    def _handle_hosting_screenshot_post(self):
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if length <= 0 or length > 8192:
                raise ValueError('Ungültige Anfragegröße.')
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict) or not isinstance(payload.get('projectId'), str):
                raise ValueError('Projektkennung fehlt.')
            project_id = payload['projectId']
            connection = open_db_connection()
            try:
                url = self._hosting_screenshot_project(connection, project_id)
            finally:
                connection.close()
        except (ValueError, json.JSONDecodeError) as exc:
            self._send_json({'error': str(exc)}, status=400)
            return
        except sqlite3.Error as exc:
            self._send_json({'error': 'Projekt konnte nicht geladen werden: ' + str(exc)}, status=500)
            return
        if not SCREENSHOT_LOCK.acquire(blocking=False):
            self._send_json({'error': 'Eine Screenshot-Erstellung läuft bereits. Bitte erneut versuchen.'}, status=409)
            return
        try:
            image = screenshot_capture.capture(url)
            created_at = utc_now_iso_z()
            connection = open_db_connection()
            try:
                self._hosting_screenshot_table(connection)
                if self._hosting_screenshot_project(connection, project_id) != url:
                    self._send_json({'error': 'Die Live-URL wurde während der Aufnahme geändert.'}, status=409)
                    return
                connection.execute('INSERT OR REPLACE INTO hosting_screenshots VALUES (?, ?, ?, ?)',
                                   (project_id, url, created_at, image))
                connection.commit()
            finally:
                connection.close()
            schedule_full_backup()
            self._send_json({'createdAt': created_at})
        except (RuntimeError, ValueError, sqlite3.Error, OSError, subprocess.SubprocessError) as exc:
            self._send_json({'error': 'Screenshot-Erstellung fehlgeschlagen: ' + str(exc)}, status=502)
        finally:
            SCREENSHOT_LOCK.release()

    def _handle_task_attachment_post(self):
        try:
            length = int(self.headers.get('Content-Length', ''))
            if length < 0:
                raise ValueError('Invalid content length')
        except ValueError:
            self._send_json({'error': 'Content-Length erforderlich.'}, status=400)
            return

        temporary_path = None
        try:
            os.makedirs(TASK_ATTACHMENT_DIR, exist_ok=True)
            descriptor, temporary_path = tempfile.mkstemp(prefix='.upload-', dir=TASK_ATTACHMENT_DIR)
            with os.fdopen(descriptor, 'wb') as output:
                remaining = length
                while remaining:
                    chunk = self.rfile.read(min(remaining, KV_STREAM_CHUNK_SIZE))
                    if not chunk:
                        raise OSError('Upload unvollstaendig.')
                    output.write(chunk)
                    remaining -= len(chunk)
                output.flush()
                os.fsync(output.fileno())
            attachment_id = uuid.uuid4().hex
            os.replace(temporary_path, os.path.join(TASK_ATTACHMENT_DIR, attachment_id))
            temporary_path = None
            _fsync_directory(TASK_ATTACHMENT_DIR)
        except OSError as exc:
            self._send_json({'error': 'Datei konnte nicht gespeichert werden: ' + str(exc)}, status=500)
            return
        finally:
            if temporary_path:
                try:
                    os.unlink(temporary_path)
                except OSError:
                    pass
        self._send_json({'url': '/api/task-attachments/' + attachment_id})

    def _handle_project_knowledge_get(self, parsed):
        if not self._require_admin():
            return
        project_id = (parse_qs(parsed.query).get('projectId') or [''])[0]
        try:
            conn = open_db_connection()
            try:
                project = next((item for item in hosting_monitor.get_projects(conn)
                                if isinstance(item, dict) and str(item.get('id', '')) == project_id), None)
            finally:
                conn.close()
            knowledge = project.get('aiKnowledge') if project else None
            path = knowledge.get('filePath', '') if isinstance(knowledge, dict) else ''
            if project and not path:
                path = 'data/project-knowledge/projekt-' + hashlib.sha256(project_id.encode('utf-8')).hexdigest() + '-roh.md'
            if not isinstance(path, str) or not re.fullmatch(r'/?data/project-knowledge/[A-Za-z0-9._-]+\.md', path):
                self._send_json({'error': 'Keine gueltige Wissensdatei im Projekt hinterlegt.'}, status=404)
                return
            root = os.path.realpath(KNOWLEDGE_DIR)
            filename = os.path.realpath(os.path.join(root, os.path.basename(path)))
            if os.path.commonpath([root, filename]) != root:
                self._send_json({'error': 'Ungültige Wissensdatei.'}, status=400)
                return
            with open(filename, 'rb') as handle:
                content = handle.read()
        except FileNotFoundError:
            self._send_json({'error': 'Die hinterlegte Wissensdatei wurde auf dem Server nicht gefunden. Bitte aus einer Sicherung wiederherstellen.'}, status=404)
            return
        except (OSError, sqlite3.Error, ValueError, json.JSONDecodeError) as exc:
            self._send_json({'error': 'Wissensdatei konnte nicht geladen werden: ' + str(exc)}, status=500)
            return
        self.send_response(200)
        self.send_header('Content-Type', 'text/plain; charset=utf-8')
        self.send_header('Content-Length', str(len(content)))
        self.send_header('Cache-Control', 'no-store')
        self._apply_security_headers()
        self.end_headers()
        self.wfile.write(content)

    def _handle_task_attachment_get(self, path):
        attachment_id = path.rsplit('/', 1)[-1]
        if not re.fullmatch(r'[0-9a-f]{32}', attachment_id):
            self._send_json({'error': 'Datei nicht gefunden.'}, status=404)
            return
        try:
            attachment = open(os.path.join(TASK_ATTACHMENT_DIR, attachment_id), 'rb')
        except OSError:
            self._send_json({'error': 'Datei nicht gefunden.'}, status=404)
            return
        with attachment:
            self.send_response(200)
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Content-Disposition', 'attachment')
            self.send_header('Content-Length', str(os.fstat(attachment.fileno()).st_size))
            self.send_header('Cache-Control', 'no-store')
            self._apply_cors_headers()
            self._apply_security_headers()
            self.end_headers()
            try:
                shutil.copyfileobj(attachment, self.wfile, KV_STREAM_CHUNK_SIZE)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def _handle_kv_post(self):
        length = int(self.headers.get('Content-Length', '0'))
        body = self.rfile.read(length).decode('utf-8') if length else '{}'
        try:
            payload = json.loads(body or '{}')
        except Exception as exc:
            self._send_json({'error': str(exc)}, status=400)
            return

        if payload.get('clear') is True:
            if not self._require_admin():
                return
            try:
                self._clear_all_values()
            except PermissionError as exc:
                self._send_json({'error': str(exc)}, status=403)
                return
            except Exception as exc:
                print('[Storage] Durable clear failed: ' + str(exc))
                self._send_json({'error': 'Serverseitige Speicherung fehlgeschlagen.'}, status=500)
                return
            _next_kv_stream_event('clear', '')
            self._send_json({'ok': True, 'cleared': True})
            return

        key = payload.get('key')
        value = payload.get('value')
        if not key:
            self._send_json({'error': 'Missing key'}, status=400)
            return

        patch = payload.get('patch')
        if patch is not None and ('baseValue' in payload or 'value' in payload):
            self._send_json({'error': 'Ungueltige Speicherdifferenz.'}, status=400)
            return
        if patch is None and 'baseValue' not in payload:
            self._send_json({'error': 'Ausgangsstand fehlt. Bitte die Anwendung neu laden.'}, status=428)
            return
        if 'baseValue' in payload and (payload['baseValue'] is not None and not isinstance(payload['baseValue'], str)):
            self._send_json({'error': 'Ungueltiger Ausgangsstand.'}, status=400)
            return
        if 'baseValue' in payload and value is not None and not isinstance(value, str):
            self._send_json({'error': 'Ungueltiger Speicherwert.'}, status=400)
            return
        try:
            saved_value = self._write_value(key, value, payload.get('baseValue'), True, patch=patch)
        except StorageBaseMismatch:
            self._send_json({'error': 'Ausgangsstand hat sich geaendert.', 'code': 'base_mismatch'}, status=409)
            return
        except ValueError as exc:
            self._send_json({'error': str(exc)}, status=400)
            return
        except PermissionError as exc:
            self._send_json({'error': str(exc)}, status=403)
            return
        except StorageConflict as exc:
            self._send_json({'error': str(exc) or 'Der Schreibvorgang wurde aus fachlichen Gruenden abgewiesen.',
                             'conflict': False}, status=409)
            return
        except Exception as exc:
            print('[Storage] Durable write failed for key {key}: {error}'.format(key=key, error=exc))
            self._send_json({'error': 'Serverseitige Speicherung fehlgeschlagen.'}, status=500)
            return
        _next_kv_stream_event('delete' if saved_value is None else 'set', key)
        response = {'ok': True, 'key': key}
        if patch is None and (payload.get('omitUnchangedValue') is not True or saved_value != value):
            response['value'] = saved_value
        self._send_json(response)

    def _send_dashboard_updates(self):
        try:
            conn = open_db_connection()
            try:
                row = conn.execute('SELECT value FROM kv_store WHERE key = ?', ('dashboard_updates',)).fetchone()
            finally:
                conn.close()
            self._send_json({'update': json.loads(row[0]) if row else None})
        except (sqlite3.Error, ValueError) as exc:
            self._send_json({'error': 'Neuerungen konnten nicht geladen werden: ' + str(exc)}, status=500)

    def _save_dashboard_updates(self):
        if not self._require_admin():
            return
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return
        features = payload.get('features')
        day = payload.get('date')
        if (not isinstance(day, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', day)
                or not isinstance(features, list) or not features
                or any(not isinstance(item, dict)
                       or not isinstance(item.get('title'), str) or not 1 <= len(item['title'].strip()) <= 120
                       or not isinstance(item.get('description'), str) or not 1 <= len(item['description'].strip()) <= 1800
                       or not isinstance(item.get('sources', []), list)
                       or any(not isinstance(source, dict)
                              or not isinstance(source.get('sha'), str)
                              or not re.fullmatch(r'[0-9a-f]{40,64}', source['sha'])
                              or not isinstance(source.get('subject', ''), str)
                              or len(source.get('subject', '')) > 500
                              for source in item.get('sources', []))
                       or item.get('sourceDetail', 'none') not in ('none', 'short', 'full')
                       for item in features)):
            self._send_json({'error': 'Ungueltige Zusammenfassung.'}, status=400)
            return
        try:
            date.fromisoformat(day)
        except ValueError:
            self._send_json({'error': 'Ungueltiges Datum.'}, status=400)
            return
        update = {'date': day, 'generatedAt': utc_now_iso_z(),
                  'features': [{'title': item['title'].strip(), 'description': item['description'].strip(),
                                **({'sourceDetail': item['sourceDetail'], 'sources': item['sources']}
                                   if item.get('sourceDetail', 'none') != 'none' else {})}
                               for item in features]}
        try:
            self._write_value('dashboard_updates', json.dumps(update, ensure_ascii=False))
        except (sqlite3.Error, OSError) as exc:
            self._send_json({'error': 'Neuerungen konnten nicht gespeichert werden: ' + str(exc)}, status=500)
            return
        _next_kv_stream_event('set', 'dashboard_updates')
        self._send_json({'update': update})

    def _delete_dashboard_updates(self):
        if not self._require_admin():
            return
        try:
            self._write_value('dashboard_updates', None)
        except (sqlite3.Error, OSError) as exc:
            self._send_json({'error': 'Neuerungen konnten nicht entfernt werden: ' + str(exc)}, status=500)
            return
        _next_kv_stream_event('delete', 'dashboard_updates')
        self._send_json({'update': None})

    def _generate_dashboard_updates(self):
        if not self._require_admin():
            return
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return
        config = payload.get('promptConfig') if isinstance(payload.get('promptConfig'), dict) else {}
        prompt = config.get('prompt')
        if not isinstance(prompt, str) or not prompt.strip():
            self._send_json({'error': 'KI-Auftrag fehlt.'}, status=400)
            return
        model = str(config.get('model') or payload.get('model') or OLLAMA_DEFAULT_MODEL).strip()
        try:
            text, _ = self._call_ollama(model, prompt, temperature=self._read_temperature(config),
                                        max_tokens=self._read_max_tokens(config), response_format='json')
            parsed = self._extract_json_object(text)
            if not isinstance(parsed, dict) or not isinstance(parsed.get('features'), list):
                raise ValueError('Die KI hat keine gueltige Featureliste geliefert.')
        except (RuntimeError, ValueError) as exc:
            self._send_json({'error': str(exc)}, status=502)
            return
        self._send_json(parsed)

    def _handle_kv_stream(self):
        subscriber = queue.Queue(maxsize=256)
        _register_kv_stream_subscriber(subscriber)

        try:
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
            self.send_header('Cache-Control', 'no-cache')
            self.send_header('Connection', 'keep-alive')
            self._apply_cors_headers()
            self._apply_security_headers()
            self.end_headers()

            self._write_sse_event('ready', {
                'seq': 0,
                'action': 'ready',
                'key': '',
                'updatedAt': utc_now_iso_z()
            })

            while True:
                try:
                    event = subscriber.get(timeout=20)
                    self._write_sse_event('kv-update', event)
                except queue.Empty:
                    self.wfile.write(b': keep-alive\n\n')
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            return
        finally:
            _unregister_kv_stream_subscriber(subscriber)

    def _write_sse_event(self, event_name, payload):
        body = ''
        if payload is not None:
            body = json.dumps(payload, ensure_ascii=False)
        chunk = ('event: ' + str(event_name or 'message') + '\n' + 'data: ' + body + '\n\n').encode('utf-8')
        self.wfile.write(chunk)
        self.wfile.flush()

    def _handle_project_knowledge_post(self):
        if not self._require_admin():
            return
        length = int(self.headers.get('Content-Length', '0'))
        body = self.rfile.read(length).decode('utf-8') if length else '{}'
        try:
            payload = json.loads(body or '{}')
        except Exception as exc:
            self._send_json({'error': str(exc)}, status=400)
            return

        project_id = str(payload.get('projectId') or '').strip()
        project_title = str(payload.get('projectTitle') or '').strip()
        if not project_id or not project_title:
            self._send_json({'error': 'projectId and projectTitle are required.'}, status=400)
            return

        github = payload.get('github') if isinstance(payload.get('github'), dict) else {}
        snapshot = payload.get('snapshot') if isinstance(payload.get('snapshot'), dict) else {}
        model = str(payload.get('model') or OLLAMA_DEFAULT_MODEL).strip() or OLLAMA_DEFAULT_MODEL

        prompt = self._build_project_prompt(project_title, github, snapshot)
        knowledge_tokens = 4096
        knowledge_context_tokens = 8192
        if payload.get('analysisOnly') is True:
            prompt = str(payload.get('knowledgePrompt') or '').strip()
            config = payload.get('promptConfig') if isinstance(payload.get('promptConfig'), dict) else {}
            knowledge_tokens = self._read_max_tokens({'maxTokens': config.get('maxTokens', 4096)})
            knowledge_context_tokens = self._read_context_tokens(config)
            if not prompt or len(prompt.encode('utf-8')) + knowledge_tokens + 1024 > knowledge_context_tokens:
                self._send_json({'error': 'Projektwissen-Chunk ueberschreitet das Kontextbudget.',
                                 'code': 'AI_CONTEXT_LIMIT'}, status=400)
                return
        if payload.get('analysisOnly') is True and payload.get('stream') is True:
            self.send_response(200)
            self.send_header('Content-Type', 'application/x-ndjson; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Accel-Buffering', 'no')
            self.send_header('Connection', 'close')
            self._apply_security_headers()
            self.end_headers()
            self.close_connection = True

            def send_chunk(item):
                self.wfile.write((json.dumps(item, ensure_ascii=False) + '\n').encode('utf-8'))
                self.wfile.flush()

            try:
                self._call_ollama(model, prompt, max_tokens=knowledge_tokens, require_complete=True,
                                  num_ctx=knowledge_context_tokens, timeout=900,
                                  on_chunk=lambda text: send_chunk({'type': 'delta', 'text': text}))
                send_chunk({'type': 'done', 'model': model})
            except RuntimeError as exc:
                message = str(exc)
                code = ('AI_OUTPUT_TRUNCATED' if 'abgeschnitten' in message else
                        'AI_CONTEXT_LIMIT' if re.search(r'context.{0,30}(?:length|window|limit)|maximum context|prompt.{0,20}too long', message, re.I) else '')
                send_chunk({'type': 'error', 'error': message, 'code': code})
            except TimeoutError:
                send_chunk({'type': 'error', 'error': 'Die KI-Anfrage hat nach 15 Minuten das Zeitlimit erreicht. Bitte erneut versuchen.',
                            'code': 'AI_TIMEOUT'})
            except (BrokenPipeError, ConnectionResetError):
                pass
            return
        try:
            ai_text, _ai_chunks = self._call_ollama(model, prompt, max_tokens=knowledge_tokens, require_complete=True,
                                                     num_ctx=knowledge_context_tokens, timeout=900) if payload.get('analysisOnly') is True else self._call_ollama(model, prompt)
        except RuntimeError as exc:
            result = {'error': str(exc)}
            if 'abgeschnitten' in str(exc):
                result['code'] = 'AI_OUTPUT_TRUNCATED'
            elif re.search(r'context.{0,30}(?:length|window|limit)|maximum context|prompt.{0,20}too long', str(exc), re.I):
                result['code'] = 'AI_CONTEXT_LIMIT'
            self._send_json(result, status=502)
            return

        generated_at = utc_now_iso_z()
        if payload.get('analysisOnly') is True:
            self._send_json({'ok': True, 'model': model, 'generatedAt': generated_at, 'markdown': ai_text})
            return
        file_name = self._safe_file_name(project_id + '-' + project_title) + '-' + uuid.uuid4().hex + '-ki-wissen.md'
        relative_path = os.path.join('data', 'project-knowledge', file_name).replace('\\', '/')
        full_path = os.path.join(ROOT, relative_path)

        document = self._build_knowledge_document(
            project_id=project_id,
            project_title=project_title,
            github=github,
            generated_at=generated_at,
            model=model,
            ai_text=ai_text
        )

        _atomic_write_text(full_path, document)

        self._send_json({
            'ok': True,
            'projectId': project_id,
            'model': model,
            'generatedAt': generated_at,
            'filePath': '/' + relative_path,
            'bytes': len(document.encode('utf-8'))
        })

    def _knowledge_draft_path(self, project_id, scope=''):
        name = hashlib.sha256(project_id.encode('utf-8')).hexdigest()[:32]
        if scope:
            name += '-' + hashlib.sha256(scope.encode('utf-8')).hexdigest()[:32]
        name += '.json'
        return os.path.join(KNOWLEDGE_DRAFT_DIR, name)

    def _knowledge_resume_path(self, project_id):
        return self._knowledge_draft_path(project_id)[:-len('.json')] + '.resume.json'

    def _read_knowledge_resume(self, path):
        try:
            with open(path, 'r', encoding='utf-8') as handle:
                stored = json.load(handle)
        except (OSError, ValueError):
            return None
        if not isinstance(stored, dict):
            return None
        stored.setdefault('checkpointId', hashlib.sha256(json.dumps(
            {key: value for key, value in stored.items() if key != 'splits'}, sort_keys=True).encode()).hexdigest())
        return stored

    def _handle_project_knowledge_resume_get(self, parsed):
        if not self._require_admin():
            return
        project_id = ((parse_qs(parsed.query).get('projectId') or [''])[0]).strip()
        if not project_id:
            self._send_json({'error': 'projectId is required.'}, status=400)
            return
        with STORAGE_LOCK:
            checkpoint = self._read_knowledge_resume(self._knowledge_resume_path(project_id))
        self._send_json({'ok': True, 'checkpoint': checkpoint})

    # Prepared inputs (tree, commits, files, sections) of a paused generation, so a resume skips collecting them again.
    def _handle_project_knowledge_resume_post(self):
        if not self._require_admin():
            return
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return
        project_id = str(payload.get('projectId') or '').strip()
        if not project_id:
            self._send_json({'error': 'projectId is required.'}, status=400)
            return
        path = self._knowledge_resume_path(project_id)
        try:
            with STORAGE_LOCK:
                previous = self._read_knowledge_resume(path)
                if payload.get('clear') is True or payload.get('split') is not None:
                    if previous is not None and payload.get('checkpointId') != previous.get('checkpointId'):
                        self._send_json({'error': 'Der Fortsetzungsstand gehoert zu einem anderen KI-Lauf.'}, status=409)
                        return
                if payload.get('clear') is True:
                    try:
                        os.remove(path)
                    except FileNotFoundError:
                        pass
                    self._send_json({'ok': True})
                    return
                split = payload.get('split')
                if split is not None:
                    checkpoint = self._read_knowledge_resume(path)
                    if not isinstance(split, str) or not split or len(split) > 200 or checkpoint is None:
                        self._send_json({'error': 'Ungueltige Teilung oder kein Zwischenstand.'}, status=400)
                        return
                    splits = checkpoint.get('splits') if isinstance(checkpoint.get('splits'), list) else []
                    if split not in splits:
                        if len(splits) >= 10000:
                            self._send_json({'error': 'Zu viele Teilungen.'}, status=400)
                            return
                        splits.append(split)
                    checkpoint['splits'] = splits
                else:
                    checkpoint = payload.get('checkpoint')
                    if not isinstance(checkpoint, dict) or not isinstance(checkpoint.get('scope'), str):
                        self._send_json({'error': 'checkpoint is required.'}, status=400)
                        return
                    checkpoint.setdefault('checkpointId', hashlib.sha256(json.dumps(
                        {key: value for key, value in checkpoint.items() if key != 'splits'}, sort_keys=True).encode()).hexdigest())
                    if previous is not None and previous != checkpoint:
                        self._send_json({'error': 'Ein anderer Fortsetzungsstand ist bereits vorhanden. Bitte neu laden.'}, status=409)
                        return
                document = json.dumps(checkpoint, ensure_ascii=False)
                if len(document.encode('utf-8')) > 32 * 1024 * 1024:
                    self._send_json({'error': 'Zwischenstand ist groesser als 32 MB.'}, status=400)
                    return
                _atomic_write_text(path, document)
        except OSError as exc:
            self._send_json({'error': 'Zwischenstand konnte nicht gespeichert werden: ' + str(exc)}, status=500)
            return
        self._send_json({'ok': True})

    def _handle_project_knowledge_draft_get(self, parsed):
        if not self._require_admin():
            return
        project_id = ((parse_qs(parsed.query).get('projectId') or [''])[0]).strip()
        scope = (parse_qs(parsed.query).get('scope') or [''])[0]
        if not project_id:
            self._send_json({'error': 'projectId is required.'}, status=400)
            return
        try:
            with STORAGE_LOCK:
                conn = self._open_knowledge_draft(project_id, scope)
                try:
                    stored_scope = conn.execute('SELECT scope FROM meta WHERE id=1').fetchone()[0]
                    rows = conn.execute('SELECT key, text, model FROM items').fetchall() if stored_scope == scope else []
                finally:
                    conn.close()
        except (OSError, sqlite3.Error, ValueError) as exc:
            self._send_json({'error': 'Zwischenstand konnte nicht gelesen werden: ' + str(exc)}, status=500)
            return
        self._send_json({'ok': True, 'scope': scope,
                         'items': {key: {'text': text, 'model': model} for key, text, model in rows}})

    def _open_knowledge_draft(self, project_id, scope=''):
        path = self._knowledge_draft_path(project_id, scope)
        legacy_path = self._knowledge_draft_path(project_id)
        migrated_json = ''
        conn = open_db_connection(path + '.sqlite')
        try:
            with conn:
                conn.execute('CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY, scope TEXT NOT NULL, bytes INTEGER NOT NULL, count INTEGER NOT NULL)')
                conn.execute('CREATE TABLE IF NOT EXISTS items (key TEXT PRIMARY KEY, text TEXT NOT NULL, model TEXT NOT NULL, bytes INTEGER NOT NULL)')
                if conn.execute('SELECT 1 FROM meta WHERE id=1').fetchone() is None:
                    stored = {}
                    try:
                        with open(legacy_path, 'r', encoding='utf-8') as handle:
                            candidate = json.load(handle)
                        if isinstance(candidate, dict) and (not scope or candidate.get('scope') == scope):
                            stored = candidate
                            migrated_json = legacy_path
                    except FileNotFoundError:
                        pass
                    if not stored and scope and os.path.isfile(legacy_path + '.sqlite'):
                        legacy = open_db_connection(legacy_path + '.sqlite')
                        try:
                            legacy_scope = legacy.execute('SELECT scope FROM meta WHERE id=1').fetchone()
                            if legacy_scope and legacy_scope[0] == scope:
                                stored = {'scope': scope, 'items': {
                                    key: {'text': text, 'model': model}
                                    for key, text, model in legacy.execute('SELECT key, text, model FROM items')}}
                        finally:
                            legacy.close()
                    stored_scope = stored.get('scope', scope) if isinstance(stored, dict) else scope
                    items = stored.get('items', {}) if isinstance(stored, dict) else {}
                    total = 0
                    count = 0
                    if isinstance(items, dict):
                        for key, item in items.items():
                            if isinstance(key, str) and isinstance(item, dict) and isinstance(item.get('text'), str) and item['text'].strip():
                                model = str(item.get('model') or '')
                                size = len(json.dumps({key: {'text': item['text'], 'model': model}}, ensure_ascii=False).encode('utf-8'))
                                conn.execute('INSERT INTO items VALUES (?, ?, ?, ?)', (key, item['text'], model, size))
                                total += size
                                count += 1
                    conn.execute('INSERT INTO meta VALUES (1, ?, ?, ?)', (str(stored_scope), total, count))
            if migrated_json:
                os.remove(migrated_json)
            return conn
        except Exception:
            conn.close()
            raise

    def _handle_project_knowledge_draft_post(self):
        if not self._require_admin():
            return
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return
        project_id = str(payload.get('projectId') or '').strip()
        if not project_id:
            self._send_json({'error': 'projectId is required.'}, status=400)
            return
        try:
            with STORAGE_LOCK:
                scope = str(payload.get('scope') or '')
                items = payload.get('items')
                if not scope or (not payload.get('clear') and not isinstance(items, dict)):
                    self._send_json({'error': 'scope and items are required.'}, status=400)
                    return
                conn = self._open_knowledge_draft(project_id, scope)
                try:
                    conn.execute('BEGIN IMMEDIATE')
                    with conn:
                        old_scope, total, count = conn.execute('SELECT scope, bytes, count FROM meta WHERE id=1').fetchone()
                        if payload.get('clear') or payload.get('replace') is True:
                            actual = {key: {'text': text, 'model': model}
                                      for key, text, model in conn.execute('SELECT key, text, model FROM items')}
                            if payload.get('expectedItems') != actual:
                                raise StorageConflict('Der KI-Zwischenstand wurde in einer anderen Sitzung geaendert.')
                        if payload.get('clear') or payload.get('replace') is True or old_scope != scope:
                            conn.execute('DELETE FROM items')
                            total = 0
                            count = 0
                        for key, item in ({} if payload.get('clear') else items).items():
                            if isinstance(key, str) and isinstance(item, dict) and isinstance(item.get('text'), str) and item['text'].strip():
                                model = str(item.get('model') or '')
                                size = len(json.dumps({key: {'text': item['text'], 'model': model}}, ensure_ascii=False).encode('utf-8'))
                                previous = conn.execute('SELECT bytes, text, model FROM items WHERE key=?', (key,)).fetchone()
                                if previous and (previous[1], previous[2]) != (item['text'], model):
                                    raise StorageConflict('Dieser KI-Abschnitt wurde bereits von einer anderen Sitzung gespeichert.')
                                total += size - (previous[0] if previous else 0)
                                if not previous:
                                    count += 1
                                if total > 20 * 1024 * 1024:
                                    raise ValueError('Zwischenstand ist groesser als 20 MB.')
                                conn.execute('INSERT OR REPLACE INTO items VALUES (?, ?, ?, ?)', (key, item['text'], model, size))
                        conn.execute('UPDATE meta SET scope=?, bytes=?, count=? WHERE id=1', (scope, total, count))
                finally:
                    conn.close()
        except StorageConflict as exc:
            self._send_json({'error': str(exc)}, status=409)
            return
        except (OSError, sqlite3.Error, ValueError) as exc:
            self._send_json({'error': 'Zwischenstand konnte nicht gespeichert werden: ' + str(exc)}, status=500)
            return
        self._send_json({'ok': True, 'count': count})

    def _handle_knowledge_run_status(self):
        if not self._require_admin():
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            length = -1
        if length < 0 or length > 64 * 1024 * 1024:
            self._send_json({'error': 'Ungueltige Groesse des Prozessstatus.'}, status=400)
            return
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return
        run_id = payload.get('runId')
        project_id = payload.get('projectId')
        if (not isinstance(run_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', run_id)
                or not isinstance(project_id, str) or not project_id.strip() or len(project_id) > 200):
            self._send_json({'error': 'Ungueltige Lauf- oder Projektkennung.'}, status=400)
            return
        key = (self._verified_session[0], run_id)
        if payload.get('finished') is True:
            with KNOWLEDGE_RUN_LOCK:
                KNOWLEDGE_RUNS.pop(key, None)
            self._send_json({'ok': True})
            return
        steps = payload.get('steps')
        percent = payload.get('percent')
        message = payload.get('message')
        kind = payload.get('kind', 'generation')

        def valid_seconds(value):
            return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 2**53 - 1

        def valid_step(step):
            if (not isinstance(step, dict) or step.get('status') not in ('pending', 'active', 'done', 'skipped', 'error')
                    or not isinstance(step.get('title'), str) or len(step['title']) > 100
                    or ('icon' in step and (not isinstance(step['icon'], str) or not re.fullmatch(r'[a-z0-9_]{1,50}', step['icon'])))
                    or any(key in step and (not isinstance(step[key], str) or len(step[key]) > 500) for key in ('detail', 'hint'))
                    or any(key in step and not valid_seconds(step[key]) for key in ('elapsedSeconds', 'logCount'))):
                return False
            entries = step.get('log', [])
            return (isinstance(entries, list) and len(entries) <= 8
                    and all(isinstance(entry, dict) and valid_seconds(entry.get('elapsedSeconds'))
                            and isinstance(entry.get('text'), str) and len(entry['text']) <= 500 for entry in entries))

        if (kind not in ('generation', 'buildout', 'workspace') or not isinstance(steps, list)
                or len(steps) != {'generation': 7, 'buildout': 10, 'workspace': 0}[kind]
                or any(not valid_step(step) for step in steps)
                or not isinstance(percent, (int, float)) or isinstance(percent, bool) or not 0 <= percent <= 100
                or not isinstance(message, str) or len(message) > 500):
            self._send_json({'error': 'Ungueltiger Fortschritt.'}, status=400)
            return
        preview = payload.get('preview', '')
        logs = payload.get('logs', '')
        progress_label = payload.get('progressLabel', '')
        percent_basis = payload.get('percentBasis', 'steps')
        elapsed = payload.get('elapsedSeconds', 0)
        preview_truncated = payload.get('previewTruncated', False)
        logs_truncated = payload.get('logsTruncated', False)
        interactions = payload.get('interactions', [])
        def valid_interaction(item):
            return (isinstance(item, dict) and item.get('status') in ('open', 'draft', 'answered')
                    and isinstance(item.get('question'), str) and 0 < len(item['question']) <= 500
                    and isinstance(item.get('answer'), str) and len(item['answer']) <= 4000
                    and (item['status'] != 'draft' or (kind == 'workspace' and not item['answer'])))
        try:
            valid_text = (isinstance(preview, str) and len(preview.encode('utf-8')) <= 10 * 1024 * 1024
                          and isinstance(logs, str) and len(logs.encode('utf-8')) <= 256 * 1024)
        except UnicodeEncodeError:
            valid_text = False
        if (not valid_text or not isinstance(progress_label, str) or len(progress_label) > 200
                or percent_basis not in ('steps', 'sections', 'areas')
                or (percent_basis == 'areas' and kind != 'workspace')
                or not isinstance(elapsed, int) or isinstance(elapsed, bool) or not 0 <= elapsed <= 2**53 - 1
                or not isinstance(preview_truncated, bool) or not isinstance(logs_truncated, bool)
                or not isinstance(interactions, list) or len(interactions) > 16
                or any(not valid_interaction(item) for item in interactions)
                or (kind not in ('buildout', 'workspace') and interactions)):
            self._send_json({'error': 'Ungueltige Prozessdetails.'}, status=400)
            return
        display_id = hashlib.sha256((str(self._verified_session[0]) + '\0' + run_id).encode('utf-8')).hexdigest()
        run = {'runId': run_id, 'displayId': display_id, 'projectId': project_id, 'kind': kind, 'percent': percent, 'message': message,
               'employeeId': str(self._verified_session[0]), 'employeeName': self._session_employee_name(),
               'progressLabel': progress_label, 'percentBasis': percent_basis, 'elapsedSeconds': elapsed,
               'preview': preview, 'logs': logs, 'previewTruncated': preview_truncated, 'logsTruncated': logs_truncated,
               'steps': [{key: ([{'elapsedSeconds': item['elapsedSeconds'], 'text': item['text']} for item in step[key]]
                                if key == 'log' else step[key])
                          for key in ('title', 'status', 'icon', 'detail', 'hint', 'elapsedSeconds', 'logCount', 'log') if key in step}
                         for step in steps]}
        if kind in ('buildout', 'workspace'):
            run['interactions'] = [{'status': item['status'], 'question': item['question'], 'answer': item['answer']}
                                   for item in interactions]
        with KNOWLEDGE_RUN_LOCK:
            KNOWLEDGE_RUNS[key] = {'run': run, 'seen': time.monotonic()}
        self._send_json({'ok': True})

    def _handle_project_knowledge_save(self):
        if not self._require_admin():
            return
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return
        project_id, project_title, error = self._read_project_identity(payload)
        markdown = payload.get('markdown')
        if error or not isinstance(markdown, str) or not markdown.strip():
            self._send_json({'error': error or 'Projektwissen darf nicht leer sein.'}, status=400)
            return
        content = markdown.encode('utf-8')
        if len(content) > 10 * 1024 * 1024:
            self._send_json({'error': 'Projektwissen ist groesser als 10 MB.'}, status=400)
            return
        try:
            with STORAGE_LOCK:
                conn = open_db_connection()
                try:
                    projects = hosting_monitor.get_projects(conn)
                finally:
                    conn.close()
                project = next((item for item in projects if isinstance(item, dict)
                                and str(item.get('id', '')) == project_id), None)
                knowledge = project.get('aiKnowledge') if project else None
                stored_path = knowledge.get('filePath', '') if isinstance(knowledge, dict) else ''
                if stored_path and (not isinstance(stored_path, str) or
                                    not re.fullmatch(r'/?data/project-knowledge/[A-Za-z0-9._-]+\.md', stored_path)):
                    raise ValueError('Die bestehende Dateiverknuepfung ist ungueltig.')
                file_name = (os.path.basename(stored_path) if stored_path else
                             'projekt-' + hashlib.sha256(project_id.encode('utf-8')).hexdigest() + '-roh.md')
                for other in projects:
                    other_knowledge = other.get('aiKnowledge') if isinstance(other, dict) else None
                    if (isinstance(other, dict) and str(other.get('id', '')) != project_id and isinstance(other_knowledge, dict)
                            and str(other_knowledge.get('filePath', '')).lstrip('/') == 'data/project-knowledge/' + file_name):
                        raise ValueError('Die Wissensdatei ist mit einem anderen Projekt verknuepft.')
                root = os.path.realpath(KNOWLEDGE_DIR)
                path = os.path.realpath(os.path.join(root, file_name))
                if os.path.commonpath([root, path]) != root:
                    raise ValueError('Ungueltige Wissensdatei.')
                try:
                    with open(path, 'r', encoding='utf-8', newline='') as handle:
                        previous = handle.read()
                except FileNotFoundError:
                    previous = None
                if stored_path and previous is None:
                    revision = payload.get('restoreRevision')
                    if (not isinstance(revision, str)
                            or not re.fullmatch(r'\d{8}T\d{12}Z-[a-f0-9]{32}\.md', revision)):
                        self._send_json({'error': 'Die Rohdatei fehlt. Bitte einen Stand aus der Historie wiederherstellen.'}, status=409)
                        return
                    if not os.path.isfile(os.path.join(self._knowledge_history_dir(project_id), revision)):
                        self._send_json({'error': 'Die gewaehlte Version wurde nicht gefunden.'}, status=404)
                        return
                if 'expectedMarkdown' in payload and payload['expectedMarkdown'] != previous:
                    self._send_json({'error': 'Die Rohdatei wurde zwischenzeitlich geaendert. Bitte neu laden.'}, status=409)
                    return
                self._write_knowledge_revisions(project_id, '', (previous, markdown))
                _atomic_write_text(path, markdown)
        except (OSError, sqlite3.Error, ValueError, UnicodeError, json.JSONDecodeError) as exc:
            self._send_json({'error': 'Projektwissen konnte nicht gespeichert werden: ' + str(exc)}, status=500)
            return
        self._send_json({'ok': True, 'filePath': 'data/project-knowledge/' + file_name, 'bytes': len(content)})

    def _knowledge_history_dir(self, project_id, document_id=''):
        directory = os.path.join(KNOWLEDGE_DIR, 'history', hashlib.sha256(project_id.encode('utf-8')).hexdigest())
        if document_id:
            directory = os.path.join(directory, 'documents', hashlib.sha256(document_id.encode('utf-8')).hexdigest())
        return directory

    def _write_knowledge_revisions(self, project_id, document_id, versions):
        directory = self._knowledge_history_dir(project_id, document_id)
        for version in versions:
            if version is None:
                continue
            revision = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ') + '-' + uuid.uuid4().hex + '.md'
            _atomic_write_text(os.path.join(directory, revision), version)

    def _handle_knowledge_document_history_save(self):
        if not self._require_admin():
            return
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return
        project_id = payload.get('projectId')
        document_id = payload.get('documentId')
        name = payload.get('name')
        previous = payload.get('previousMarkdown')
        markdown = payload.get('markdown')
        if (not isinstance(project_id, str) or not project_id.strip()
                or not isinstance(document_id, str) or not document_id.strip()
                or not isinstance(name, str) or not name.strip() or len(name) > 255
                or (previous is not None and not isinstance(previous, str))
                or not isinstance(markdown, str) or not markdown.strip()
                or len(markdown.encode('utf-8')) > 10 * 1024 * 1024
                or (previous is not None and len(previous.encode('utf-8')) > 10 * 1024 * 1024)):
            self._send_json({'error': 'Ungueltige Dokumentversion.'}, status=400)
            return
        try:
            with STORAGE_LOCK:
                self._write_knowledge_revisions(project_id, document_id, (previous, markdown))
                _atomic_write_text(os.path.join(self._knowledge_history_dir(project_id, document_id), 'document.json'),
                                   json.dumps({'id': document_id, 'name': name}, ensure_ascii=False))
        except OSError as exc:
            self._send_json({'error': 'Dokumentversion konnte nicht gesichert werden: ' + str(exc)}, status=500)
            return
        self._send_json({'ok': True})

    def _require_knowledge_history_access(self, parsed):
        query = parse_qs(parsed.query)
        if query.get('dashboard') == ['1']:
            project_id = (query.get('projectId') or [''])[0].strip()
            with KNOWLEDGE_RUN_LOCK:
                active = any(value['run']['projectId'] == project_id
                             and time.monotonic() - value['seen'] <= KNOWLEDGE_RUN_TTL
                             for value in KNOWLEDGE_RUNS.values())
            if active:
                return True
            self._send_json({'error': 'Keine laufende Projektwissen-Erzeugung fuer dieses Projekt.'}, status=403)
            return False
        return self._require_admin()

    def _handle_knowledge_document_history_get(self, parsed):
        if not self._require_knowledge_history_access(parsed):
            return
        project_id = (parse_qs(parsed.query).get('projectId') or [''])[0].strip()
        if not project_id:
            self._send_json({'error': 'Projektkennung fehlt.'}, status=400)
            return
        directory = os.path.join(self._knowledge_history_dir(project_id), 'documents')
        documents = []
        try:
            with STORAGE_LOCK:
                try:
                    names = os.listdir(directory)
                except FileNotFoundError:
                    names = []
                for name in sorted(names):
                    if not re.fullmatch(r'[a-f0-9]{64}', name):
                        continue
                    with open(os.path.join(directory, name, 'document.json'), 'r', encoding='utf-8') as handle:
                        document = json.load(handle)
                    if (not isinstance(document, dict) or not isinstance(document.get('id'), str)
                            or not isinstance(document.get('name'), str)
                            or hashlib.sha256(document['id'].encode('utf-8')).hexdigest() != name):
                        raise ValueError('Ungueltige Dokumentmetadaten.')
                    documents.append(document)
        except (OSError, ValueError, UnicodeError) as exc:
            self._send_json({'error': 'Gesicherte Dokumente konnten nicht geladen werden: ' + str(exc)}, status=500)
            return
        self._send_json({'documents': documents})

    def _handle_project_knowledge_history(self, parsed):
        if not self._require_knowledge_history_access(parsed):
            return
        query = parse_qs(parsed.query)
        project_id = (query.get('projectId') or [''])[0].strip()
        document_id = (query.get('documentId') or [''])[0]
        revision = (query.get('revision') or [''])[0]
        if not project_id or (revision and not re.fullmatch(r'\d{8}T\d{12}Z-[a-f0-9]{32}\.md', revision)):
            self._send_json({'error': 'Ungueltige Projekt- oder Versionskennung.'}, status=400)
            return
        directory = self._knowledge_history_dir(project_id, document_id)
        try:
            with STORAGE_LOCK:
                if revision:
                    with open(os.path.join(directory, revision), 'r', encoding='utf-8', newline='') as handle:
                        markdown = handle.read()
                    self._send_json({'revision': revision, 'markdown': markdown})
                    return
                try:
                    names = os.listdir(directory)
                except FileNotFoundError:
                    names = []
                versions = [{'id': name, 'createdAt': datetime.strptime(name[:22], '%Y%m%dT%H%M%S%fZ').replace(tzinfo=timezone.utc).isoformat()}
                            for name in sorted(names, reverse=True)
                            if re.fullmatch(r'\d{8}T\d{12}Z-[a-f0-9]{32}\.md', name)]
        except FileNotFoundError:
            self._send_json({'error': 'Version nicht gefunden.'}, status=404)
            return
        except (OSError, UnicodeError, ValueError) as exc:
            self._send_json({'error': 'Historie konnte nicht geladen werden: ' + str(exc)}, status=500)
            return
        self._send_json({'versions': versions})

    def _handle_project_context_post(self):
        if not self._require_admin():
            return
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return

        projects = payload.get('projects') if isinstance(payload.get('projects'), list) else []
        if not projects:
            self._send_json({'error': 'projects must contain at least one project.'}, status=400)
            return

        generated_at = utc_now_iso_z()
        stamp = datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')
        file_name = 'ki-projektkontext-' + stamp + '.md'
        relative_path = os.path.join('data', 'project-knowledge', file_name).replace('\\', '/')
        full_path = os.path.join(ROOT, relative_path)

        lines = [
            '# KI-Projektkontext',
            '',
            '- Generiert am: ' + generated_at,
            '- Projekte: ' + str(len(projects)),
            '- Zweck: Kompakte Übergabe des Projektportfolios an eine KI',
            '',
            '> Keine Aufgaben oder Secret-Werte enthalten.',
            ''
        ]

        def value(data, key, fallback='Nicht angegeben'):
            current = data.get(key)
            if current is None or current == '':
                return fallback
            return str(current)

        def compact(text, limit=320):
            clean = ' '.join(str(text or '').split())
            if len(clean) <= limit:
                return clean
            return clean[:limit - 1].rstrip() + '…'

        def bullet_list(items, formatter):
            result = []
            for item in items if isinstance(items, list) else []:
                text = formatter(item)
                if text:
                    result.append('- ' + text)
            return result or ['- Keine Angaben']

        for index, project in enumerate(projects, start=1):
            if not isinstance(project, dict):
                continue
            project_data = project.get('project') if isinstance(project.get('project'), dict) else {}
            title = str(project_data.get('title') or project_data.get('id') or 'Unbenanntes Projekt')
            github = project.get('github') if isinstance(project.get('github'), dict) else {}
            team = project.get('team') if isinstance(project.get('team'), dict) else {}
            roles = team.get('projectRoles') if isinstance(team.get('projectRoles'), list) else []
            knowledge = project.get('knowledge') if isinstance(project.get('knowledge'), dict) else {}
            links = knowledge.get('links') if isinstance(knowledge.get('links'), list) else []
            notes = knowledge.get('notes') if isinstance(knowledge.get('notes'), list) else []
            attachments = knowledge.get('attachmentNames') if isinstance(knowledge.get('attachmentNames'), list) else []
            releases = project.get('releases') if isinstance(project.get('releases'), list) else []
            events = project.get('events') if isinstance(project.get('events'), list) else []

            team_lines = bullet_list(roles, lambda item: (
                compact(value(item, 'employeeName', value(item, 'employeeId', 'Unbekannt')), 80)
                + (' | Rolle: ' + compact(item.get('role'), 100) if item.get('role') else '')
            ) if isinstance(item, dict) else str(item))
            note_lines = bullet_list(notes, lambda item: (
                compact((str(item.get('title')) + ': ' if item.get('title') else '') + str(item.get('text') or ''), 240)
            ) if isinstance(item, dict) else str(item))
            link_lines = bullet_list(links, lambda item: (
                (str(item.get('label') or item.get('kind') or 'Link') + ': ' if isinstance(item, dict) else '')
                + str(item.get('url') if isinstance(item, dict) else item)
            ) if (item.get('url') if isinstance(item, dict) else item) else '')
            attachment_lines = bullet_list(attachments, lambda item: (
                str(item.get('name') or 'Datei') + (' (' + str(item.get('type')) + ')' if item.get('type') else '')
            ) if isinstance(item, dict) else str(item))

            lines.extend([
                '## ' + str(index) + '. ' + title,
                '',
                '**Kurzprofil**',
                compact(value(project_data, 'description'), 400),
                '',
                '**Status und Zeitraum**',
                value(project_data, 'status') + ' | ' + value(project_data, 'startDate', 'Start offen') + ' bis ' + value(project_data, 'endDate', 'Ende offen'),
                '',
                '**GitHub**',
                value(github, 'url', 'Nicht verknüpft'),
                '',
                '**Team**',
                *team_lines,
                '',
                '**Projektwissen**',
                'Notizen:',
                *note_lines,
                'Links:',
                *link_lines,
                'Anhänge:',
                *attachment_lines,
                'Umgebungsvariablen: ' + value(knowledge.get('envSummary') if isinstance(knowledge.get('envSummary'), dict) else {}, 'keyCount', '0') + ' Schlüssel',
                '',
                '**Releases und Termine**',
                'Releases: ' + (', '.join(str(item.get('title') or item.get('name')) for item in releases if isinstance(item, dict) and (item.get('title') or item.get('name'))) or 'Keine Angaben'),
                'Termine: ' + (', '.join(str(item.get('title') or item.get('date')) for item in events if isinstance(item, dict) and (item.get('title') or item.get('date'))) or 'Keine Angaben'),
                ''
            ])

        document = '\n'.join(lines)
        _atomic_write_text(full_path, document)
        self._send_json({
            'ok': True,
            'generatedAt': generated_at,
            'filePath': '/' + relative_path,
            'projectCount': len(projects),
            'markdown': document,
            'bytes': len(document.encode('utf-8'))
        })

    def _extract_meeting_project_id(self, path):
        match = re.match(r'^/api/meetings/([^/]+)$', path or '')
        if not match:
            return ''
        return str(match.group(1) or '').strip()

    def _meeting_file_path(self, project_id):
        safe_project = self._safe_file_name(project_id)
        return os.path.join(MEETINGS_DIR, safe_project + '.json')

    def _handle_meetings_get(self, project_id):
        full_path = self._meeting_file_path(project_id)
        notes = []
        updated_at = ''

        if os.path.exists(full_path):
            try:
                with open(full_path, 'r', encoding='utf-8') as handle:
                    payload = json.load(handle)
                if isinstance(payload, dict):
                    updated_at = str(payload.get('updatedAt') or '')
                    candidate_notes = payload.get('notes')
                    if isinstance(candidate_notes, list):
                        notes = [item for item in candidate_notes if isinstance(item, dict)]
            except Exception:
                notes = []
                updated_at = ''

        self._send_json({
            'ok': True,
            'projectId': project_id,
            'updatedAt': updated_at,
            'notes': notes
        })

    def _handle_meetings_post(self, project_id):
        length = int(self.headers.get('Content-Length', '0'))
        body = self.rfile.read(length).decode('utf-8') if length else '{}'
        try:
            payload = json.loads(body or '{}')
        except Exception as exc:
            self._send_json({'error': str(exc)}, status=400)
            return

        notes = payload.get('notes') if isinstance(payload, dict) else []
        if not isinstance(notes, list):
            self._send_json({'error': 'notes must be an array.'}, status=400)
            return

        sanitized = []
        now_iso = utc_now_iso_z()
        for item in notes:
            if not isinstance(item, dict):
                continue
            text = str(item.get('text') or '').strip()
            if not text:
                continue
            sanitized.append({
                'id': str(item.get('id') or uuid.uuid4().hex),
                'text': text,
                'label': str(item.get('label') or '').strip(),
                'createdAt': str(item.get('createdAt') or now_iso)
            })

        record = {
            'projectId': project_id,
            'updatedAt': now_iso,
            'notes': sanitized
        }

        _atomic_write_text(
            self._meeting_file_path(project_id),
            json.dumps(record, ensure_ascii=False, indent=2) + '\n'
        )

        self._send_json({
            'ok': True,
            'projectId': project_id,
            'updatedAt': now_iso,
            'count': len(sanitized)
        })

    def _handle_meeting_to_concept_post(self):
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return

        project_id, project_title, validation_error = self._read_project_identity(payload)
        if validation_error:
            self._send_json({'error': validation_error}, status=400)
            return

        prompt_config = payload.get('promptConfig') if isinstance(payload.get('promptConfig'), dict) else {}
        model = str(prompt_config.get('model') or payload.get('model') or OLLAMA_DEFAULT_MODEL).strip() or OLLAMA_DEFAULT_MODEL
        temperature = self._read_temperature(prompt_config)
        max_tokens = self._read_max_tokens(prompt_config)
        output_format = str(prompt_config.get('outputFormat') or 'Markdown').strip() or 'Markdown'
        language = str(prompt_config.get('language') or 'DE').strip() or 'DE'

        note_markdown = self._meeting_notes_markdown(payload)
        existing_data = payload.get('existingData') if isinstance(payload.get('existingData'), dict) else {}

        generated_prompt = str(prompt_config.get('prompt') or '').strip()
        if not generated_prompt:
            generated_prompt = self._build_meeting_concept_prompt(
                project_title=project_title,
                meeting_notes_markdown=note_markdown,
                existing_data=existing_data,
                output_format=output_format,
                language=language,
                preset=str(prompt_config.get('presetName') or prompt_config.get('presetKey') or 'Kreativ & Visionaer').strip()
            )

        try:
            concept_markdown, concept_chunks = self._call_ollama(model, generated_prompt, temperature=temperature, max_tokens=max_tokens)
        except RuntimeError as exc:
            self._send_json({'error': str(exc)}, status=502)
            return

        stage_result = self._persist_pipeline_result(
            project_id=project_id,
            project_title=project_title,
            stage='concept',
            model=model,
            prompt=generated_prompt,
            content=concept_markdown
        )

        self._send_json({
            'ok': True,
            'projectId': project_id,
            'stage': 'concept',
            'model': model,
            'temperature': temperature,
            'maxTokens': max_tokens,
            'generatedAt': stage_result.get('generatedAt'),
            'filePath': stage_result.get('filePath'),
            'markdown': concept_markdown,
            'markdownChunks': concept_chunks,
            'chunkCount': len(concept_chunks),
            'bytes': stage_result.get('bytes')
        })

    def _handle_concept_to_plan_post(self):
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return

        project_id, project_title, validation_error = self._read_project_identity(payload)
        if validation_error:
            self._send_json({'error': validation_error}, status=400)
            return

        prompt_config = payload.get('promptConfig') if isinstance(payload.get('promptConfig'), dict) else {}
        model = str(prompt_config.get('model') or payload.get('model') or OLLAMA_DEFAULT_MODEL).strip() or OLLAMA_DEFAULT_MODEL
        temperature = self._read_temperature(prompt_config)
        max_tokens = self._read_max_tokens(prompt_config)
        output_format = str(prompt_config.get('outputFormat') or 'Markdown').strip() or 'Markdown'
        language = str(prompt_config.get('language') or 'DE').strip() or 'DE'

        note_markdown = self._meeting_notes_markdown(payload)
        concept_markdown = str(payload.get('conceptMarkdown') or '').strip()
        existing_data = payload.get('existingData') if isinstance(payload.get('existingData'), dict) else {}

        generated_prompt = str(prompt_config.get('prompt') or '').strip()
        if not generated_prompt:
            generated_prompt = self._build_concept_to_plan_prompt(
                project_title=project_title,
                concept_markdown=concept_markdown,
                meeting_notes_markdown=note_markdown,
                existing_data=existing_data,
                output_format=output_format,
                language=language,
                preset=str(prompt_config.get('presetName') or prompt_config.get('presetKey') or 'Projektmanager').strip()
            )

        try:
            plan_markdown, plan_chunks = self._call_ollama(model, generated_prompt, temperature=temperature, max_tokens=max_tokens)
        except RuntimeError as exc:
            self._send_json({'error': str(exc)}, status=502)
            return

        stage_result = self._persist_pipeline_result(
            project_id=project_id,
            project_title=project_title,
            stage='plan',
            model=model,
            prompt=generated_prompt,
            content=plan_markdown
        )

        self._send_json({
            'ok': True,
            'projectId': project_id,
            'stage': 'plan',
            'model': model,
            'temperature': temperature,
            'maxTokens': max_tokens,
            'generatedAt': stage_result.get('generatedAt'),
            'filePath': stage_result.get('filePath'),
            'markdown': plan_markdown,
            'markdownChunks': plan_chunks,
            'chunkCount': len(plan_chunks),
            'bytes': stage_result.get('bytes')
        })

    def _handle_plan_to_tasks_post(self):
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return

        project_id, project_title, validation_error = self._read_project_identity(payload)
        if validation_error:
            self._send_json({'error': validation_error}, status=400)
            return

        prompt_config = payload.get('promptConfig') if isinstance(payload.get('promptConfig'), dict) else {}
        model = str(prompt_config.get('model') or payload.get('model') or OLLAMA_DEFAULT_MODEL).strip() or OLLAMA_DEFAULT_MODEL
        temperature = self._read_temperature(prompt_config)
        max_tokens = self._read_max_tokens(prompt_config)
        language = str(prompt_config.get('language') or 'DE').strip() or 'DE'

        note_markdown = self._meeting_notes_markdown(payload)
        concept_markdown = str(payload.get('conceptMarkdown') or '').strip()
        plan_markdown = str(payload.get('planMarkdown') or '').strip()
        existing_data = payload.get('existingData') if isinstance(payload.get('existingData'), dict) else {}

        generated_prompt = str(prompt_config.get('prompt') or '').strip()
        if not generated_prompt:
            generated_prompt = self._build_plan_to_tasks_prompt(
                project_title=project_title,
                concept_markdown=concept_markdown,
                plan_markdown=plan_markdown,
                meeting_notes_markdown=note_markdown,
                existing_data=existing_data,
                language=language,
                preset=str(prompt_config.get('presetName') or prompt_config.get('presetKey') or 'Praezise & Technisch').strip()
            )

        try:
            tasks_response, tasks_chunks = self._call_ollama(model, generated_prompt, temperature=temperature, max_tokens=max_tokens, response_format='json')
        except RuntimeError as exc:
            self._send_json({'error': str(exc)}, status=502)
            return

        parsed = self._extract_task_payload(tasks_response)
        stage_result = self._persist_pipeline_result(
            project_id=project_id,
            project_title=project_title,
            stage='tasks',
            model=model,
            prompt=generated_prompt,
            content=parsed.get('markdown') or tasks_response
        )

        self._send_json({
            'ok': True,
            'projectId': project_id,
            'stage': 'tasks',
            'model': model,
            'temperature': temperature,
            'maxTokens': max_tokens,
            'generatedAt': stage_result.get('generatedAt'),
            'filePath': stage_result.get('filePath'),
            'markdown': parsed.get('markdown') or tasks_response,
            'markdownChunks': tasks_chunks,
            'chunkCount': len(tasks_chunks),
            'tasks': parsed.get('tasks', []),
            'bytes': stage_result.get('bytes')
        })

    def _handle_meeting_task_draft_post(self):
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return

        project_id, project_title, validation_error = self._read_project_identity(payload)
        if validation_error:
            self._send_json({'error': validation_error}, status=400)
            return

        prompt_config = payload.get('promptConfig') if isinstance(payload.get('promptConfig'), dict) else {}
        options = payload.get('options') if isinstance(payload.get('options'), dict) else {}

        model = str(prompt_config.get('model') or payload.get('model') or OLLAMA_DEFAULT_MODEL).strip() or OLLAMA_DEFAULT_MODEL
        temperature = self._read_temperature(prompt_config)
        max_tokens = self._read_max_tokens(prompt_config)

        user_title = str(payload.get('draftTitle') or '').strip()
        user_description = str(payload.get('draftDescription') or '').strip()
        user_input = str(payload.get('draftInput') or '').strip()
        if not user_input:
            if user_title or user_description:
                user_input = 'Titel: ' + user_title
                if user_description:
                    user_input += '\n\nBeschreibung:\n' + user_description
            else:
                self._send_json({'error': 'draftInput is required.'}, status=400)
                return

        note_markdown = self._meeting_notes_markdown(payload)
        existing_data = payload.get('existingData') if isinstance(payload.get('existingData'), dict) else {}
        generated_prompt = str(prompt_config.get('prompt') or '').strip()
        if not generated_prompt:
            generated_prompt = self._build_meeting_task_draft_prompt(
                project_title=project_title,
                meeting_notes_markdown=note_markdown,
                user_title=user_title,
                user_description=user_description,
                user_input=user_input,
                options=options,
                existing_data=existing_data
            )

        try:
            raw_response, response_chunks = self._call_ollama(model, generated_prompt, temperature=temperature, max_tokens=max_tokens, response_format='json')
        except RuntimeError as exc:
            self._send_json({'error': str(exc)}, status=502)
            return

        parsed = self._extract_meeting_task_draft_payload(raw_response, options)
        stage_result = self._persist_pipeline_result(
            project_id=project_id,
            project_title=project_title,
            stage='task-draft',
            model=model,
            prompt=generated_prompt,
            content=parsed.get('summaryMarkdown') or raw_response
        )

        self._send_json({
            'ok': True,
            'projectId': project_id,
            'stage': 'task-draft',
            'model': model,
            'temperature': temperature,
            'maxTokens': max_tokens,
            'generatedAt': stage_result.get('generatedAt'),
            'filePath': stage_result.get('filePath'),
            'markdown': parsed.get('summaryMarkdown') or raw_response,
            'markdownChunks': response_chunks,
            'chunkCount': len(response_chunks),
            'draft': parsed,
            'bytes': stage_result.get('bytes')
        })

    def _handle_project_milestones_draft_post(self):
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return

        project_id = str(payload.get('projectId') or '').strip()
        project_title = str(payload.get('projectTitle') or '').strip()
        if not project_id or not project_title:
            self._send_json({'error': 'projectId and projectTitle are required.'}, status=400)
            return

        project_description = str(payload.get('projectDescription') or '').strip()
        project_status = str(payload.get('projectStatus') or '').strip()
        meeting = payload.get('meeting') if isinstance(payload.get('meeting'), dict) else {}
        queued = payload.get('queued') if isinstance(payload.get('queued'), dict) else {}

        model = str(payload.get('model') or OLLAMA_DEFAULT_MODEL).strip() or OLLAMA_DEFAULT_MODEL
        prompt = self._build_project_milestones_prompt(
            project_title=project_title,
            project_description=project_description,
            project_status=project_status,
            meeting=meeting,
            queued=queued
        )

        try:
            raw_response, response_chunks = self._call_ollama(model, prompt, temperature=0.2, max_tokens=1800, response_format='json')
        except RuntimeError as exc:
            self._send_json({'error': str(exc)}, status=502)
            return

        parsed = self._extract_project_milestones_payload(raw_response)
        stage_result = self._persist_pipeline_result(
            project_id=project_id,
            project_title=project_title,
            stage='milestones-draft',
            model=model,
            prompt=prompt,
            content=parsed.get('summaryMarkdown') or raw_response
        )

        self._send_json({
            'ok': True,
            'projectId': project_id,
            'stage': 'milestones-draft',
            'model': model,
            'generatedAt': stage_result.get('generatedAt'),
            'filePath': stage_result.get('filePath'),
            'markdown': parsed.get('summaryMarkdown') or raw_response,
            'markdownChunks': response_chunks,
            'chunkCount': len(response_chunks),
            'draft': parsed,
            'bytes': stage_result.get('bytes')
        })

    def _read_json_payload(self):
        length = int(self.headers.get('Content-Length', '0'))
        body = self.rfile.read(length).decode('utf-8') if length else '{}'
        try:
            payload = json.loads(body or '{}')
        except Exception as exc:
            return None, str(exc)
        if not isinstance(payload, dict):
            return None, 'Payload must be a JSON object.'
        return payload, ''

    def _read_project_identity(self, payload):
        project_id = str(payload.get('projectId') or '').strip()
        project_title = str(payload.get('projectTitle') or '').strip()
        if not project_id or not project_title:
            return '', '', 'projectId and projectTitle are required.'
        return project_id, project_title, ''

    def _read_temperature(self, prompt_config):
        default = 0.3
        raw = prompt_config.get('temperature')
        try:
            parsed = float(raw)
        except Exception:
            return default
        return max(0.0, min(1.0, parsed))

    def _read_max_tokens(self, prompt_config):
        default = 1500
        raw = prompt_config.get('maxTokens')
        try:
            parsed = int(raw)
        except Exception:
            return default
        return max(200, min(6000, parsed))

    def _read_context_tokens(self, prompt_config):
        raw = prompt_config.get('contextTokens')
        try:
            parsed = int(raw)
        except Exception:
            return 8192
        return max(8192, min(32768, parsed))

    def _meeting_notes_markdown(self, payload):
        markdown = str(payload.get('meetingNotesMarkdown') or '').strip()
        if markdown:
            return markdown

        notes = payload.get('meetingNotes') if isinstance(payload.get('meetingNotes'), list) else []
        lines = []
        for item in notes:
            if not isinstance(item, dict):
                continue
            text = str(item.get('text') or '').strip()
            if not text:
                continue
            label = str(item.get('label') or '').strip()
            created = str(item.get('createdAt') or '').strip()
            prefix = '- '
            if label:
                prefix += '[' + label + '] '
            if created:
                prefix += '(' + created + ') '
            lines.append(prefix + text)

        return '\n'.join(lines) if lines else '- (keine Notizen)'

    def _build_meeting_concept_prompt(self, project_title, meeting_notes_markdown, existing_data, output_format, language, preset):
        return (
            'Du bist ein Senior IT-Projektstratege mit Fokus Softwareentwicklung. '
            'Erstelle aus Meeting-Notizen ein kompaktes Projektkonzept, das direkt als Grundlage fuer die nachfolgenden Stufen (Projektplan und Entwicklungs-Tasks) dient.\\n\\n'
            'Projekt: ' + project_title + '\\n'
            'Preset: ' + preset + '\\n'
            'Sprache: ' + language + '\\n'
            'Ausgabeformat: ' + output_format + '\\n\\n'
            'Meeting-Notizen:\\n' + meeting_notes_markdown + '\\n\\n'
            'Bestehende Projektdaten (JSON):\\n' + json.dumps(existing_data, ensure_ascii=False, indent=2) + '\\n\\n'
            'Liefere nur die finale Antwort. Keine Analyse, keine Vorrede, kein Meta-Text. '
            'Liefere: Zielbild, Scope, Stakeholder, Risiken, Annahmen, naechste Schritte. '
            'Plane aus Sicht eines IT-Mitarbeiters (reale Entwicklungsarbeit, keine abstrakten Management-Floskeln). '
            'Benenne im Scope und in den naechsten Schritten bereits implementierungsnahe Arbeitspakete inkl. grober Aufwand-/Zeitrahmen-Hinweise (z. B. kurzfristig, diese Woche, innerhalb 2-6 Wochen).'
        )

    def _build_concept_to_plan_prompt(self, project_title, concept_markdown, meeting_notes_markdown, existing_data, output_format, language, preset):
        return (
            'Du bist IT-Projektmanager mit Fokus Umsetzung im Entwicklungsteam. '
            'Erzeuge aus dem Konzept aus Stufe 1 und den Meeting-Notizen einen detaillierten Projektplan als Startplan fuer die technische Umsetzung. '
            'Das Konzept aus Stufe 1 ist die Primärquelle.\n\n'
            'Projekt: ' + project_title + '\\n'
            'Preset: ' + preset + '\\n'
            'Sprache: ' + language + '\\n'
            'Ausgabeformat: ' + output_format + '\\n\\n'
            'Stufe 1 - Konzept:\n' + (concept_markdown or '- (nicht vorhanden)') + '\n\n'
            'Meeting-Notizen:\\n' + meeting_notes_markdown + '\\n\\n'
            'Bestehende Projektdaten (JSON):\\n' + json.dumps(existing_data, ensure_ascii=False, indent=2) + '\\n\\n'
            'Liefere nur die finale Antwort. Keine Analyse, keine Vorrede, kein Meta-Text. '
            'Liefere einen Phasenplan mit Meilensteinen, Abhaengigkeiten, Ressourcen, Risiken und einem 6-Wochen-Aktionsplan. '
            'Fuehre je Phase kurz auf: erwarteter Entwicklungsaufwand (Personenstunden) und geplanter Zeitraum. '
            'Ergaenze einen klaren Startplan fuer die ersten 10 Arbeitstage mit priorisierten technischen Schritten und erwarteten Ergebnissen.'
        )

    def _build_plan_to_tasks_prompt(self, project_title, concept_markdown, plan_markdown, meeting_notes_markdown, existing_data, language, preset):
        return (
            'Du bist ein erfahrener Tech-Lead und Product Owner in einem IT-Team. '
            'Erzeuge importierbare, konkrete Entwicklungsaufgaben fuer ein Kanban-Board aus dem Projektplan aus Stufe 2. '
            'Der Plan aus Stufe 2 ist die Primärquelle; das Konzept aus Stufe 1 dient als Kontext.\n\n'
            'Projekt: ' + project_title + '\\n'
            'Preset: ' + preset + '\\n'
            'Sprache: ' + language + '\\n\\n'
            'Stufe 1 - Konzept:\n' + (concept_markdown or '- (nicht vorhanden)') + '\n\n'
            'Stufe 2 - Projektplan:\n' + (plan_markdown or '- (nicht vorhanden)') + '\n\n'
            'Meeting-Notizen:\\n' + meeting_notes_markdown + '\\n\\n'
            'Bestehende Projektdaten (JSON):\\n' + json.dumps(existing_data, ensure_ascii=False, indent=2) + '\\n\\n'
            'Antworte als JSON-Objekt ohne Zusatztext in genau diesem Format:\\n'
            '{\\n'
            '  "summaryMarkdown": "...",\n'
            '  "tasks": [\\n'
            '    {"title":"...","description":"...","status":"todo","priority":"medium","effortHours":4,"labels":["Technisch"],"subtasks":["..."],"sequenceIndex":1,"dependsOnPrevious":false,"schedule":{"mode":"none","deadline":"","fixedAt":"","rangeStart":"","rangeEnd":""}}\n'
            '  ]\\n'
            '}\\n'
            'Wichtig: Gib ausschliesslich das JSON-Objekt zurueck. Kein Markdown, kein Codeblock, keine Analyse, keine Vorrede, kein Erklaerungstext. '
            'Regeln: 6-20 Tasks, realistische Aufwandsschaetzung, Status aus {backlog,todo,in-progress,review,done}, Prioritaet aus {low,medium,high,blocker}, summaryMarkdown maximal 5 knappe Stichpunkte. '
            'Ordne die Aufgaben sauber und setze sequenceIndex fortlaufend ab 1. '
            'Wenn eine Aufgabe logisch auf die vorherige aufbaut, setze dependsOnPrevious=true (Aufgabenkette). '
            'Nutze in jeder Antwort beide Strukturmoeglichkeiten: Teilaufgaben UND mindestens eine Aufgabenkette mit klarer Reihenfolge. '
            'Jede Aufgabe muss eine sinnvolle effortHours-Sollzeit > 0 enthalten. '
            'Gib pro Aufgabe immer 2-8 passende subtasks an (kurz, konkret, umsetzbar). '
            'Halte die Anzahl einzelner Hauptaufgaben uebersichtlich, indem Arbeitsschritte bevorzugt als subtasks innerhalb der Aufgabe strukturiert werden. '
            'Auch Aufgaben in einer Aufgabenkette muessen eigene subtasks enthalten. '
            'Nutze schedule fuer zeitliche Einordnung: wenn moeglich deadline/fixed/range/asap statt none. '
            'Formuliere jede Aufgabe als reale Entwicklerarbeit (Analyse, Implementierung, Tests, Review, Deployment-Vorbereitung) und nicht als abstrakte Epic-Ueberschrift. '
            'Beschreibe in summaryMarkdown den geplanten Gesamtaufwand und den vorgesehenen Lieferzeitraum in knapper Form.'
        )

    def _build_default_subtasks(self, title, description):
        title_text = str(title or '').strip()
        description_text = str(description or '').strip()

        candidates = []
        if description_text:
            for piece in re.split(r'[\n\r;]+', description_text):
                line = str(piece or '').strip(' -\t')
                if len(line) < 6:
                    continue
                if line not in candidates:
                    candidates.append(line)
                if len(candidates) >= 8:
                    break

        if len(candidates) < 2:
            base = title_text or 'Aufgabe'
            fallback = [
                'Anforderungen und Akzeptanzkriterien fuer "' + base + '" klaeren',
                'Implementierung fuer "' + base + '" umsetzen',
                'Tests, Review und Dokumentation fuer "' + base + '" abschliessen'
            ]
            for item in fallback:
                if item not in candidates:
                    candidates.append(item)

        return candidates[:8]

    def _build_meeting_task_draft_prompt(self, project_title, meeting_notes_markdown, user_input, options, existing_data, user_title='', user_description=''):
        schedule_mode = str(options.get('scheduleMode') or 'none').strip() or 'none'
        event_type = str(options.get('eventType') or 'meeting').strip() or 'meeting'
        create_subtasks = bool(options.get('createSubtasks'))
        split_multi = bool(options.get('splitIntoMultiple'))
        planning_style = str(options.get('planningStyle') or '').strip().lower()
        estimate_from_subtasks = bool(options.get('estimateEffortFromSubtasks'))
        fill_optional_fields = bool(options.get('fillOptionalFields'))
        title_block = user_title if user_title else '- (nicht separat angegeben)'
        description_block = user_description if user_description else '- (nicht separat angegeben)'
        return (
            'Du bist ein zweisprachiger IT-Projektassistent (Deutsch/Englisch) fuer die operative Aufgabenplanung. '
            'Nutze Meeting-Notizen sowie Titel und Beschreibung aus der Eingabe, um Aufgaben, Unteraufgaben und eigenstaendige Termine zu erkennen und getrennt aufzubereiten.\\n\\n'
            'Projekt: ' + project_title + '\\n'
            'Vorgaben aus der UI:\\n'
            '- Terminart (Task-Schedule): ' + schedule_mode + '\\n'
            '- Termin-Typ (Kalender): ' + event_type + '\\n'
            '- Unteraufgaben erzeugen: ' + ('ja' if create_subtasks else 'nein') + '\\n\\n'
            '- Mehrere Aufgaben aufteilen: ' + ('ja' if split_multi else 'nein') + '\\n\\n'
            '- Planungsstil: ' + (planning_style or 'standard') + '\\n'
            '- Aufwand aus Teilaufgaben abschaetzen: ' + ('ja' if estimate_from_subtasks else 'nein') + '\\n'
            '- Optionale Felder nutzen (labels/schedule/note): ' + ('ja' if fill_optional_fields else 'nein') + '\\n\\n'
            'Meeting-Notizen:\\n' + meeting_notes_markdown + '\\n\\n'
            'Titel (separat):\\n' + title_block + '\\n\\n'
            'Beschreibung (separat):\\n' + description_block + '\\n\\n'
            'Benutzereingabe:\\n' + user_input + '\\n\\n'
            'Bestehende Projektdaten (JSON):\\n' + json.dumps(existing_data, ensure_ascii=False, indent=2) + '\\n\\n'
            'Wichtig:\\n'
            '- Formuliere praezise, klar und fuer IT-Mitarbeiter verstaendlich.\\n'
            '- Ordne summaryMarkdown uebersichtlich nach Entscheidungen, offenen Fragen, vorgeschlagenen Aenderungen und Ergaenzungen sowie Aufgaben und Terminen. Vergleiche mit bestehenden Projektdaten und benenne betroffene bestehende Eintraege, soweit eindeutig erkennbar. Kennzeichne Unsicherheiten und fehlende Angaben.\\n'
            '- Schlage Aenderungen nur zur Pruefung vor; behaupte nicht, bestehende Projektdaten bereits geaendert zu haben. Wenn keine Aufgabe oder kein Termin erkennbar ist, lasse die entsprechenden Felder leer.\\n'
            '- Liefere Titel und Beschreibung immer in Deutsch UND Englisch.\\n'
            '- Nutze realistische Werte fuer Prioritaet, Dringlichkeit, Aufwand und Labels.\\n'
            '- Wenn eine Aufgabe erkennbar ist, beschreibe in title/description konkrete Arbeit statt abstrakter Sammelbegriffe.\\n'
            '- Leite ueber die Teilaufgaben durch den Loesungsprozess (Analyse -> Design -> Implementierung -> Tests -> Review -> Dokumentation/Release), Reihenfolge klar erkennbar.\\n'
            '- Wenn Unteraufgaben deaktiviert sind, gib leere Listen fuer subtasksDe/subtasksEn zurueck.\\n'
            '- Wenn eine Aufgabe erkannt wurde und Unteraufgaben aktiv sind, liefere passende, konkrete subtasksDe und subtasksEn.\\n'
            '- Jede Teilaufgabe soll eine grobe Dauer enthalten (z. B. 0.5h, 1h, 2h). Nutze diese Dauern fuer die Aufwandsschaetzung.\\n'
            '- effortHours soll bei einer Aufgabe die plausible Summe der Teilaufgaben sein; andernfalls 0.\\n'
            '- Wenn "Mehrere Aufgaben aufteilen" = ja und die Eingabe mehrere eigenstaendige Arbeitspakete enthaelt, fuelle taskSuggestions mit 2-8 Aufgaben.\\n'
            '- Nummeriere Hauptaufgabe und Vorschlaege mit sequenceIndex. Setze dependsOnPrevious=true fuer jede Folgeaufgabe, die inhaltlich auf der vorherigen aufbaut.\n'
            '- Wenn keine sinnvolle Aufteilung moeglich ist, liefere taskSuggestions als leeres Array.\\n'
            '- Unterscheide Aufgaben-Deadlines von eigenstaendigen Kalenderterminen. Aufgaben-Deadlines gehoeren in task.schedule; Meetings, Abnahmen und andere feste Termine in events.\\n'
            '- Erfasse jeden erkannten eigenstaendigen Termin als separates Element in events. Wenn kein Termin erkannt wird, liefere events als leeres Array.\\n'
            '- Ordne Zeitraum und Aufwand nur ein, soweit sie aus dem Kontext ableitbar sind.\\n'
            '- Optionale Felder labels, schedule und note duerfen und sollen befuellt werden, wenn aus Kontext sinnvoll ableitbar.\\n'
            '- Gib Datumswerte im Format YYYY-MM-DD aus, Zeiten als HH:MM oder leer.\\n'
            '- Erfinde keine harten Fakten, wenn sie nicht aus den Eingaben ableitbar sind.\\n\\n'
            'Antworte nur mit einem gueltigen JSON-Objekt in exakt diesem Format (ohne Markdown, ohne Codeblock):\\n'
            '{\\n'
            '  "summaryMarkdown": "...",\\n'
            '  "task": {\\n'
            '    "titleDe": "...",\\n'
            '    "titleEn": "...",\\n'
            '    "descriptionDe": "...",\\n'
            '    "descriptionEn": "...",\\n'
            '    "priority": "medium",\\n'
            '    "urgency": "normal",\\n'
            '    "effortHours": 3.5,\\n'
            '    "labels": ["..."],\\n'
            '    "schedule": {"mode": "none", "deadline": "", "fixedAt": "", "rangeStart": "", "rangeEnd": ""},\\n'
            '    "sequenceIndex": 1,\n'
            '    "dependsOnPrevious": false,\n'
            '    "subtasksDe": ["..."],\\n'
            '    "subtasksEn": ["..."],\\n'
            '    "note": "..."\\n'
            '  },\\n'
            '  "taskSuggestions": [\\n'
            '    {"titleDe":"...","titleEn":"...","descriptionDe":"...","descriptionEn":"...","priority":"medium","urgency":"normal","effortHours":2,"labels":["..."],"sequenceIndex":1,"dependsOnPrevious":false,"note":"..."}\n'
            '  ],\\n'
            '  "events": [\\n'
            '    {"create":true,"title":"...","description":"...","type":"meeting","date":"YYYY-MM-DD","startTime":"HH:MM","endTime":"HH:MM"}\\n'
            '  ]\n'
            '}\n'
            'Wichtig: Nur JSON zurueckgeben. Kein Vorwort, keine Analyse, keine Schritt-fuer-Schritt-Erklaerung.'
        )

    def _build_project_milestones_prompt(self, project_title, project_description, project_status, meeting, queued):
        concept = str(meeting.get('conceptMarkdown') or '').strip()
        plan = str(meeting.get('planMarkdown') or '').strip()
        tasks_summary = str(meeting.get('tasksSummary') or '').strip()
        notes = meeting.get('notes') if isinstance(meeting.get('notes'), list) else []
        queued_tasks = queued.get('tasks') if isinstance(queued.get('tasks'), list) else []
        queued_events = queued.get('events') if isinstance(queued.get('events'), list) else []

        compact_notes = []
        for item in notes[:80]:
            if not isinstance(item, dict):
                continue
            text = str(item.get('text') or '').strip()
            if text:
                compact_notes.append(text)

        context = {
            'projectStatus': project_status,
            'projectDescription': project_description,
            'meetingNotes': compact_notes,
            'conceptMarkdown': concept,
            'planMarkdown': plan,
            'tasksSummary': tasks_summary,
            'queuedTaskCount': len(queued_tasks),
            'queuedEventCount': len(queued_events),
            'queuedTasks': queued_tasks[:40],
            'queuedEvents': queued_events[:40]
        }

        return (
            'Du bist ein Senior Delivery Manager. '\
            'Erzeuge fuer den Projektstart klare Meilensteine zur Ueberwachung von Ablauf und Fortschritt.\n\n'
            'Projekt: ' + project_title + '\n'
            'Status: ' + (project_status or 'unbekannt') + '\n\n'
            'Kontextdaten (JSON):\n' + json.dumps(context, ensure_ascii=False, indent=2) + '\n\n'
            'Anforderungen:\n'
            '- Liefere 3 bis 10 Meilensteine in realistischer Reihenfolge.\n'
            '- Jeder Meilenstein braucht Titel, Datum (YYYY-MM-DD) und kurze Beschreibung.\n'
            '- StartTime/EndTime optional als HH:MM, sonst leer.\n'
            '- Nutze nur Informationen aus den Eingaben; keine erfundenen Fakten.\n\n'
            'Antworte ausschliesslich als JSON-Objekt in exakt diesem Format:\n'
            '{\n'
            '  "summaryMarkdown": "...",\n'
            '  "milestones": [\n'
            '    {"title":"...","description":"...","date":"YYYY-MM-DD","startTime":"","endTime":"","type":"release"}\n'
            '  ]\n'
            '}\n'
            'Nur JSON, kein Markdown-Codeblock, keine Vorrede.'
        )

    def _extract_meeting_task_draft_payload(self, raw_text, options):
        text = str(raw_text or '').strip()
        fallback_schedule_mode = self._normalize_schedule_mode(str(options.get('scheduleMode') or 'none'))
        fallback_event_type = self._normalize_event_type(str(options.get('eventType') or 'meeting'))
        fallback = {
            'summaryMarkdown': text,
            'task': {
                'titleDe': '',
                'titleEn': '',
                'descriptionDe': '',
                'descriptionEn': '',
                'priority': 'medium',
                'urgency': 'normal',
                'effortHours': 0,
                'labels': [],
                'sequenceIndex': 1,
                'dependsOnPrevious': False,
                'schedule': {
                    'mode': fallback_schedule_mode,
                    'deadline': '',
                    'fixedAt': '',
                    'rangeStart': '',
                    'rangeEnd': ''
                },
                'subtasksDe': [],
                'subtasksEn': [],
                'note': ''
            },
            'taskSuggestions': [],
            'events': [],
            'event': {
                'create': False,
                'title': '',
                'description': '',
                'type': fallback_event_type,
                'date': '',
                'startTime': '',
                'endTime': ''
            }
        }

        if not text:
            return fallback

        payload = self._extract_json_object(text)

        if not isinstance(payload, dict):
            return fallback

        task = payload.get('task') if isinstance(payload.get('task'), dict) else {}
        task_suggestions = payload.get('taskSuggestions') if isinstance(payload.get('taskSuggestions'), list) else []
        event = payload.get('event') if isinstance(payload.get('event'), dict) else {}
        events = payload.get('events') if isinstance(payload.get('events'), list) else []
        if not events and event:
            events = [event]
        schedule = task.get('schedule') if isinstance(task.get('schedule'), dict) else {}

        normalized_events = []
        for item in events[:12]:
            if not isinstance(item, dict):
                continue
            normalized_event = {
                'create': bool(item.get('create', True)),
                'title': str(item.get('title') or '').strip(),
                'description': str(item.get('description') or '').strip(),
                'type': self._normalize_event_type(str(item.get('type') or fallback_event_type)),
                'date': self._normalize_date_value(item.get('date')),
                'startTime': self._normalize_time_value(item.get('startTime')),
                'endTime': self._normalize_time_value(item.get('endTime'))
            }
            if normalized_event['title'] or normalized_event['date']:
                normalized_events.append(normalized_event)

        primary_event = normalized_events[0] if normalized_events else fallback['event']

        schedule_mode = self._normalize_schedule_mode(str(schedule.get('mode') or fallback_schedule_mode))
        normalized = {
            'summaryMarkdown': str(payload.get('summaryMarkdown') or '').strip() or text,
            'task': {
                'titleDe': str(task.get('titleDe') or '').strip(),
                'titleEn': str(task.get('titleEn') or '').strip(),
                'descriptionDe': str(task.get('descriptionDe') or '').strip(),
                'descriptionEn': str(task.get('descriptionEn') or '').strip(),
                'priority': self._normalize_priority(str(task.get('priority') or 'medium')),
                'urgency': self._normalize_urgency(str(task.get('urgency') or 'normal')),
                'effortHours': self._normalize_effort(task.get('effortHours')),
                'labels': self._normalize_string_list(task.get('labels')),
                'sequenceIndex': self._normalize_sequence_index(task.get('sequenceIndex')),
                'dependsOnPrevious': bool(task.get('dependsOnPrevious')),
                'schedule': {
                    'mode': schedule_mode,
                    'deadline': self._normalize_date_value(schedule.get('deadline')),
                    'fixedAt': self._normalize_date_value(schedule.get('fixedAt')),
                    'rangeStart': self._normalize_date_value(schedule.get('rangeStart')),
                    'rangeEnd': self._normalize_date_value(schedule.get('rangeEnd'))
                },
                'subtasksDe': self._normalize_string_list(task.get('subtasksDe')),
                'subtasksEn': self._normalize_string_list(task.get('subtasksEn')),
                'note': str(task.get('note') or '').strip()
            },
            'taskSuggestions': self._normalize_task_suggestions(task_suggestions),
            'events': normalized_events,
            'event': primary_event
        }

        if not bool(options.get('createSubtasks')):
            normalized['task']['subtasksDe'] = []
            normalized['task']['subtasksEn'] = []

        return normalized

    def _normalize_priority(self, value):
        allowed = {'low', 'medium', 'high', 'blocker'}
        cleaned = str(value or '').strip().lower()
        return cleaned if cleaned in allowed else 'medium'

    def _normalize_urgency(self, value):
        allowed = {'low', 'normal', 'high', 'critical'}
        cleaned = str(value or '').strip().lower()
        return cleaned if cleaned in allowed else 'normal'

    def _normalize_schedule_mode(self, value):
        allowed = {'none', 'deadline', 'fixed', 'range', 'asap'}
        cleaned = str(value or '').strip().lower()
        return cleaned if cleaned in allowed else 'none'

    def _normalize_event_type(self, value):
        allowed = {'meeting', 'deadline', 'release', 'holiday', 'task'}
        cleaned = str(value or '').strip().lower()
        return cleaned if cleaned in allowed else 'meeting'

    def _normalize_effort(self, value):
        try:
            parsed = float(value)
        except Exception:
            return 0
        if parsed < 0:
            return 0
        return round(parsed, 2)

    def _normalize_sequence_index(self, value):
        try:
            parsed = int(float(value))
        except Exception:
            return 0
        if parsed < 0:
            return 0
        return parsed

    def _normalize_string_list(self, value):
        if not isinstance(value, list):
            return []
        out = []
        for item in value:
            text = str(item or '').strip()
            if not text:
                continue
            if text not in out:
                out.append(text)
        return out

    def _normalize_date_value(self, value):
        text = str(value or '').strip()
        if re.match(r'^\d{4}-\d{2}-\d{2}$', text):
            return text
        return ''

    def _normalize_task_suggestions(self, suggestions):
        if not isinstance(suggestions, list):
            return []
        out = []
        for item in suggestions:
            if not isinstance(item, dict):
                continue
            title_de = str(item.get('titleDe') or '').strip()
            title_en = str(item.get('titleEn') or '').strip()
            if not title_de and not title_en:
                continue
            suggestion = {
                'titleDe': title_de,
                'titleEn': title_en,
                'descriptionDe': str(item.get('descriptionDe') or '').strip(),
                'descriptionEn': str(item.get('descriptionEn') or '').strip(),
                'priority': self._normalize_priority(str(item.get('priority') or 'medium')),
                'urgency': self._normalize_urgency(str(item.get('urgency') or 'normal')),
                'effortHours': self._normalize_effort(item.get('effortHours')),
                'labels': self._normalize_string_list(item.get('labels')),
                'sequenceIndex': self._normalize_sequence_index(item.get('sequenceIndex')),
                'dependsOnPrevious': bool(item.get('dependsOnPrevious')),
                'note': str(item.get('note') or '').strip()
            }
            # Referenz-SHA erhalten, damit z. B. Commit-Uebersetzungen zugeordnet werden koennen.
            sha = str(item.get('sha') or '').strip()
            if sha:
                suggestion['sha'] = sha
            out.append(suggestion)
        return out[:8]

    def _normalize_time_value(self, value):
        text = str(value or '').strip()
        if re.match(r'^\d{2}:\d{2}$', text):
            return text
        return ''

    def _extract_project_milestones_payload(self, raw_text):
        text = str(raw_text or '').strip()
        fallback = {'summaryMarkdown': text, 'milestones': []}
        if not text:
            return fallback

        payload = self._extract_json_object(text)
        if not isinstance(payload, dict):
            return fallback

        milestones = payload.get('milestones') if isinstance(payload.get('milestones'), list) else []
        normalized = []
        for item in milestones:
            if not isinstance(item, dict):
                continue
            title = str(item.get('title') or item.get('name') or '').strip()
            if not title:
                continue
            date = self._normalize_date_value(item.get('date'))
            if not date:
                continue
            normalized.append({
                'title': title,
                'description': str(item.get('description') or '').strip(),
                'date': date,
                'startTime': self._normalize_time_value(item.get('startTime')),
                'endTime': self._normalize_time_value(item.get('endTime')),
                'type': 'release'
            })

        return {
            'summaryMarkdown': str(payload.get('summaryMarkdown') or '').strip() or text,
            'milestones': normalized[:12]
        }

    def _persist_pipeline_result(self, project_id, project_title, stage, model, prompt, content):
        generated_at = utc_now_iso_z()
        stamp = datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')
        file_name = self._safe_file_name(project_id + '-' + project_title + '-' + stage + '-' + stamp) + '.md'
        relative_path = os.path.join('data', 'project-knowledge', file_name).replace('\\', '/')
        full_path = os.path.join(ROOT, relative_path)

        header = [
            '# KI Aufarbeitung',
            '',
            '- Projekt-ID: ' + project_id,
            '- Projekt: ' + project_title,
            '- Stufe: ' + stage,
            '- Modell: ' + model,
            '- Generiert am: ' + generated_at,
            ''
        ]
        document = '\n'.join(header) + '\n## Prompt\n\n```\n' + prompt.strip() + '\n```\n\n## Ergebnis\n\n' + content.strip() + '\n'

        _atomic_write_text(full_path, document)

        return {
            'generatedAt': generated_at,
            'filePath': '/' + relative_path,
            'bytes': len(document.encode('utf-8'))
        }

    def _extract_task_payload(self, raw_text):
        text = str(raw_text or '').strip()
        fallback = {'markdown': text, 'tasks': []}
        if not text:
            return fallback

        direct = self._try_parse_task_json(text)
        if direct:
            return direct

        fenced_match = re.search(r'```(?:json)?\s*(\{[\s\S]*?\})\s*```', text, re.IGNORECASE)
        if fenced_match:
            parsed = self._try_parse_task_json(fenced_match.group(1))
            if parsed:
                return parsed

        return fallback

    def _try_parse_task_json(self, candidate):
        payload = self._extract_json_object(candidate)
        if payload is None:
            return None
        if not isinstance(payload, dict):
            return None

        tasks = payload.get('tasks') if isinstance(payload.get('tasks'), list) else []
        normalized_tasks = []
        for item in tasks:
            if not isinstance(item, dict):
                continue
            title = str(item.get('title') or '').strip()
            if not title:
                continue
            schedule = item.get('schedule') if isinstance(item.get('schedule'), dict) else {}
            normalized_subtasks = []
            for sub in item.get('subtasks') if isinstance(item.get('subtasks'), list) else []:
                if isinstance(sub, str):
                    text = sub.strip()
                elif isinstance(sub, dict):
                    text = str(sub.get('title') or sub.get('text') or '').strip()
                else:
                    text = ''
                if text:
                    normalized_subtasks.append(text)

            dependency_task_id = str(item.get('dependencyTaskId') or item.get('externalDependencyTaskId') or '').strip()
            if not normalized_subtasks:
                normalized_subtasks = self._build_default_subtasks(title, str(item.get('description') or ''))
            normalized_tasks.append({
                'title': title,
                'description': str(item.get('description') or '').strip(),
                'status': str(item.get('status') or 'todo').strip(),
                'priority': str(item.get('priority') or 'medium').strip(),
                'urgency': self._normalize_urgency(item.get('urgency')),
                'effortHours': self._normalize_effort(item.get('effortHours')),
                'labels': item.get('labels') if isinstance(item.get('labels'), list) else [],
                'subtasks': normalized_subtasks,
                'sequenceIndex': self._normalize_sequence_index(item.get('sequenceIndex')),
                'dependsOnPrevious': bool(item.get('dependsOnPrevious')),
                'dependencyTaskId': dependency_task_id,
                'schedule': {
                    'mode': self._normalize_schedule_mode(schedule.get('mode')),
                    'deadline': self._normalize_date_value(schedule.get('deadline')),
                    'fixedAt': self._normalize_date_value(schedule.get('fixedAt')),
                    'rangeStart': self._normalize_date_value(schedule.get('rangeStart')),
                    'rangeEnd': self._normalize_date_value(schedule.get('rangeEnd'))
                },
                'note': str(item.get('note') or '').strip(),
                'assigneeId': str(item.get('assigneeId') or '').strip()
            })

        for idx, task in enumerate(normalized_tasks):
            if not task.get('sequenceIndex'):
                task['sequenceIndex'] = idx + 1
            if not task.get('subtasks'):
                task['subtasks'] = self._build_default_subtasks(task.get('title', ''), task.get('description', ''))

        if len(normalized_tasks) > 1:
            has_chain = any(bool(task.get('dependsOnPrevious')) for task in normalized_tasks)
            if not has_chain:
                for idx, task in enumerate(normalized_tasks):
                    task['dependsOnPrevious'] = idx > 0

        return {
            'markdown': str(payload.get('summaryMarkdown') or '').strip() or json.dumps(payload, ensure_ascii=False, indent=2),
            'tasks': normalized_tasks
        }

    def _extract_json_object(self, text):
        source = str(text or '').strip()
        if not source:
            return None

        try:
            return json.loads(source)
        except Exception:
            pass

        fenced_match = re.search(r'```(?:json)?\s*(\{[\s\S]*?\})\s*```', source, re.IGNORECASE)
        if fenced_match:
            try:
                return json.loads(fenced_match.group(1))
            except Exception:
                pass

        start = source.find('{')
        if start == -1:
            return None

        depth = 0
        in_string = False
        escape = False
        for index in range(start, len(source)):
            char = source[index]
            if in_string:
                if escape:
                    escape = False
                elif char == '\\':
                    escape = True
                elif char == '"':
                    in_string = False
                continue

            if char == '"':
                in_string = True
                continue
            if char == '{':
                depth += 1
            elif char == '}':
                depth -= 1
                if depth == 0:
                    candidate = source[start:index + 1]
                    try:
                        return json.loads(candidate)
                    except Exception:
                        return None

        return None

    def do_DELETE(self):
        ensure_daily_backup()
        if not self._is_request_origin_allowed():
            self._send_json({'error': 'Origin not allowed.'}, status=403)
            return
        parsed = urlparse(self.path)
        if not self._require_session(parsed.path):
            return
        if parsed.path == '/api/dashboard/updates':
            self._delete_dashboard_updates()
            return
        if parsed.path == '/api/dev/session':
            self._handle_dev_session_delete(parsed)
            return
        self._send_json({'error': 'Nicht gefunden.'}, status=404)

    def do_OPTIONS(self):
        if not self._is_request_origin_allowed():
            self.send_response(403)
            self._apply_security_headers()
            self.end_headers()
            return

        self.send_response(204)
        self._apply_cors_headers()
        self._apply_security_headers()
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-GitHub-Token, X-Ollama-Instance, X-Dev-Client, X-Dev-Lease')
        self.send_header('Access-Control-Max-Age', '600')
        self.end_headers()

    def log_message(self, fmt, *args):
        return

    def _handle_github_repo_get(self, parsed):
        params = parse_qs(parsed.query or '')
        owner = str((params.get('owner') or [''])[0]).strip()
        repo = str((params.get('repo') or [''])[0]).strip()
        if not owner or not repo:
            self._send_json({'error': 'owner and repo are required.'}, status=400)
            return

        token = self._read_github_token_header()
        endpoint = GITHUB_API_BASE + '/repos/' + owner + '/' + repo
        self._proxy_github_json(endpoint, token)

    def _handle_github_commits_get(self, parsed):
        params = parse_qs(parsed.query or '')
        owner = str((params.get('owner') or [''])[0]).strip()
        repo = str((params.get('repo') or [''])[0]).strip()
        per_page_raw = str((params.get('per_page') or ['100'])[0]).strip()
        page_raw = str((params.get('page') or ['1'])[0]).strip()
        if not owner or not repo:
            self._send_json({'error': 'owner and repo are required.'}, status=400)
            return

        try:
            per_page = int(per_page_raw)
        except Exception:
            per_page = 100
        per_page = max(1, min(100, per_page))

        try:
            page = int(page_raw)
        except Exception:
            page = 1
        page = max(1, page)

        token = self._read_github_token_header()
        query = {'per_page': per_page, 'page': page}
        for field in ('since', 'until', 'sha'):
            value = str((params.get(field) or [''])[0]).strip()
            if value:
                query[field] = value
        endpoint = GITHUB_API_BASE + '/repos/' + owner + '/' + repo + '/commits?' + urlencode(query)
        self._proxy_github_json(endpoint, token)

    def _handle_github_commit_get(self, parsed):
        params = parse_qs(parsed.query or '')
        owner = str((params.get('owner') or [''])[0]).strip()
        repo = str((params.get('repo') or [''])[0]).strip()
        sha = str((params.get('sha') or [''])[0]).strip()
        if not re.match(r'^[A-Za-z0-9_.-]+$', owner) or not re.match(r'^[A-Za-z0-9_.-]+$', repo) or not re.match(r'^[a-fA-F0-9]{7,64}$', sha):
            self._send_json({'error': 'owner, repo und eine gueltige Commit-SHA sind erforderlich.'}, status=400)
            return
        headers = {'Accept': 'application/vnd.github+json', 'User-Agent': 'projekt-dashboard-storage-server'}
        token = self._read_github_token_header()
        if token:
            headers['Authorization'] = 'token ' + token
        endpoint = GITHUB_API_BASE + '/repos/' + owner + '/' + repo + '/commits/' + sha
        try:
            with urllib.request.urlopen(urllib.request.Request(endpoint, method='GET', headers=headers), timeout=20) as response:
                payload = json.loads(response.read().decode('utf-8') or '{}')
        except urllib.error.HTTPError as exc:
            message = 'HTTP ' + str(exc.code)
            try:
                message = json.loads(exc.read().decode('utf-8', errors='ignore')).get('message') or message
            except Exception:
                pass
            self._send_json({'error': str(message).strip(), 'status': exc.code}, status=exc.code)
            return
        except Exception as exc:
            self._send_json({'error': 'GitHub API nicht erreichbar: ' + str(exc)}, status=502)
            return
        # Nur Dateinamen und gekuerzte Patches weitergeben; sie dienen der Gruppierung nach geaenderten Codestellen.
        files = []
        for item in payload.get('files') or []:
            if isinstance(item, dict) and item.get('filename'):
                files.append({
                    'filename': str(item.get('filename')),
                    'status': str(item.get('status') or ''),
                    'patch': str(item.get('patch') or '')[:GITHUB_COMMIT_PATCH_LIMIT]
                })
        self._send_json({'sha': str(payload.get('sha') or sha), 'files': files})

    def _handle_github_branches_get(self, parsed):
        params = parse_qs(parsed.query or '')
        owner = str((params.get('owner') or [''])[0]).strip()
        repo = str((params.get('repo') or [''])[0]).strip()
        if not owner or not repo:
            self._send_json({'error': 'owner and repo are required.'}, status=400)
            return
        try:
            page = max(1, int(str((params.get('page') or ['1'])[0]).strip()))
        except Exception:
            page = 1
        token = self._read_github_token_header()
        endpoint = GITHUB_API_BASE + '/repos/' + owner + '/' + repo + '/branches?' + urlencode({'per_page': 100, 'page': page})
        self._proxy_github_json(endpoint, token)

    def _read_github_token_header(self):
        return str(self.headers.get('X-GitHub-Token', '') or '').strip()

    def _handle_github_repo_search_post(self):
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return
        try:
            copy = repo_search.ensure_repo_copy(REPO_CACHE_DIR, payload.get('owner'), payload.get('repo'),
                                                payload.get('branch') or '', self._read_github_token_header())
            result = repo_search.search_repo(copy['path'], payload.get('terms'), payload.get('maxBytes') or 24000)
        except repo_search.RepoSearchError as exc:
            self._send_json({'error': str(exc)}, status=exc.status)
            return
        except Exception as exc:
            print('[RepoSearch] ' + str(exc))
            self._send_json({'error': 'Codesuche fehlgeschlagen.'}, status=500)
            return
        result.update({'ok': True, 'branch': copy['branch'], 'commit': copy['commit'], 'copy': copy['action'],
                       'checkedAt': copy['checkedAt']})
        self._send_json(result)

    def _handle_github_e2e_workflow_post(self):
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return
        owner = str(payload.get('owner') or '').strip()
        repo = str(payload.get('repo') or '').strip()
        branch = str(payload.get('branch') or 'main').strip()
        path = str(payload.get('path') or '.github/workflows/e2e.yml').strip().lstrip('/')
        content = str(payload.get('content') or '')
        token = self._read_github_token_header()
        if not owner or not repo or not token:
            self._send_json({'error': 'owner, repo und GitHub Token sind erforderlich.'}, status=400)
            return
        if not re.match(r'^[A-Za-z0-9_.-]+$', owner) or not re.match(r'^[A-Za-z0-9_.-]+$', repo):
            self._send_json({'error': 'Ungueltiger GitHub-Repositoryname.'}, status=400)
            return
        if not path.startswith('.github/workflows/') or '..' in path or not path.endswith(('.yml', '.yaml')):
            self._send_json({'error': 'Es duerfen nur YAML-Dateien unter .github/workflows/ angelegt werden.'}, status=400)
            return
        if not content.strip() or len(content.encode('utf-8')) > 256 * 1024:
            self._send_json({'error': 'Workflow-Inhalt fehlt oder ist zu gross.'}, status=400)
            return
        endpoint = GITHUB_API_BASE + '/repos/' + owner + '/' + repo + '/contents/' + '/'.join(quote(part, safe='') for part in path.split('/'))
        headers = {'Accept': 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'projekt-dashboard-storage-server', 'Authorization': 'Bearer ' + token}
        request_body = {'message': str(payload.get('message') or 'chore: add automated E2E workflow'), 'content': base64.b64encode(content.encode('utf-8')).decode('ascii'), 'branch': branch}
        request = urllib.request.Request(endpoint, data=json.dumps(request_body).encode('utf-8'), method='PUT', headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                result = json.loads(response.read().decode('utf-8') or '{}')
            dispatch_started = False
            if payload.get('dispatch') is True:
                dispatch_endpoint = GITHUB_API_BASE + '/repos/' + owner + '/' + repo + '/actions/workflows/' + quote(path, safe='/') + '/dispatches'
                dispatch_request = urllib.request.Request(dispatch_endpoint, data=json.dumps({'ref': branch}).encode('utf-8'), method='POST', headers=headers)
                try:
                    with urllib.request.urlopen(dispatch_request, timeout=30) as dispatch_response:
                        dispatch_started = dispatch_response.status in (200, 201, 204)
                except urllib.error.HTTPError:
                    dispatch_started = False
            self._send_json({'ok': True, 'path': path, 'commit': result.get('commit', {}), 'content': result.get('content', {}), 'dispatchStarted': dispatch_started})
        except urllib.error.HTTPError as exc:
            details = exc.read().decode('utf-8', errors='ignore')
            try:
                details = json.loads(details).get('message') or details
            except Exception:
                pass
            self._send_json({'error': 'GitHub Commit fehlgeschlagen: ' + str(details).strip()}, status=exc.code)
        except Exception as exc:
            self._send_json({'error': 'GitHub API nicht erreichbar: ' + str(exc)}, status=502)

    def _handle_routine_execute_post(self):
        if not ROUTINE_EXECUTION_ENABLED:
            self._send_json({'error': 'Serverausfuehrung ist aus Sicherheitsgruenden deaktiviert. Setze PROJECT_DASHBOARD_ROUTINE_EXECUTION=1 nach eigener Pruefung.'}, status=403)
            return
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return
        runtime = str(payload.get('runtime') or '').strip().lower()
        script = str(payload.get('script') or '')
        if runtime not in ('bash', 'python') or not script.strip() or len(script.encode('utf-8')) > 128 * 1024:
            self._send_json({'error': 'Runtime muss bash oder python sein; Script fehlt oder ist zu gross.'}, status=400)
            return
        interpreter = '/usr/bin/python3' if runtime == 'python' else '/bin/bash'
        if not os.path.exists(interpreter):
            self._send_json({'error': 'Die Runtime ist auf dem Server nicht installiert.'}, status=400)
            return
        temporary_path = ''
        try:
            suffix = '.py' if runtime == 'python' else '.sh'
            descriptor, temporary_path = tempfile.mkstemp(prefix='projekt-routine-', suffix=suffix)
            with os.fdopen(descriptor, 'w', encoding='utf-8') as handle:
                handle.write(script)
            result = subprocess.run([interpreter, temporary_path], cwd=ROOT, capture_output=True, text=True, timeout=120, check=False)
            self._send_json({'ok': result.returncode == 0, 'exitCode': result.returncode, 'stdout': result.stdout[-12000:], 'stderr': result.stderr[-12000:]}, status=200 if result.returncode == 0 else 422)
        except subprocess.TimeoutExpired:
            self._send_json({'error': 'Routine nach 120 Sekunden abgebrochen.'}, status=408)
        except Exception as exc:
            self._send_json({'error': 'Routine konnte nicht ausgefuehrt werden: ' + str(exc)}, status=500)
        finally:
            if temporary_path:
                try:
                    os.unlink(temporary_path)
                except OSError:
                    pass

    # KI-Entwicklung: repository work happens in dev_workspace; the AI runs in the browser or via _handle_dev_generate_post.
    def _handle_dev_get(self, parsed):
        if parsed.path == '/api/dev/runs':
            # Live process status of running developments for the dashboard; visible to every logged-in user.
            with DEV_RUN_LOCK:
                now = time.monotonic()
                for key in [key for key, value in DEV_RUNS.items() if now - value['seen'] > KNOWLEDGE_RUN_TTL]:
                    del DEV_RUNS[key]
                runs = [dict(value['run']) for value in DEV_RUNS.values()]
            self._send_json({'runs': runs})
            return
        if not self._require_admin():
            return
        params = parse_qs(parsed.query or '')

        def param(name):
            return str((params.get(name) or [''])[0]).strip()

        try:
            if parsed.path == '/api/dev/capabilities':
                result = {'ok': True, 'checksEnabled': DEV_CHECKS_ENABLED, 'maxEdits': dev_workspace.MAX_EDITS,
                          'runtimeEnabled': DEV_CHECKS_ENABLED, 'browserAvailable': DEV_CHECKS_ENABLED and dev_browser.available(),
                          'liveAvailable': DEV_CHECKS_ENABLED and dev_live.available(),
                          'copilotBrowser': DEV_CHECKS_ENABLED and dev_browser.available(),
                          'clientVersion': asset_version('modules/dev-studio.js')}
            elif parsed.path == '/api/dev/sessions':
                result = {'ok': True, 'sessions': dev_workspace.list_sessions(DEV_SESSIONS_DIR, param('projectId'))}
            elif parsed.path == '/api/dev/session':
                result = {'ok': True, 'session': dev_workspace.load_session(DEV_SESSIONS_DIR, param('projectId'), param('sessionId'))}
            elif parsed.path == '/api/dev/status':
                result = dev_workspace.status(DEV_WORKSPACE_DIR, param('sessionId'))
            elif parsed.path == '/api/dev/runtime':
                session_id = dev_workspace.validate_session_id(param('sessionId'))
                result = dev_runtime.status(session_id, int(param('since') or 0))
            elif parsed.path == '/api/dev/copilot/status':
                result = dev_copilot.status()
            elif parsed.path == '/api/dev/copilot/job':
                result = dev_copilot.poll(dev_workspace.validate_session_id(param('sessionId')), int(param('since') or 0))
            elif parsed.path == '/api/dev/browser':
                session_id = dev_workspace.validate_session_id(param('sessionId'))
                dev_runtime.touch(session_id)
                result = dev_live.scenario_snapshot(session_id, param('frame') != '0')
            elif parsed.path == '/api/dev/testdata':
                session_id = dev_workspace.validate_session_id(param('sessionId'))
                result = dev_testdata.listing(DEV_TESTDATA_DIR, session_id)
                try:
                    workspace = dev_workspace.require_workspace(DEV_WORKSPACE_DIR, session_id)[0]
                    result['targets'] = dev_testdata.detect_targets(workspace)
                    result['schema'] = dev_testdata.inspect(workspace, result['config'].get('target'))
                    result['schema']['checkedAt'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
                    result['connection'] = dev_testdata.connection_config(workspace, result['config'], dev_runtime.env_overrides(session_id))
                    result['connection']['observed'] = dev_runtime.brief(session_id).get('db')
                    if param('samples') == '1' and result['schema'].get('exists'):
                        result['samples'] = dev_testdata.sample_rows(workspace, result['config'].get('target'))
                except dev_workspace.DevWorkspaceError:
                    result['targets'], result['schema'] = [], {'exists': False, 'tables': []}
            elif parsed.path == '/api/dev/testdata/probe':
                session_id = dev_workspace.validate_session_id(param('sessionId'))
                result = {'ok': True, 'db': dev_runtime.probe_db(session_id)}
            elif parsed.path == '/api/dev/testdata/dataset':
                session_id = dev_workspace.validate_session_id(param('sessionId'))
                item, content = dev_testdata.read_dataset(DEV_TESTDATA_DIR, session_id, param('id'))
                if item['kind'] == 'sqlite' or len(content) > 400000:
                    raise dev_testdata.TestDataError('Dieser Datensatz kann nicht als Text angezeigt werden.')
                result = {'ok': True, 'dataset': item, 'content': content.decode('utf-8', errors='replace')}
            elif parsed.path == '/api/dev/testdata/download':
                session_id = dev_workspace.validate_session_id(param('sessionId'))
                item, content = dev_testdata.read_dataset(DEV_TESTDATA_DIR, session_id, param('id'))
                self._send_file_download(content, item['name'])
                return
            elif parsed.path == '/api/dev/testdata/export':
                session_id = dev_workspace.validate_session_id(param('sessionId'))
                workspace = dev_workspace.require_workspace(DEV_WORKSPACE_DIR, session_id)[0]
                content, name = dev_testdata.export(workspace, dev_testdata.load(DEV_TESTDATA_DIR, session_id)['config'].get('target'))
                self._send_file_download(content, name)
                return
            elif parsed.path == '/api/dev/live':
                session_id = dev_workspace.validate_session_id(param('sessionId'))
                dev_runtime.touch(session_id)
                result = dev_live.snapshot(session_id, int(param('sinceFrame') or -1), int(param('sinceConsole') or 0),
                                           int(param('sinceNetwork') or 0))
                result['runtime'] = dev_runtime.brief(session_id)
            else:
                self._send_json({'error': 'Nicht gefunden.'}, status=404)
                return
        except (dev_workspace.DevWorkspaceError, dev_runtime.RuntimeError_, dev_browser.BrowserError, dev_live.LiveError, dev_copilot.CopilotError, dev_testdata.TestDataError) as exc:
            self._send_json({'error': str(exc)}, status=exc.status)
            return
        except ValueError:
            self._send_json({'error': 'Ungueltige Parameter.'}, status=400)
            return
        except (OSError, subprocess.SubprocessError) as exc:
            self._send_json({'error': 'KI-Entwicklung: ' + str(exc)}, status=500)
            return
        self._send_json(result)

    def _handle_dev_testdata_upload(self):
        params = parse_qs(urlparse(self.path).query or '')

        def param(name):
            return str((params.get(name) or [''])[0]).strip()
        request_lease = None
        try:
            session_id = dev_workspace.validate_session_id(param('sessionId'))
            request_lease = self._dev_session_lease(session_id, active_request=True)
            length = int(self.headers.get('Content-Length', '0') or 0)
            if length > dev_testdata.MAX_UPLOAD_BYTES:
                raise dev_testdata.TestDataError('Die Datei ist größer als ' + str(dev_testdata.MAX_UPLOAD_BYTES // (1024 * 1024)) + ' MB.', status=413)
            content = self.rfile.read(length) if length else b''
            entry = dev_testdata.add_upload(DEV_TESTDATA_DIR, session_id, param('name'), content, param('mode'), param('table'))
            result = dict(dev_testdata.listing(DEV_TESTDATA_DIR, session_id), dataset=entry)
        except (dev_workspace.DevWorkspaceError, dev_testdata.TestDataError) as exc:
            self._send_json({'error': str(exc)}, status=exc.status)
            return
        except (OSError, ValueError) as exc:
            self._send_json({'error': 'Upload fehlgeschlagen: ' + str(exc)}, status=500)
            return
        finally:
            if request_lease is not None:
                with DEV_SESSION_LEASE_LOCK:
                    request_lease['requests'] -= 1
        self._send_json(result)

    def _send_file_download(self, content, name):
        self.send_response(200)
        self.send_header('Content-Type', 'application/vnd.sqlite3' if name.lower().endswith(dev_testdata.SQLITE_SUFFIXES) else 'application/octet-stream')
        self.send_header('Content-Length', str(len(content)))
        self.send_header('Content-Disposition', 'attachment; filename="' + re.sub(r'[^\w.-]+', '_', name) + '"')
        self.send_header('Cache-Control', 'no-store')
        self._apply_security_headers()
        self.end_headers()
        self.wfile.write(content)

    def _handle_dev_post(self, path):
        if not self._require_admin():
            return
        if path == '/api/dev/testdata/upload':
            self._handle_dev_testdata_upload()
            return
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return
        token = self._read_github_token_header()
        session_id = payload.get('sessionId')
        if path == '/api/dev/session' and isinstance(payload.get('session'), dict):
            session_id = payload['session'].get('id')
        request_lease = None
        try:
            if path == '/api/dev/lease':
                self._send_json(self._dev_session_lease(session_id, payload.get('action'), payload.get('leaseId')))
                return
            if session_id:
                request_lease = self._dev_session_lease(session_id, active_request=True)
            if path == '/api/dev/run':
                result = self._store_dev_run(payload)
            elif path == '/api/dev/session':
                result = dev_workspace.save_session(DEV_SESSIONS_DIR, str(payload.get('projectId') or ''), payload.get('session'))
            elif path == '/api/dev/workspace':
                result = dev_workspace.prepare(DEV_WORKSPACE_DIR, session_id, str(payload.get('projectId') or ''),
                                               payload.get('owner'), payload.get('repo'), payload.get('baseBranch') or '',
                                               payload.get('workBranch') or '', token)
            elif path == '/api/dev/branch':
                result = dev_workspace.checkout_work_branch(DEV_WORKSPACE_DIR, session_id, payload.get('workBranch'))
            elif path == '/api/dev/files':
                result = dev_workspace.read_files(DEV_WORKSPACE_DIR, session_id, payload.get('paths'), payload.get('maxChars') or 40000)
            elif path == '/api/dev/search':
                result = dev_workspace.search(DEV_WORKSPACE_DIR, session_id, payload.get('terms'), payload.get('maxBytes') or 24000)
            elif path == '/api/dev/apply':
                result = dev_workspace.apply_edits(DEV_WORKSPACE_DIR, session_id, payload.get('edits'))
            elif path == '/api/dev/diff':
                result = dict(dev_workspace.diff(DEV_WORKSPACE_DIR, session_id), ok=True)
            elif path == '/api/dev/revert':
                result = dev_workspace.revert(DEV_WORKSPACE_DIR, session_id)
            elif path == '/api/dev/check':
                if not DEV_CHECKS_ENABLED:
                    self._send_json({'error': 'Pruefbefehle sind deaktiviert. Setze PROJECT_DASHBOARD_DEV_CHECKS=1 nach eigener Pruefung.'}, status=403)
                    return
                result = dev_workspace.run_check(DEV_WORKSPACE_DIR, session_id, payload.get('command'))
                result['ok'] = True
                result['passed'] = result['exitCode'] == 0
            elif path == '/api/dev/commit':
                result = dev_workspace.commit(DEV_WORKSPACE_DIR, session_id, payload.get('message'), payload.get('authorName') or '')
                if payload.get('push') is True:
                    result['push'] = dev_workspace.push(DEV_WORKSPACE_DIR, session_id, token)
            elif path == '/api/dev/push':
                result = dev_workspace.push(DEV_WORKSPACE_DIR, session_id, token)
            elif path.startswith('/api/dev/runtime/') or path.startswith('/api/dev/browser/') or path.startswith('/api/dev/live/'):
                result = self._handle_dev_verification(path, payload)
                if result is None:
                    return
            elif path == '/api/dev/testdata/script':
                dev_workspace.validate_session_id(session_id)
                entry = dev_testdata.add_script(DEV_TESTDATA_DIR, session_id, payload.get('name'), payload.get('content'),
                                                payload.get('language') or 'python', payload.get('description') or '')
                result = dict(dev_testdata.listing(DEV_TESTDATA_DIR, session_id), dataset=entry)
            elif path == '/api/dev/testdata/try':
                if not DEV_CHECKS_ENABLED:
                    self._send_json({'error': 'Das Ausfuehren von Projektcode ist deaktiviert (PROJECT_DASHBOARD_DEV_CHECKS=1).'}, status=403)
                    return
                workspace = dev_workspace.require_workspace(DEV_WORKSPACE_DIR, session_id)[0]
                config = dev_testdata.load(DEV_TESTDATA_DIR, session_id)['config']
                result = dev_testdata.try_script(workspace, payload.get('target') or config.get('target'), str(payload.get('content') or ''),
                                                 payload.get('language') or 'python', dev_runtime.isolated_env(0))
                result['passed'], result['ok'] = result['ok'], True
            elif path == '/api/dev/testdata/config':
                dev_workspace.validate_session_id(session_id)
                result = dev_testdata.configure(DEV_TESTDATA_DIR, session_id, payload.get('target'), payload.get('engine'), payload.get('command'))
            elif path == '/api/dev/testdata/convert':
                try:
                    workspace = dev_workspace.require_workspace(DEV_WORKSPACE_DIR, session_id)[0]
                except dev_workspace.DevWorkspaceError:
                    workspace = ''
                result = dev_testdata.convert_json(DEV_TESTDATA_DIR, dev_workspace.validate_session_id(session_id), str(payload.get('id') or ''), workspace)
            elif path == '/api/dev/testdata/remove':
                dev_workspace.validate_session_id(session_id)
                result = dev_testdata.remove(DEV_TESTDATA_DIR, session_id, str(payload.get('id') or ''))
            elif path == '/api/dev/testdata/delete-objects':
                session_id = dev_workspace.validate_session_id(session_id)
                workspace = dev_workspace.require_workspace(DEV_WORKSPACE_DIR, session_id)[0]
                with dev_runtime.stopped_session(session_id):
                    config = dev_testdata.load(DEV_TESTDATA_DIR, session_id)['config']
                    result = dev_testdata.delete_objects(workspace, config, payload.get('target'), payload.get('objects'))
            elif path == '/api/dev/syntax':
                result = dev_workspace.syntax_check_changes(DEV_WORKSPACE_DIR, session_id)
            elif path.startswith('/api/dev/copilot/'):
                result = self._handle_dev_copilot(path, payload)
            elif path == '/api/dev/pull-request':
                result = dev_workspace.create_pull_request(DEV_WORKSPACE_DIR, session_id, payload.get('title'), payload.get('body'), token)
            else:
                self._send_json({'error': 'Nicht gefunden.'}, status=404)
                return
        except (dev_workspace.DevWorkspaceError, dev_runtime.RuntimeError_, dev_browser.BrowserError, dev_live.LiveError, dev_copilot.CopilotError, dev_testdata.TestDataError) as exc:
            self._send_json({'error': str(exc)}, status=exc.status)
            return
        except (OSError, subprocess.SubprocessError, ValueError, TypeError) as exc:
            print('[DevStudio] ' + path + ': ' + str(exc))
            self._send_json({'error': 'KI-Entwicklung: ' + str(exc)}, status=500)
            return
        finally:
            if request_lease is not None:
                with DEV_SESSION_LEASE_LOCK:
                    request_lease['requests'] -= 1
        self._send_json(result, status=200 if result.get('ok', True) else 422)

    def _dev_session_lease(self, session_id, action=None, lease_id=None, active_request=False):
        session_id = dev_workspace.validate_session_id(session_id)
        client = str(self.headers.get('X-Dev-Client') or '')[:120]
        owner = (self._session_token(), client)
        request_lease = str(self.headers.get('X-Dev-Lease') or '')
        with DEV_SESSION_LEASE_LOCK:
            now = time.monotonic()
            lease = DEV_SESSION_LEASES.get(session_id)
            active = lease is not None and lease['expires'] > now
            if action == 'release':
                if lease and lease['owner'] == owner and lease['id'] == lease_id:
                    lease['expires'] = now
                return {'ok': True}
            occupied = lease is not None and (active or lease.get('requests', 0) > 0)
            if occupied and (lease['owner'] != owner or (action is None and request_lease and lease['id'] != request_lease)):
                raise dev_workspace.DevWorkspaceError('Diese Entwicklungssitzung wird bereits in einer anderen Sitzung bearbeitet.', status=409)
            if action in ('acquire', 'renew'):
                if not client or not isinstance(lease_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,100}', lease_id):
                    raise dev_workspace.DevWorkspaceError('Ungueltige Laufkennung.', status=400)
                if action == 'renew' and (not active or lease['owner'] != owner or lease['id'] != lease_id):
                    raise dev_workspace.DevWorkspaceError('Die Reservierung der Entwicklungssitzung ist abgelaufen.', status=409)
                if action == 'acquire' and not active and dev_copilot.poll(session_id, since=2 ** 53)['status'] in ('starting', 'running'):
                    raise dev_workspace.DevWorkspaceError('In dieser Entwicklungssitzung arbeitet noch ein Copilot-Auftrag.', status=409)
                if active and lease['owner'] == owner and lease['id'] == lease_id:
                    lease['expires'] = now + 90
                else:
                    for key, entry in list(DEV_SESSION_LEASES.items()):
                        if entry['expires'] <= now and not entry.get('requests', 0):
                            del DEV_SESSION_LEASES[key]
                    DEV_SESSION_LEASES[session_id] = {'owner': owner, 'id': lease_id, 'expires': now + 90, 'requests': 0}
                return {'ok': True, 'leaseSeconds': 90}
            if action is not None:
                raise dev_workspace.DevWorkspaceError('Unbekannte Reservierungsaktion.', status=400)
            if request_lease and (not active or lease['id'] != request_lease):
                raise dev_workspace.DevWorkspaceError('Die Reservierung der Entwicklungssitzung ist abgelaufen.', status=409)
            if active_request and active:
                lease['requests'] = lease.get('requests', 0) + 1
                return lease
        return None

    def _store_dev_run(self, payload):
        session_id = dev_workspace.validate_session_id(payload.get('sessionId'))
        key = (self._verified_session[0], session_id)
        if payload.get('finished') is True:
            with DEV_RUN_LOCK:
                DEV_RUNS.pop(key, None)
            return {'ok': True}

        def text(value, limit):
            return str(value if value is not None else '')[:limit]

        def number(value, low, high):
            return max(low, min(high, int(value))) if isinstance(value, (int, float)) and not isinstance(value, bool) else low

        steps = [{'title': text(step.get('title'), 160),
                  'status': step.get('status') if step.get('status') in DEV_RUN_STATUSES else 'pending',
                  'detail': text(step.get('detail'), 200)}
                 for step in (payload.get('steps') if isinstance(payload.get('steps'), list) else [])[:25] if isinstance(step, dict)]
        logs = [{'t': number(entry.get('t'), 0, 2 ** 53 - 1), 'level': text(entry.get('level'), 12), 'msg': text(entry.get('msg'), 300)}
                for entry in (payload.get('logs') if isinstance(payload.get('logs'), list) else [])[:8] if isinstance(entry, dict)]
        live = payload.get('live')
        run = {'sessionId': session_id, 'taskId': text(payload.get('taskId'), 100), 'projectId': text(payload.get('projectId'), 200),
               'title': text(payload.get('title'), 200), 'kind': 'planning' if payload.get('kind') == 'planning' else 'execution',
               'status': text(payload.get('status'), 30), 'percent': number(payload.get('percent'), 0, 100),
               'label': text(payload.get('label'), 300), 'elapsedSeconds': number(payload.get('elapsedSeconds'), 0, 10 ** 7),
               'branch': text(payload.get('branch'), 200), 'repo': text(payload.get('repo'), 200), 'steps': steps, 'logs': logs,
               'live': {'purpose': text(live.get('purpose'), 120), 'chars': number(live.get('chars'), 0, 10 ** 8)} if isinstance(live, dict) else None}
        with DEV_RUN_LOCK:
            DEV_RUNS[key] = {'run': run, 'seen': time.monotonic()}
        return {'ok': True}

    def _handle_dev_copilot(self, path, payload):
        session_id = dev_workspace.validate_session_id(payload.get('sessionId'))
        if path == '/api/dev/copilot/run':
            workspace, _meta = dev_workspace.require_workspace(DEV_WORKSPACE_DIR, session_id)
            # Shell commands and the browser tool execute project code, so they follow the same switch as checks
            # and verification; the dashboard's own port stays closed to the browser tool.
            allow_shell = DEV_CHECKS_ENABLED and payload.get('allowShell') is True
            result = dev_copilot.run(session_id, workspace, payload.get('prompt'), payload.get('model') or '',
                                   allow_shell=allow_shell, follow_up=payload.get('followUp') is True,
                                   mode='verify' if payload.get('mode') == 'verify' else 'implement',
                                   scratch_root=DEV_SCRATCH_DIR,
                                   browser=allow_shell and payload.get('browser') is not False and dev_browser.available(),
                                   blocked_ports=(PORT,), role=str(payload.get('role') or ''),
                                   agents=payload.get('agents') is not False)
            with AUTH_LOCK:
                SESSION_COPILOT_JOBS[session_id] = self._session_token()
            return result
        if path == '/api/dev/copilot/abort':
            return dev_copilot.abort(session_id)
        if path == '/api/dev/copilot/close':
            return dev_copilot.close(session_id)
        raise dev_workspace.DevWorkspaceError('Nicht gefunden.', status=404)

    def _handle_dev_verification(self, path, payload):
        session_id = dev_workspace.validate_session_id(payload.get('sessionId'))
        if path.endswith('/stop'):
            if path.startswith('/api/dev/live/'):
                return dev_live.stop(session_id)
            if path.startswith('/api/dev/runtime/'):
                dev_live.stop(session_id)
                return dev_runtime.stop(session_id)
            return dev_live.stop_scenario(session_id)
        if not DEV_CHECKS_ENABLED:
            self._send_json({'error': 'Das Ausfuehren von Projektcode ist deaktiviert. Setze PROJECT_DASHBOARD_DEV_CHECKS=1 nach eigener Pruefung.'}, status=403)
            return None
        if path == '/api/dev/runtime/start':
            workspace, _meta = dev_workspace.require_workspace(DEV_WORKSPACE_DIR, session_id)
            return dev_runtime.start(session_id, workspace, payload.get('startCommand'), payload.get('installCommand') or '',
                                     payload.get('readyPath') or '/', payload.get('setupCommand') or '', payload.get('env'),
                                     payload.get('setupScript'), payload.get('resetSetup') is True,
                                     dev_testdata.for_runtime(DEV_TESTDATA_DIR, session_id))
        if path == '/api/dev/runtime/request':
            return dev_runtime.request(session_id, payload.get('method'), payload.get('path'), payload.get('headers'),
                                       payload.get('body'), payload.get('timeout') or 45)
        if path == '/api/dev/browser/run':
            return dev_live.run_scenario(session_id, dev_runtime.base_url(session_id), payload.get('steps'), payload.get('slowMo', 350),
                                         payload.get('name') or '')
        if path == '/api/dev/live/start':
            return dev_live.start(session_id, dev_runtime.base_url(session_id), payload.get('path') or '/', payload.get('viewport') or 'desktop')
        if path == '/api/dev/live/input':
            dev_runtime.touch(session_id)
            return dev_live.send_input(session_id, payload.get('events'))
        if path == '/api/dev/live/command':
            dev_runtime.touch(session_id)
            return dev_live.command(session_id, str(payload.get('command') or ''), payload.get('args'))
        raise dev_workspace.DevWorkspaceError('Nicht gefunden.', status=404)

    def _handle_dev_session_delete(self, parsed):
        if not self._require_admin():
            return
        params = parse_qs(parsed.query or '')
        request_lease = None
        try:
            request_lease = self._dev_session_lease(str((params.get('sessionId') or [''])[0]).strip(), active_request=True)
            dev_live.stop(str((params.get('sessionId') or [''])[0]).strip())
            dev_runtime.stop(str((params.get('sessionId') or [''])[0]).strip())
            dev_copilot.close(str((params.get('sessionId') or [''])[0]).strip())
            result = dev_workspace.delete_session(DEV_SESSIONS_DIR, DEV_WORKSPACE_DIR,
                                                  str((params.get('projectId') or [''])[0]).strip(),
                                                  str((params.get('sessionId') or [''])[0]).strip())
            testdata_dir = os.path.join(DEV_TESTDATA_DIR, dev_workspace.validate_session_id(str((params.get('sessionId') or [''])[0]).strip()))
            shutil.rmtree(testdata_dir, ignore_errors=True)
        except dev_workspace.DevWorkspaceError as exc:
            self._send_json({'error': str(exc)}, status=exc.status)
            return
        finally:
            if request_lease is not None:
                with DEV_SESSION_LEASE_LOCK:
                    request_lease['requests'] -= 1
        self._send_json(result)

    def _handle_dev_generate_post(self):
        if not self._require_admin():
            return
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return
        prompt = str(payload.get('devPrompt') or '').strip()
        model = str(payload.get('model') or OLLAMA_DEFAULT_MODEL).strip() or OLLAMA_DEFAULT_MODEL
        if not prompt or len(prompt) > 600000:
            self._send_json({'error': 'Prompt fehlt oder ist zu gross.'}, status=400)
            return
        try:
            max_tokens = max(200, min(16384, int(payload.get('maxTokens') or 8192)))
            context_tokens = max(4096, min(131072, int(payload.get('contextTokens') or 32768)))
            temperature = max(0.0, min(1.0, float(payload.get('temperature', 0.2))))
        except (TypeError, ValueError):
            self._send_json({'error': 'Ungueltige Modellparameter.'}, status=400)
            return
        self.send_response(200)
        self.send_header('Content-Type', 'application/x-ndjson; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Accel-Buffering', 'no')
        self.send_header('Connection', 'close')
        self._apply_security_headers()
        self.end_headers()
        self.close_connection = True

        def send_chunk(item):
            self.wfile.write((json.dumps(item, ensure_ascii=False) + '\n').encode('utf-8'))
            self.wfile.flush()

        try:
            self._call_ollama(model, prompt, temperature=temperature, max_tokens=max_tokens, require_complete=True,
                              num_ctx=context_tokens, predict_cap=16384,
                              on_chunk=lambda text: send_chunk({'type': 'delta', 'text': text}))
            send_chunk({'type': 'done', 'model': model})
        except RuntimeError as exc:
            message = str(exc)
            send_chunk({'type': 'error', 'error': message, 'code': 'AI_OUTPUT_TRUNCATED' if 'abgeschnitten' in message else ''})
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _proxy_github_json(self, endpoint, token=''):
        headers = {
            'Accept': 'application/vnd.github+json',
            'User-Agent': 'projekt-dashboard-storage-server'
        }
        if token:
            headers['Authorization'] = 'token ' + token

        request = urllib.request.Request(endpoint, method='GET', headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                raw = response.read().decode('utf-8')
            payload = json.loads(raw) if raw else {}
            self._send_json(payload, status=200)
        except urllib.error.HTTPError as exc:
            details = exc.read().decode('utf-8', errors='ignore')
            parsed = {}
            if details:
                try:
                    parsed = json.loads(details)
                except Exception:
                    parsed = {}

            message = str(parsed.get('message') or details or ('HTTP ' + str(exc.code))).strip()
            if exc.code == 404 and message.lower() == 'not found':
                message = 'Repository nicht gefunden oder kein Zugriff (privat ohne gueltigen Token).'
            elif exc.code == 401:
                message = 'GitHub-Authentifizierung fehlgeschlagen. Bitte Token pruefen.'
            elif exc.code == 403 and 'rate limit' in message.lower():
                message = 'GitHub API Rate Limit erreicht. Bitte spaeter erneut versuchen.'

            self._send_json({'error': message, 'status': exc.code}, status=exc.code)
        except Exception as exc:
            self._send_json({'error': 'GitHub API nicht erreichbar: ' + str(exc)}, status=502)

    def _build_project_prompt(self, project_title, github, snapshot):
        repo_line = ''
        if github.get('url'):
            repo_line = 'Repository: ' + str(github.get('url'))

        snapshot_json = json.dumps(snapshot, ensure_ascii=False, indent=2)
        return (
            'Du bist ein Senior Technical Program Assistant. '
            'Erstelle aus den gelieferten Projektdaten ein kompaktes, KI-effizientes Projektwissen.\\n\\n'
            'Ausgabeformat (Markdown) mit genau diesen Bereichen:\\n'
            '1) Projektkontext\\n'
            '2) Aktueller technischer Stand\\n'
            '3) Offene Aufgaben und Luecken\\n'
            '4) Risiken und Blocker\\n'
            '5) Naechste 10 voraussichtliche Aufgaben (priorisiert)\\n'
            '6) Empfohlenes Sprint-Backlog (max. 12 Punkte)\\n'
            '7) Wissens-Shortcuts fuer Folge-LLM-Prompts (Stichpunkte)\\n\\n'
            'Regeln:\\n'
            '- Schreibe praezise auf Deutsch.\\n'
            '- Erfinde keine Fakten, nutze nur Eingabedaten.\\n'
            '- Wenn Daten fehlen, markiere es als "Unbekannt".\\n'
            '- Formuliere umsetzbar fuer Entwicklerteams.\\n\\n'
            'Projekt: ' + project_title + '\\n'
            + repo_line + '\\n\\n'
            + 'Projektdaten (JSON):\\n'
            + snapshot_json
        )

    def _build_knowledge_document(self, project_id, project_title, github, generated_at, model, ai_text):
        repo_line = github.get('url') if isinstance(github, dict) else ''
        header = [
            '# Projektwissen KI',
            '',
            '- Projekt-ID: ' + project_id,
            '- Projekt: ' + project_title,
            '- Repository: ' + (repo_line or 'nicht verknuepft'),
            '- Generiert am: ' + generated_at,
            '- Modell: ' + model,
            ''
        ]
        text = ai_text
        if isinstance(text, tuple):
            text = text[0] if text else ''
        if not isinstance(text, str):
            text = str(text or '')
        return '\\n'.join(header) + '\\n' + text.strip() + '\\n'

    def _call_ollama(self, model, prompt, **kwargs):
        instance = self._ollama_instance()
        with OLLAMA_ACTIVE_LOCK:
            OLLAMA_ACTIVE_REQUESTS[instance] = OLLAMA_ACTIVE_REQUESTS.get(instance, 0) + 1
        try:
            with self._session_ai_activity():
                return self._generate_ollama(model, prompt, **kwargs)
        finally:
            with OLLAMA_ACTIVE_LOCK:
                OLLAMA_ACTIVE_REQUESTS[instance] = max(0, OLLAMA_ACTIVE_REQUESTS.get(instance, 0) - 1)

    def _generate_ollama(self, model, prompt, temperature=0.2, max_tokens=1400, response_format=None, require_complete=False, on_chunk=None,
                         num_ctx=None, predict_cap=6000, timeout=180):
        payload = {
            'model': model,
            'prompt': prompt,
            'stream': True,
            'options': {
                'temperature': max(0.0, min(1.0, float(temperature))),
                'num_predict': max(200, min(predict_cap, int(max_tokens)))
            }
        }
        if response_format:
            payload['format'] = response_format
        if require_complete:
            payload['truncate'] = False
            payload['options']['num_ctx'] = num_ctx or 8192
            payload['think'] = False
        data = json.dumps(payload).encode('utf-8')
        errors = []
        for base_url in self._ollama_base_urls():
            emitted = False
            endpoint = base_url + '/api/generate'
            request = urllib.request.Request(
                endpoint,
                data=data,
                method='POST',
                headers={'Content-Type': 'application/json'}
            )
            try:
                with urllib.request.urlopen(request, timeout=timeout) as response:
                    chunks = []
                    collected = []
                    completed = False
                    for raw_line in response:
                        line = raw_line.decode('utf-8', errors='ignore').strip()
                        if not line:
                            continue
                        try:
                            piece = json.loads(line)
                        except Exception:
                            continue
                        text = str(piece.get('response') or '')
                        if text:
                            chunks.append(text)
                            collected.append(text)
                            if on_chunk:
                                on_chunk(text)
                                emitted = True
                        if piece.get('done'):
                            if require_complete and piece.get('done_reason') == 'length':
                                raise RuntimeError('Die Ollama-Antwort wurde abgeschnitten.')
                            completed = True
                            break
                    text = ''.join(collected).strip()
                    if require_complete and not completed:
                        raise RuntimeError('Die Ollama-Antwort wurde vorzeitig beendet.')
                    if text:
                        return text, chunks
                    errors.append(base_url + ': keine Antwort')
            except urllib.error.HTTPError as exc:
                details = exc.read().decode('utf-8', errors='ignore')
                errors.append(base_url + ': HTTP ' + str(exc.code) + ' ' + details)
            except (BrokenPipeError, ConnectionResetError):
                raise
            except Exception as exc:
                if emitted:
                    raise RuntimeError(str(exc)) from exc
                errors.append(base_url + ': ' + str(exc))
        raise RuntimeError('Ollama nicht erreichbar. Gepruefte Instanzen: ' + '; '.join(errors))

    def _ollama_instance(self):
        headers = getattr(self, 'headers', None)
        instance = str(headers.get(OLLAMA_INSTANCE_HEADER, '') if headers else '').strip().lower()
        return instance if instance in OLLAMA_INSTANCE_IDS else 'local'

    def _ollama_base_urls(self):
        instance = self._ollama_instance()
        urls = ollama_instance_urls(instance)
        if not urls:
            raise RuntimeError('Keine Ollama-Instanz fuer "' + instance + '" konfiguriert.')
        return urls

    def _ollama_instances_status(self):
        def probe(instance):
            urls = ollama_instance_urls(instance)
            with OLLAMA_ACTIVE_LOCK:
                active = OLLAMA_ACTIVE_REQUESTS.get(instance, 0)
            status = {'id': instance, 'urls': list(urls), 'activeRequests': active, 'busy': active > 0,
                      'reachable': False, 'loadedModels': [], 'error': ''}
            errors = []
            for base_url in urls:
                try:
                    with urllib.request.urlopen(urllib.request.Request(base_url + '/api/ps', method='GET'), timeout=4) as response:
                        body = json.loads(response.read().decode('utf-8'))
                    status['reachable'] = True
                    status['baseUrl'] = base_url
                    status['loadedModels'] = [str(item.get('name') or item.get('model') or '')
                                              for item in body.get('models', []) if isinstance(item, dict)]
                    return status
                except Exception as exc:
                    errors.append(base_url + ': ' + str(exc))
            status['error'] = '; '.join(errors) or 'nicht konfiguriert'
            return status

        configuration = tuple((instance, tuple(ollama_instance_urls(instance))) for instance in OLLAMA_INSTANCE_IDS)
        with OLLAMA_STATUS_LOCK:
            if (OLLAMA_STATUS_CACHE.get('configuration') != configuration
                    or time.monotonic() - OLLAMA_STATUS_CACHE.get('time', -float('inf')) >= 3):
                with ThreadPoolExecutor(max_workers=len(OLLAMA_INSTANCE_IDS)) as executor:
                    instances = list(executor.map(probe, OLLAMA_INSTANCE_IDS))
                OLLAMA_STATUS_CACHE.update(configuration=configuration, time=time.monotonic(), instances=instances)
            instances = [dict(instance) for instance in OLLAMA_STATUS_CACHE['instances']]
        with OLLAMA_ACTIVE_LOCK:
            for instance in instances:
                instance['activeRequests'] = OLLAMA_ACTIVE_REQUESTS.get(instance['id'], 0)
                instance['busy'] = instance['activeRequests'] > 0
        return {'instances': instances}

    def _check_ai_health(self):
        errors = []
        try:
            base_urls = self._ollama_base_urls()
        except RuntimeError as exc:
            return {'status': 'error', 'ollamaBaseUrls': [], 'error': str(exc)}
        for base_url in base_urls:
            endpoint = base_url + '/api/tags'
            request = urllib.request.Request(endpoint, method='GET')
            try:
                with urllib.request.urlopen(request, timeout=8) as response:
                    body = json.loads(response.read().decode('utf-8'))
                return {
                    'status': 'ok',
                    'ollamaBaseUrl': base_url,
                    'ollamaBaseUrls': list(base_urls),
                    'models': body.get('models', [])
                }
            except Exception as exc:
                errors.append(base_url + ': ' + str(exc))
        return {
            'status': 'error',
            'ollamaBaseUrls': list(base_urls),
            'error': '; '.join(errors)
        }

    def _safe_file_name(self, value):
        safe = re.sub(r'[^A-Za-z0-9._-]+', '-', value or '').strip('-')
        if not safe:
            safe = 'project'
        return safe[:80]

    def _request_origin(self):
        return str(self.headers.get('Origin', '') or '').strip().rstrip('/')

    def _is_allowed_origin(self, origin):
        if not origin:
            return True
        if origin in TRUSTED_ORIGINS:
            return True
        try:
            parsed = urlparse(origin)
            request_host = str(self.headers.get('Host', '') or '').strip().lower()
            return parsed.scheme in ('http', 'https') and parsed.netloc.lower() == request_host
        except Exception:
            return False

    def _is_request_origin_allowed(self):
        return self._is_allowed_origin(self._request_origin())

    @contextmanager
    def _auth_connection(self):
        connection = open_db_connection()
        try:
            connection.execute('CREATE TABLE IF NOT EXISTS auth_sessions (token TEXT PRIMARY KEY, employee_id TEXT, password_tag TEXT, expires REAL, remember INTEGER)')
            connection.execute('''CREATE TABLE IF NOT EXISTS auth_session_details (
                token TEXT PRIMARY KEY, id TEXT NOT NULL, ip TEXT NOT NULL, user_agent TEXT NOT NULL,
                created REAL NOT NULL, last_seen REAL NOT NULL)''')
            connection.execute('''CREATE TABLE IF NOT EXISTS auth_session_clients (
                token TEXT NOT NULL, client_id TEXT NOT NULL, sequence INTEGER NOT NULL,
                ai_active INTEGER NOT NULL, last_seen REAL NOT NULL, PRIMARY KEY (token, client_id))''')
            connection.execute('''CREATE TABLE IF NOT EXISTS auth_session_sync_requests (
                token TEXT NOT NULL, client_id TEXT NOT NULL, request_id TEXT NOT NULL,
                created REAL NOT NULL, PRIMARY KEY (token, client_id))''')
            yield connection
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    def _session_token(self):
        value = self._session_cookie_value()
        return hashlib.sha256(value.encode()).hexdigest()

    def _session_cookie_value(self):
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get('Cookie', ''))
            return cookie[AUTH_COOKIE].value if AUTH_COOKIE in cookie else ''
        except Exception:
            return ''

    def _auth_cookie_header(self, token, remember):
        value = AUTH_COOKIE + '=' + token + '; Path=/; HttpOnly; SameSite=Lax'
        if remember:
            value += '; Max-Age=' + str(SESSION_REMEMBER_SECONDS)
        if self.headers.get('X-Forwarded-Proto', '').lower() == 'https':
            value += '; Secure'
        return value

    def _prune_auth_sessions(self, connection, employee_id, current_token):
        excess = connection.execute('''SELECT s.token FROM auth_sessions s
            LEFT JOIN auth_session_details d ON d.token=s.token
            WHERE s.employee_id=?
            ORDER BY CASE WHEN s.token=? THEN 0 ELSE 1 END,
                COALESCE(d.last_seen, 0) DESC, COALESCE(d.created, 0) DESC, s.token
            LIMIT -1 OFFSET ?''',
            (employee_id, current_token, MAX_AUTH_SESSIONS_PER_EMPLOYEE)).fetchall()
        for (token,) in excess:
            connection.execute('DELETE FROM auth_sessions WHERE token=?', (token,))
            connection.execute('DELETE FROM auth_session_details WHERE token=?', (token,))
            connection.execute('DELETE FROM auth_session_clients WHERE token=?', (token,))

    def _auth_employees(self, connection):
        row = connection.execute('SELECT value FROM kv_store WHERE key = ?', ('pd_employees',)).fetchone()
        return json.loads(row[0]) if row else []

    def _get_auth_session(self):
        token = self._session_token()
        now = time.time()
        with self._auth_connection() as connection:
            row = connection.execute('SELECT employee_id, remember, password_tag FROM auth_sessions WHERE token = ? AND expires > ?', (token, now)).fetchone()
            if row:
                for employee in self._auth_employees(connection):
                    login = employee.get('auth', {}).get('login', {})
                    tag = hashlib.sha256(str(login.get('passwordHash', '')).encode()).hexdigest()
                    if str(employee.get('id')) == row[0] and login.get('enabled') and hmac.compare_digest(tag, row[2]):
                        if row[1]:
                            connection.execute('UPDATE auth_sessions SET expires=? WHERE token=?',
                                               (now + SESSION_REMEMBER_SECONDS, token))
                            self._auth_cookie = self._auth_cookie_header(self._session_cookie_value(), True)
                        self._touch_auth_session(connection, token, now)
                        return row
        return None

    def _client_ip(self):
        address = ipaddress.ip_address(self.client_address[0])
        # Only the local reverse proxy may supply a client address; nginx appends the actual peer on the right.
        if address.is_loopback:
            forwarded = self.headers.get('X-Forwarded-For', '').split(',')[-1].strip()
            try:
                address = ipaddress.ip_address(forwarded)
            except ValueError:
                return ''
            if address.is_loopback or address.is_unspecified:
                return ''
        return str(address)

    def _touch_auth_session(self, connection, token, now):
        connection.execute('''INSERT INTO auth_session_details VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(token) DO UPDATE SET ip=excluded.ip, user_agent=excluded.user_agent,
            last_seen=excluded.last_seen WHERE auth_session_details.last_seen < excluded.last_seen - 15''',
            (token, uuid.uuid4().hex, self._client_ip(), self.headers.get('User-Agent', '')[:512], now, now))

    @contextmanager
    def _session_ai_activity(self):
        token = self._session_token() if getattr(self, '_verified_session', None) else ''
        if token:
            with AUTH_LOCK:
                SESSION_AI_REQUESTS[token] = SESSION_AI_REQUESTS.get(token, 0) + 1
        try:
            yield
        finally:
            if token:
                with AUTH_LOCK:
                    remaining = SESSION_AI_REQUESTS[token] - 1
                    if remaining:
                        SESSION_AI_REQUESTS[token] = remaining
                    else:
                        del SESSION_AI_REQUESTS[token]

    def _send_sessions(self, sync_request_id=None):
        now = time.time()
        with self._auth_connection() as connection:
            connection.execute('DELETE FROM auth_sessions WHERE expires <= ?', (now,))
            self._prune_auth_sessions(connection, self._verified_session[0], self._session_token())
            connection.execute('DELETE FROM auth_session_details WHERE token NOT IN (SELECT token FROM auth_sessions)')
            connection.execute('DELETE FROM auth_session_clients WHERE last_seen < ? OR token NOT IN (SELECT token FROM auth_sessions)',
                               (now - SESSION_ONLINE_SECONDS,))
            connection.execute('''INSERT OR IGNORE INTO auth_session_details
                SELECT token, lower(hex(randomblob(16))), '', '', expires - CASE WHEN remember THEN 2592000 ELSE 28800 END, 0
                FROM auth_sessions WHERE employee_id=?''', (self._verified_session[0],))
            rows = connection.execute('''SELECT s.token, d.id, d.ip, d.user_agent, d.created, d.last_seen, s.expires,
                EXISTS (SELECT 1 FROM auth_session_clients c WHERE c.token=s.token AND c.ai_active=1 AND c.last_seen>=?)
                FROM auth_sessions s JOIN auth_session_details d ON d.token=s.token
                WHERE s.employee_id=? AND s.password_tag=? ORDER BY d.last_seen DESC''',
                (now - SESSION_ONLINE_SECONDS, self._verified_session[0], self._verified_session[2])).fetchall()
        with AUTH_LOCK:
            active = dict(SESSION_AI_REQUESTS)
            jobs = list(SESSION_COPILOT_JOBS.items())
        for job_id, token in jobs:
            with AUTH_LOCK:
                if SESSION_COPILOT_JOBS.get(job_id) != token:
                    continue
                if dev_copilot.poll(job_id).get('status') in ('starting', 'running'):
                    active[token] = active.get(token, 0) + 1
                else:
                    SESSION_COPILOT_JOBS.pop(job_id, None)

        def iso(stamp):
            return datetime.fromtimestamp(stamp, timezone.utc).isoformat().replace('+00:00', 'Z') if stamp else None

        def display_ip(value):
            try:
                address = ipaddress.ip_address(value)
            except (TypeError, ValueError):
                return None
            return None if address.is_loopback or address.is_unspecified else str(address)

        payload = {'sessions': [{
            'id': public_id, 'current': token == self._session_token(), 'ip': display_ip(ip),
            'userAgent': ua, 'createdAt': iso(created), 'lastSeenAt': iso(seen), 'expiresAt': iso(expires),
            'online': now - seen <= SESSION_ONLINE_SECONDS or bool(active.get(token)) or bool(client_ai),
            'aiActive': bool(active.get(token)) or bool(client_ai)
        } for token, public_id, ip, ua, created, seen, expires, client_ai in rows]}
        if sync_request_id:
            payload['syncRequestId'] = sync_request_id
        self._send_json(payload)

    def _handle_session_presence(self):
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': error}, status=400)
            return
        client_id, sequence = payload.get('clientId'), payload.get('sequence')
        if (not isinstance(client_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,80}', client_id)
                or not isinstance(sequence, int) or isinstance(sequence, bool) or not 1 <= sequence <= 2 ** 53 - 1
                or not isinstance(payload.get('aiActive'), bool)
                or not isinstance(payload.get('requestSync', False), bool)):
            self._send_json({'error': 'Ungueltige Sitzungsaktivitaet.'}, status=400)
            return
        now = time.time()
        with self._auth_connection() as connection:
            connection.execute('''INSERT INTO auth_session_clients VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(token, client_id) DO UPDATE SET sequence=excluded.sequence,
                ai_active=excluded.ai_active, last_seen=excluded.last_seen
                WHERE auth_session_clients.sequence < excluded.sequence''',
                (self._session_token(), client_id, sequence, int(payload['aiActive']), now))
            connection.execute('DELETE FROM auth_session_sync_requests WHERE created < ?', (now - SESSION_ONLINE_SECONDS,))
            if payload.get('requestSync'):
                connection.execute('''INSERT OR REPLACE INTO auth_session_sync_requests
                    SELECT c.token, c.client_id, ?, ? FROM auth_session_clients c
                    JOIN auth_sessions s ON s.token=c.token
                    WHERE s.employee_id=? AND s.password_tag=? AND s.expires>? AND c.last_seen>=?''',
                    (uuid.uuid4().hex, now, self._verified_session[0], self._verified_session[2],
                     now, now - SESSION_ONLINE_SECONDS))
            sync_request = connection.execute('''SELECT request_id FROM auth_session_sync_requests
                WHERE token=? AND client_id=?''', (self._session_token(), client_id)).fetchone()
        self._send_sessions(sync_request[0] if sync_request else None)

    def _session_employee_name(self):
        session = getattr(self, '_verified_session', None)
        if not session:
            return ''
        with self._auth_connection() as connection:
            for employee in self._auth_employees(connection):
                if str(employee.get('id')) == session[0]:
                    login = employee.get('auth', {}).get('login', {})
                    return str(employee.get('name') or login.get('username') or '')[:120]
        return ''

    def _require_admin(self):
        session = getattr(self, '_verified_session', None)
        if session:
            with self._auth_connection() as connection:
                for employee in self._auth_employees(connection):
                    if str(employee.get('id')) == session[0] and employee.get('auth', {}).get('accessLevel') == 'admin':
                        return True
        self._send_json({'error': 'Nur Administratoren duerfen diese Aktion ausfuehren.'}, status=403)
        return False

    def _handle_system_update(self, apply):
        if not self._require_admin():
            return
        run_id = self.headers.get('X-Update-Run-Id', '') if apply else ''
        if run_id and not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', run_id):
            self._send_json({'error': 'Ungueltige Update-Kennung.'}, status=400)
            return
        if not UPDATE_LOCK.acquire(blocking=False):
            self._send_json({'error': 'Es laeuft bereits ein Update.'}, status=409)
            return
        restart = False
        try:
            if apply:
                _update_progress('running', 0, 'Update wird gestartet.', run_id or uuid.uuid4().hex)
                result, restart = apply_update()
                payload = {'update': result, 'version': get_version_info(), 'progress': _update_progress_snapshot()}
                status = 200 if result['ok'] else 500
            else:
                payload, status = {'check': check_for_update(), 'version': get_version_info()}, 200
        except (RuntimeError, OSError, subprocess.SubprocessError) as exc:
            payload, status = {'error': 'Pruefung fehlgeschlagen: ' + str(exc)}, 502
        finally:
            UPDATE_LOCK.release()
        self._send_json(payload, status=status)
        if restart:
            _restart_server_later()

    def _require_session(self, path):
        if not path.startswith('/api/') or path == '/api/health':
            return True
        self._verified_session = self._get_auth_session()
        if self._verified_session:
            return True
        self._send_json({'error': 'Anmeldung erforderlich.', 'authRequired': True}, status=401)
        return False

    def _verify_login_password(self, password, stored):
        encoded = password.encode('utf-8')
        sha = hashlib.sha256(encoded).hexdigest()
        fallback = 0
        utf16 = password.encode('utf-16-le')
        for offset in range(0, len(utf16), 2):
            fallback = (31 * fallback + int.from_bytes(utf16[offset:offset + 2], 'little')) & 0xffffffff
        candidates = [sha, 'fallback:' + str(fallback)]
        try:
            if stored.startswith('pbkdf2$'):
                scheme, iterations, salt, expected = stored.split('$')
                count = int(iterations)
                if not 10000 <= count <= 2000000:
                    return False
                actual = hashlib.pbkdf2_hmac('sha256', encoded, bytes.fromhex(salt), count, dklen=32).hex()
                return hmac.compare_digest(actual, expected)
            hashes = stored.split('$')[1:] if stored.startswith('compat$') else [stored]
            return any(hmac.compare_digest(candidate, expected) for candidate in candidates for expected in hashes if expected)
        except (ValueError, TypeError):
            return False

    def _handle_login(self):
        payload, error = self._read_json_payload()
        if error:
            self._send_json({'error': 'Ungueltige Anmeldung.'}, status=400)
            return
        address = self.client_address[0]
        now = time.time()
        with AUTH_LOCK:
            attempts = [stamp for stamp in AUTH_ATTEMPTS.get(address, []) if now - stamp < 300]
            AUTH_ATTEMPTS[address] = attempts
            if len(attempts) >= 20:
                self._send_json({'error': 'Zu viele Anmeldeversuche. Bitte spaeter erneut versuchen.'}, status=429)
                return
            attempts.append(now)
        username = re.sub(r'[^a-z0-9]+', '.', str(payload.get('username', '')).strip().lower()).strip('.')
        with self._auth_connection() as connection:
            for employee in self._auth_employees(connection):
                login = employee.get('auth', {}).get('login', {})
                stored = str(login.get('passwordHash', ''))
                if not username or not login.get('enabled') or login.get('username') != username:
                    continue
                if not self._verify_login_password(str(payload.get('password', '')), stored):
                    break
                remember = payload.get('remember') is True
                lifetime = SESSION_REMEMBER_SECONDS if remember else SESSION_DEFAULT_SECONDS
                token = secrets.token_urlsafe(32)
                connection.execute('DELETE FROM auth_sessions WHERE expires <= ?', (now,))
                connection.execute('DELETE FROM auth_session_details WHERE token NOT IN (SELECT token FROM auth_sessions)')
                connection.execute('INSERT INTO auth_sessions VALUES (?, ?, ?, ?, ?)', (
                    hashlib.sha256(token.encode()).hexdigest(), str(employee['id']),
                    hashlib.sha256(stored.encode()).hexdigest(), now + lifetime, int(remember)))
                token_hash = hashlib.sha256(token.encode()).hexdigest()
                self._touch_auth_session(connection, token_hash, now)
                self._prune_auth_sessions(connection, str(employee['id']), token_hash)
                self._auth_cookie = self._auth_cookie_header(token, remember)
                connection.commit()
                with AUTH_LOCK:
                    AUTH_ATTEMPTS.pop(address, None)
                self._send_json({'ok': True, 'employeeId': str(employee['id']), 'remember': remember})
                return
        self._send_json({'error': 'Benutzername oder Passwort ist nicht korrekt.'}, status=401)

    def _apply_cors_headers(self):
        origin = self._request_origin()
        if not origin:
            return
        if self._is_allowed_origin(origin):
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Access-Control-Expose-Headers', 'X-PD-KV-Patch, ETag')
            self.send_header('Vary', 'Origin')

    def _apply_security_headers(self):
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('X-PD-KV-Patch', '1')

    def _read_all(self):
        conn = open_db_connection(DB_PATH)
        rows = conn.execute('SELECT key, value FROM kv_store ORDER BY key').fetchall()
        conn.close()
        return {key: value for key, value in rows}

    def _send_kv_value(self, parsed):
        params = parse_qs(parsed.query or '', keep_blank_values=True)
        key = str((params.get('key') or [''])[0] or '')
        if not key:
            self._send_json({'error': 'Missing key'}, status=400)
            return

        conn = open_db_connection(DB_PATH)
        try:
            row = conn.execute(
                'SELECT value, updatedAt FROM kv_store WHERE key = ?',
                (key,)
            ).fetchone()
        finally:
            conn.close()

        self._send_json({
            'key': key,
            'exists': row is not None,
            'value': row[0] if row is not None else None,
            'updatedAt': row[1] if row is not None else None
        })

    def _send_kv_snapshot(self):
        global KV_SNAPSHOT_METADATA

        accepts_gzip = 'gzip' in str(self.headers.get('Accept-Encoding', '') or '').lower()
        requested_etag = str(self.headers.get('If-None-Match', '') or '').strip()
        payload_file = None
        with KV_SNAPSHOT_LOCK:
            if KV_SNAPSHOT_METADATA is None:
                KV_SNAPSHOT_METADATA = self._build_kv_snapshot_files()
            snapshot = KV_SNAPSHOT_METADATA
            if requested_etag != snapshot['etag']:
                path = snapshot['gzipPath'] if accepts_gzip else snapshot['path']
                size = snapshot['gzipSize'] if accepts_gzip else snapshot['size']
                try:
                    payload_file = open(path, 'rb')
                except OSError:
                    KV_SNAPSHOT_METADATA = None

        if requested_etag == snapshot['etag']:
            self.send_response(304)
            self.send_header('ETag', snapshot['etag'])
            self.send_header('Cache-Control', 'no-cache')
            self._apply_cors_headers()
            self._apply_security_headers()
            self.end_headers()
            return

        if payload_file is None:
            self._send_json({'error': 'Snapshot konnte nicht geladen werden.'}, status=503)
            return

        self.send_response(200)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(size))
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('ETag', snapshot['etag'])
        self.send_header('Vary', 'Accept-Encoding, Origin')
        if accepts_gzip:
            self.send_header('Content-Encoding', 'gzip')
        self._apply_cors_headers()
        self._apply_security_headers()
        self.end_headers()
        try:
            while True:
                chunk = payload_file.read(KV_STREAM_CHUNK_SIZE)
                if not chunk:
                    break
                self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError):
            return
        finally:
            payload_file.close()

    def _build_kv_snapshot_files(self):
        directory = os.path.dirname(KV_SNAPSHOT_PATH)
        os.makedirs(directory, exist_ok=True)
        raw_descriptor, raw_temp_path = tempfile.mkstemp(prefix='.kv-snapshot.', suffix='.json.tmp', dir=directory)
        gzip_descriptor, gzip_temp_path = tempfile.mkstemp(prefix='.kv-snapshot.', suffix='.json.gz.tmp', dir=directory)
        conn = None

        try:
            conn = open_db_connection(DB_PATH)
            cursor = conn.execute('SELECT key, value FROM kv_store ORDER BY key')
            with os.fdopen(raw_descriptor, 'wb') as raw_file, os.fdopen(gzip_descriptor, 'wb') as gzip_file:
                with gzip.GzipFile(fileobj=gzip_file, mode='wb', compresslevel=5, mtime=0) as compressed_file:
                    first = True
                    opening = b'{'
                    raw_file.write(opening)
                    compressed_file.write(opening)
                    for key, value in cursor:
                        prefix = b'' if first else b','
                        entry = prefix + json.dumps(str(key), ensure_ascii=False).encode('utf-8') + b':' + json.dumps(str(value), ensure_ascii=False).encode('utf-8')
                        raw_file.write(entry)
                        compressed_file.write(entry)
                        first = False
                    closing = b'}'
                    raw_file.write(closing)
                    compressed_file.write(closing)
                raw_file.flush()
                gzip_file.flush()
                os.fsync(raw_file.fileno())
                os.fsync(gzip_file.fileno())

            os.replace(raw_temp_path, KV_SNAPSHOT_PATH)
            os.replace(gzip_temp_path, KV_SNAPSHOT_GZIP_PATH)
            _fsync_directory(directory)
            return {
                'path': KV_SNAPSHOT_PATH,
                'gzipPath': KV_SNAPSHOT_GZIP_PATH,
                'size': os.path.getsize(KV_SNAPSHOT_PATH),
                'gzipSize': os.path.getsize(KV_SNAPSHOT_GZIP_PATH),
                'etag': '"kv-' + str(KV_SNAPSHOT_REVISION) + '-' + uuid.uuid4().hex + '"'
            }
        except Exception:
            for temp_path in (raw_temp_path, gzip_temp_path):
                try:
                    os.unlink(temp_path)
                except OSError:
                    pass
            raise
        finally:
            if conn is not None:
                conn.close()

    def _invalidate_kv_snapshot(self):
        global KV_SNAPSHOT_METADATA, KV_SNAPSHOT_REVISION
        with KV_SNAPSHOT_LOCK:
            KV_SNAPSHOT_REVISION += 1
            KV_SNAPSHOT_METADATA = None

    def _authorize_employee_write(self, previous, proposed):
        def employees(value):
            try:
                data = json.loads(value)
            except (TypeError, ValueError):
                raise PermissionError('Ungueltige Mitarbeiterdaten.')
            if not isinstance(data, list):
                raise PermissionError('Ungueltige Mitarbeiterdaten.')
            result = {}
            for item in data:
                if not isinstance(item, dict) or not item.get('id') or str(item['id']) in result:
                    raise PermissionError('Ungueltige Mitarbeiterdaten.')
                result[str(item['id'])] = item
            return result

        before = employees(previous)
        session = getattr(self, '_verified_session', None)
        actor_id = str(session[0]) if session else ''
        actor = before.get(actor_id) or {}
        actor_auth = actor.get('auth') or {}
        actor_login = actor_auth.get('login') or {}
        password_tag = hashlib.sha256(str(actor_login.get('passwordHash', '')).encode()).hexdigest()
        if not session or not actor_login.get('enabled') or not hmac.compare_digest(password_tag, session[2]):
            raise PermissionError('Anmeldung nicht mehr gueltig.')
        if actor_auth.get('accessLevel') == 'admin':
            return
        after = employees(proposed)
        if before.keys() != after.keys():
            raise PermissionError('Nur Administratoren duerfen Mitarbeiter anlegen oder entfernen.')

        def auth_fields(employee, own):
            auth = employee.get('auth') or {}
            if not isinstance(auth, dict):
                raise PermissionError('Ungueltige Mitarbeiterdaten.')
            auth = dict(auth)
            login = auth.get('login') or {}
            if not isinstance(login, dict):
                raise PermissionError('Ungueltige Mitarbeiterdaten.')
            login = dict(login)
            if own:
                login.pop('username', None)
                login.pop('passwordHash', None)
            auth['login'] = login
            return auth

        for employee_id, previous_employee in before.items():
            proposed_employee = after[employee_id]
            own = employee_id == actor_id
            if auth_fields(previous_employee, own) != auth_fields(proposed_employee, own):
                raise PermissionError('Keine Berechtigung fuer diese Anmeldedaten oder Rolle.')
            if not own:
                old_github = previous_employee.get('github') or {}
                new_github = proposed_employee.get('github') or {}
                if (not isinstance(old_github, dict) or not isinstance(new_github, dict)
                        or old_github.get('privateAccessToken') != new_github.get('privateAccessToken')
                        or previous_employee.get('aiKeys') != proposed_employee.get('aiKeys')):
                    raise PermissionError('Keine Berechtigung fuer fremde Zugangsdaten.')

    def _write_value(self, key, value, base_value=None, check_base=False, patch=None):
        with STORAGE_LOCK:
            conn = open_db_connection(DB_PATH)
            try:
                conn.execute('BEGIN IMMEDIATE')
                if check_base:
                    row = conn.execute('SELECT value FROM kv_store WHERE key = ?', (key,)).fetchone()
                    current = row[0] if row else None
                    value = (_apply_storage_patch(current, patch) if patch is not None else
                             _merge_storage_text(base_value, value, current, latest_wins=True))
                    if key == 'pd_employees':
                        self._authorize_employee_write(row[0] if row else None, value)
                    if key == 'pd_tasks' and value is not None:
                        previous_owners = _commit_import_owners(row[0] if row else None)
                        for commit, owners in _commit_import_owners(value).items():
                            if len(owners) > 1 and not owners.issubset(previous_owners.get(commit, set())):
                                raise StorageConflict('Ein GitHub-Commit wurde inzwischen bereits als Aufgabe dokumentiert. Bitte Aufgaben neu laden.')
                if value is None:
                    conn.execute('DELETE FROM kv_store WHERE key = ?', (key,))
                else:
                    conn.execute(
                        'INSERT OR REPLACE INTO kv_store(key, value, updatedAt) VALUES (?, ?, ?)',
                        (key, str(value), utc_now_iso_z())
                    )
                _commit_durably(conn)
            finally:
                conn.close()
        self._invalidate_kv_snapshot()
        schedule_full_backup()
        return value

    def _clear_all_values(self):
        with STORAGE_LOCK:
            conn = open_db_connection(DB_PATH)
            try:
                conn.execute('BEGIN IMMEDIATE')
                row = conn.execute('SELECT value FROM kv_store WHERE key = ?', ('pd_employees',)).fetchone()
                self._authorize_employee_write(row[0] if row else None, '[]')
                conn.execute('DELETE FROM kv_store')
                _commit_durably(conn)
            finally:
                conn.close()
        self._invalidate_kv_snapshot()
        schedule_full_backup()

    def _send_json(self, data, status=200):
        payload = json.dumps(data).encode('utf-8')
        try:
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(payload)))
            self.send_header('Cache-Control', 'no-store')
            if getattr(self, '_auth_cookie', ''):
                self.send_header('Set-Cookie', self._auth_cookie)
            self._apply_cors_headers()
            self._apply_security_headers()
            self.end_headers()
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            # Client connection closed before the response was fully written.
            return

    def _serve_static(self, path):
        if path in ('', '/'):
            path = '/app.html'
        parts = path.lstrip('/').split('/')
        if any(part.startswith('.') for part in parts) or parts[0] == 'data':
            self._send_json({'error': 'Forbidden'}, status=403)
            return
        root = os.path.realpath(ROOT)
        full_path = os.path.realpath(os.path.join(root, *parts))
        relative = os.path.relpath(full_path, root).split(os.sep)
        if (os.path.commonpath([root, full_path]) != root
                or any(part.startswith('.') for part in relative)
                or relative[0] == 'data'
                or full_path.endswith(('.py', '.sqlite', '.sqlite-wal', '.sqlite-shm'))):
            self._send_json({'error': 'Forbidden'}, status=403)
            return

        if not os.path.exists(full_path) or os.path.isdir(full_path):
            self.send_response(404)
            self.end_headers()
            return

        with open(full_path, 'rb') as handle:
            content = handle.read()

        self.send_response(200)
        self.send_header('Content-Type', self._mime_type(full_path))
        self.send_header('Content-Length', str(len(content)))
        if full_path.endswith(('.html', '.js', '.css')):
            self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
            self.send_header('Pragma', 'no-cache')
            self.send_header('Expires', '0')
        self._apply_security_headers()
        self.end_headers()
        self.wfile.write(content)

    def _mime_type(self, path):
        ext = os.path.splitext(path)[1].lower()
        return {
            '.html': 'text/html; charset=utf-8',
            '.js': 'application/javascript; charset=utf-8',
            '.css': 'text/css; charset=utf-8',
            '.json': 'application/json; charset=utf-8',
            '.md': 'text/markdown; charset=utf-8',
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.svg': 'image/svg+xml',
            '.ico': 'image/x-icon',
        }.get(ext, 'application/octet-stream')


class DashboardHTTPServer(ThreadingHTTPServer):
    request_queue_size = 128
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        exc = sys.exc_info()[1]
        if isinstance(exc, (ConnectionResetError, BrokenPipeError, OSError)):
            return
        super().handle_error(request, client_address)


def run_hosting_monitor():
    while True:
        try:
            hosting_monitor.run_checks(open_db_connection, utc_now_iso_z)
        except (sqlite3.Error, ValueError, OSError, TypeError) as exc:
            print('[Hosting] Überwachung fehlgeschlagen: ' + str(exc), flush=True)
        time.sleep(hosting_monitor.INTERVAL_SECONDS)


def run_hosting_dns():
    while True:
        try:
            hosting_dns.run_discovery(open_db_connection, utc_now_iso_z)
        except (sqlite3.Error, ValueError, OSError, TypeError) as exc:
            print('[Hosting] DNS-Ermittlung fehlgeschlagen: ' + str(exc), flush=True)
        time.sleep(60)


def run_voice_cleanup():
    while True:
        try:
            voice_inbox.cleanup(connect_sqlite, VOICE_DB_PATH)
        except (sqlite3.Error, OSError) as exc:
            print('[Voice] Aufbewahrungsbereinigung fehlgeschlagen: ' + str(exc), flush=True)
        time.sleep(3600)


if __name__ == '__main__':
    init_db()
    voice_inbox.cleanup_scratch()
    voice_inbox.recover(connect_sqlite, VOICE_DB_PATH)
    voice_inbox.cleanup(connect_sqlite, VOICE_DB_PATH)
    # Leftovers of runs interrupted by a crash; every Copilot run creates its own scratch directory.
    shutil.rmtree(DEV_SCRATCH_DIR, ignore_errors=True)
    httpd = DashboardHTTPServer((HOST, PORT), StorageHandler)
    threading.Thread(target=run_hosting_monitor, daemon=True, name='hosting-monitor').start()
    threading.Thread(target=run_hosting_dns, daemon=True, name='hosting-dns').start()
    threading.Thread(target=run_voice_cleanup, daemon=True, name='voice-cleanup').start()
    print(f'Storage server listening on http://{HOST}:{PORT}')
    # SIGTERM (e.g. systemd stop) otherwise skips atexit, which stops the isolated verification servers.
    signal.signal(signal.SIGTERM, lambda *_args: sys.exit(0))
    try:
        httpd.serve_forever()
    finally:
        dev_live.stop_all()
        dev_runtime.stop_all()
        dev_copilot.stop_all()
