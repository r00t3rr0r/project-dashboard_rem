"""Test database of the verification instance (KI-Entwicklung › Prüfung).

Datasets are stored per session outside the working copy (data/dev-testdata/<session>/): uploaded SQLite files, SQL
dumps, JSON ({table: [rows]}) or CSV files, and generator scripts (written by the AI or the user) that fill the
database quickly with large, related test data. During the preparation of the isolated instance they are imported
into the configured test database of the working copy: SQLite files with mode "replace" become the base before the
setup commands, everything else is merged afterwards. Databases other than SQLite are filled by a user-defined import
command that receives every file as $TESTDATA_FILE. The test database never ends up in a commit (local excludes,
skip-worktree for tracked files).
"""

import csv
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import tempfile
import time
import uuid

MAX_UPLOAD_BYTES = 50 * 1024 * 1024
MAX_DATASETS = 20
MAX_SCRIPT_CHARS = 60000
SCRIPT_TIMEOUT_SECONDS = 600
KINDS = ('sqlite', 'sql', 'json', 'csv', 'script')
MODES = ('replace', 'merge')
ENGINES = ('sqlite', 'command')
SCRIPT_RUNNERS = {'python': ('py', 'python3'), 'node': ('js', 'node'), 'bash': ('sh', 'bash')}
SQLITE_SUFFIXES = ('.sqlite', '.sqlite3', '.db', '.db3')
_SKIP_DIRS = {'.git', 'node_modules', '.venv', 'venv', '__pycache__', '.pd-testdata', 'dist', 'build', '.next'}
_IDENT = re.compile(r'^[A-Za-z_][A-Za-z0-9_]{0,63}$')


# Modules small models use without importing them; `name.` is only counted when `name` is not defined otherwise.
_STDLIB_MODULES = ('os', 'sys', 'json', 'sqlite3', 'hashlib', 'hmac', 'secrets', 'random', 'time', 'datetime', 'uuid', 're',
                   'base64', 'string', 'math', 'shutil', 'csv', 'itertools', 'collections', 'subprocess', 'pathlib', 'textwrap')
_STDLIB_NAMES = {'Path': 'pathlib', 'timedelta': 'datetime', 'timezone': 'datetime', 'date': 'datetime'}


def fix_python_imports(content):
    """Adds missing standard library imports to a Python script. Returns (content, added names)."""
    code = re.sub(r'#.*', '', content)
    imported = set()
    for match in re.finditer(r'^\s*import\s+([^\n#]+)', code, re.M):
        for part in match.group(1).split(','):
            words = part.split()
            if words:
                imported.add(words[-1] if 'as' in words else words[0].split('.')[0])
    from_imports = {}
    for match in re.finditer(r'^\s*from\s+([\w.]+)\s+import\s+\(?([^\n)]+)', code, re.M):
        for part in match.group(2).split(','):
            words = part.split()
            if words:
                imported.add(words[-1])
                from_imports.setdefault(match.group(1), set()).add(words[0])
    defined = set(re.findall(r'^\s*(?:def|class)\s+(\w+)', code, re.M)) | set(re.findall(r'^\s*(\w+)\s*=[^=]', code, re.M))
    lines = []
    for module in _STDLIB_MODULES:
        if module not in imported and module not in defined and re.search(r'(?<![\w.])' + module + r'\.\w', code):
            lines.append('import ' + module)
    for name, module in _STDLIB_NAMES.items():
        if name not in imported and name not in defined and re.search(r'(?<![\w.])' + name + r'\s*\(', code):
            lines.append('from ' + module + ' import ' + name)
    if not lines:
        return content, []
    source = content.split('\n')
    index = 0
    # Shebang, encoding line, module docstring and __future__ imports have to stay first.
    while index < len(source) and (source[index].startswith('#!') or re.match(r'^#.*coding[:=]', source[index])):
        index += 1
    doc = re.match(r'\s*(\'\'\'|""")', '\n'.join(source[index:]))
    if doc:
        rest = '\n'.join(source[index:])
        end = rest.find(doc.group(1), doc.end())
        if end != -1:
            index += rest[:end + 3].count('\n') + 1
    while index < len(source) and re.match(r'^\s*from\s+__future__\s+import', source[index]):
        index += 1
    source[index:index] = lines
    return '\n'.join(source), [line.split()[-1] for line in lines]


def check_python(content):
    """'' when the script compiles, otherwise a short description of the syntax error."""
    try:
        compile(content, 'skript.py', 'exec')
        return ''
    except SyntaxError as exc:
        return 'Syntaxfehler in Zeile ' + str(exc.lineno or '?') + ': ' + str(exc.msg) + (': ' + exc.text.strip()[:160] if exc.text else '')


def prepare_script(content, language):
    """Fixes missing imports of Python scripts; raises TestDataError on syntax errors. Returns (content, notes)."""
    if language != 'python':
        return content, []
    content, added = fix_python_imports(content)
    problem = check_python(content)
    if problem:
        raise TestDataError(problem)
    return content, (['fehlende Importe ergänzt: ' + ', '.join(added)] if added else [])


class TestDataError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _now():
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def _session_dir(root_dir, session_id):
    return os.path.join(root_dir, session_id)


def _manifest_path(root_dir, session_id):
    return os.path.join(_session_dir(root_dir, session_id), 'manifest.json')


def load(root_dir, session_id):
    try:
        with open(_manifest_path(root_dir, session_id), encoding='utf-8') as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        data = {}
    data.setdefault('config', {'target': '', 'engine': 'sqlite', 'command': ''})
    data.setdefault('datasets', [])
    return data


def _save(root_dir, session_id, data):
    folder = _session_dir(root_dir, session_id)
    os.makedirs(folder, exist_ok=True)
    temp = _manifest_path(root_dir, session_id) + '.tmp'
    with open(temp, 'w', encoding='utf-8') as handle:
        json.dump(data, handle, ensure_ascii=False, indent=2)
    os.replace(temp, _manifest_path(root_dir, session_id))


def _clean_name(name, fallback):
    name = os.path.basename(str(name or '').replace('\\', '/')).strip()
    name = re.sub(r'[^\w.\- ]+', '_', name)[:120]
    return name or fallback


def kind_of(name):
    lower = name.lower()
    if lower.endswith(SQLITE_SUFFIXES):
        return 'sqlite'
    for suffix, kind in (('.sql', 'sql'), ('.json', 'json'), ('.csv', 'csv')):
        if lower.endswith(suffix):
            return kind
    raise TestDataError('Unterstützt: SQLite-Datei (.sqlite, .db), SQL-Dump (.sql), JSON ({"tabelle": [zeilen]}) oder CSV.')


def _validate_target(target):
    target = str(target or '').strip().replace('\\', '/')
    while target.startswith('./'):
        target = target[2:]
    if not target:
        return ''
    if target.startswith('/') or '..' in target.split('/') or target.split('/')[0] in ('.git',):
        raise TestDataError('Die Testdatenbank muss ein relativer Pfad im Projekt sein (z. B. data/app.sqlite).')
    return target


def configure(root_dir, session_id, target=None, engine=None, command=None):
    data = load(root_dir, session_id)
    config = data['config']
    if target is not None:
        config['target'] = _validate_target(target)
    if engine is not None:
        if engine not in ENGINES:
            raise TestDataError('Unbekannter Datenbanktyp.')
        config['engine'] = engine
    if command is not None:
        command = str(command or '').strip()
        if len(command) > 2000:
            raise TestDataError('Import-Befehl ist zu lang.')
        config['command'] = command
    _save(root_dir, session_id, data)
    return listing(root_dir, session_id)


def _add(root_dir, session_id, entry, content):
    data = load(root_dir, session_id)
    if len(data['datasets']) >= MAX_DATASETS:
        raise TestDataError('Höchstens ' + str(MAX_DATASETS) + ' Testdatensätze – bitte nicht mehr benötigte entfernen.')
    folder = _session_dir(root_dir, session_id)
    os.makedirs(folder, exist_ok=True)
    entry['id'] = 'td-' + uuid.uuid4().hex[:10]
    entry['file'] = entry['id'] + '-' + entry['name']
    with open(os.path.join(folder, entry['file']), 'wb') as handle:
        handle.write(content)
    entry.update(size=len(content), sha=hashlib.sha256(content).hexdigest(), createdAt=_now())
    data['datasets'].append(entry)
    _save(root_dir, session_id, data)
    return entry


def add_upload(root_dir, session_id, name, content, mode='', table=''):
    name = _clean_name(name, 'testdaten')
    if not content:
        raise TestDataError('Die Datei ist leer.')
    if len(content) > MAX_UPLOAD_BYTES:
        raise TestDataError('Die Datei ist größer als ' + str(MAX_UPLOAD_BYTES // (1024 * 1024)) + ' MB.', status=413)
    kind = kind_of(name)
    if kind == 'sqlite' and not content.startswith(b'SQLite format 3\x00'):
        raise TestDataError('Die Datei ist keine SQLite-Datenbank.')
    if kind in ('sql', 'json', 'csv'):
        try:
            text = content.decode('utf-8-sig')
        except UnicodeDecodeError:
            raise TestDataError('Die Datei muss UTF-8-kodiert sein.')
        if kind == 'json':
            try:
                _unwrap_json(json.loads(text), 'daten')
            except ValueError as exc:
                raise TestDataError('JSON ungültig: ' + str(exc))
    table = str(table or '').strip()
    if kind == 'csv':
        table = table or re.sub(r'\W+', '_', os.path.splitext(name)[0]).strip('_')
        if not _IDENT.match(table):
            raise TestDataError('Ungültiger Tabellenname für die CSV-Datei.')
    # SQLite files and SQL dumps can bring the complete database ("replace") or be merged into it; a dump without
    # CREATE TABLE only holds rows and can never be the complete database.
    complete_possible = kind == 'sqlite' or (kind == 'sql' and re.search(rb'create\s+table', content, re.IGNORECASE))
    entry = {'name': name, 'kind': kind, 'mode': (mode if mode in MODES else 'replace') if complete_possible else 'merge'}
    if kind == 'csv':
        entry['table'] = table
    return _add(root_dir, session_id, entry, content)


def add_script(root_dir, session_id, name, content, language='python', description=''):
    content = str(content or '')
    if language not in SCRIPT_RUNNERS:
        raise TestDataError('Skript-Sprache muss python, node oder bash sein.')
    if not content.strip() or len(content) > MAX_SCRIPT_CHARS:
        raise TestDataError('Generator-Skript fehlt oder ist zu lang.')
    content, _notes = prepare_script(content, language)
    ext = SCRIPT_RUNNERS[language][0]
    name = _clean_name(name, 'generator')
    if not name.endswith('.' + ext):
        name += '.' + ext
    entry = {'name': name, 'kind': 'script', 'mode': 'merge', 'language': language, 'description': str(description or '')[:600]}
    return _add(root_dir, session_id, entry, content.encode('utf-8'))


def remove(root_dir, session_id, dataset_id):
    data = load(root_dir, session_id)
    keep = [item for item in data['datasets'] if item['id'] != dataset_id]
    if len(keep) == len(data['datasets']):
        raise TestDataError('Testdatensatz nicht gefunden.', status=404)
    for item in data['datasets']:
        if item['id'] == dataset_id:
            try:
                os.unlink(os.path.join(_session_dir(root_dir, session_id), item['file']))
            except OSError:
                pass
    data['datasets'] = keep
    _save(root_dir, session_id, data)
    return listing(root_dir, session_id)


def read_dataset(root_dir, session_id, dataset_id):
    data = load(root_dir, session_id)
    item = next((entry for entry in data['datasets'] if entry['id'] == dataset_id), None)
    if not item:
        raise TestDataError('Testdatensatz nicht gefunden.', status=404)
    with open(os.path.join(_session_dir(root_dir, session_id), item['file']), 'rb') as handle:
        return item, handle.read()


def listing(root_dir, session_id):
    data = load(root_dir, session_id)
    return {'ok': True, 'config': data['config'], 'datasets': data['datasets']}


def for_runtime(root_dir, session_id):
    """Configuration and datasets with absolute file paths for the preparation; None when nothing is configured."""
    data = load(root_dir, session_id)
    # The configuration travels along even without datasets: the instance is checked against the test database.
    if not data['datasets'] and not data['config'].get('target'):
        return None
    folder = _session_dir(root_dir, session_id)
    return {'config': dict(data['config']),
            'datasets': [dict(item, path=os.path.join(folder, item['file'])) for item in data['datasets']]}


def is_full(item):
    return item['kind'] in ('sqlite', 'sql') and item.get('mode') == 'replace'


def has_full_database(testdata):
    return bool(testdata) and any(is_full(item) for item in testdata['datasets'])


def fingerprint(testdata):
    if not testdata:
        return ''
    return json.dumps([testdata['config'], [[item['id'], item['sha'], item.get('mode'), item.get('table')] for item in testdata['datasets']]],
                      sort_keys=True)


# ----- targets and schema -----

def _sqlite_url_path(url):
    match = re.match(r'^sqlite3?:(?://)?/?(\./)?(.+)$', str(url or '').strip())
    if not match or match.group(2).startswith(':memory:'):
        return ''
    path = match.group(2)
    return path if not path.startswith('/') else ''


def detect_targets(workspace):
    """SQLite files in the working copy and SQLite URLs from .env / its template."""
    found = []
    for root, dirs, files in os.walk(workspace):
        dirs[:] = [name for name in dirs if name not in _SKIP_DIRS]
        if root.count(os.sep) - workspace.count(os.sep) > 4:
            dirs[:] = []
        for name in files:
            if name.lower().endswith(SQLITE_SUFFIXES):
                rel = os.path.relpath(os.path.join(root, name), workspace).replace(os.sep, '/')
                if not re.search(r'\.tmp$|[._-]backup[._-]|[._-]bak$', rel, re.IGNORECASE):
                    found.append(rel)
    for env_name in ('.env', '.env.example', '.env.sample'):
        try:
            with open(os.path.join(workspace, env_name), encoding='utf-8', errors='replace') as handle:
                for line in handle:
                    match = re.match(r'^\s*(?:export\s+)?[A-Z_]*(?:DATABASE|DB)[A-Z_]*\s*=\s*["\']?([^"\'\s]+)', line)
                    path = match and _sqlite_url_path(match.group(1))
                    if path and path not in found:
                        found.append(path)
        except OSError:
            pass
    def weight(rel):
        try:
            return -os.path.getsize(os.path.join(workspace, rel))
        except OSError:
            return 1
    # Existing databases with data first: they are the ones the application actually uses.
    return sorted(found, key=weight)[:20]


def inspect(workspace, target):
    """Tables with columns and row counts of the SQLite test database."""
    target = _validate_target(target)
    path = os.path.join(workspace, target) if target else ''
    if not target or not os.path.isfile(path):
        return {'exists': False, 'tables': []}
    try:
        connection = sqlite3.connect('file:' + path + '?mode=ro', uri=True, timeout=5)
    except sqlite3.Error as exc:
        return {'exists': True, 'error': str(exc), 'tables': []}
    try:
        tables = []
        shadow = {row[1] for row in connection.execute('PRAGMA table_list') if row[2] == 'shadow'}
        for (name, sql) in connection.execute("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"):
            if name in shadow:
                continue
            columns = [{'name': row[1], 'type': row[2], 'pk': bool(row[5])} for row in connection.execute('PRAGMA table_info("' + name.replace('"', '""') + '")')]
            count = connection.execute('SELECT COUNT(*) FROM "' + name.replace('"', '""') + '"').fetchone()[0]
            foreign = [{'column': row[3], 'table': row[2], 'to': row[4]} for row in connection.execute('PRAGMA foreign_key_list("' + name.replace('"', '""') + '")')]
            tables.append({'name': name, 'rows': count, 'columns': columns, 'foreignKeys': foreign, 'sql': (sql or '')[:2000]})
        views = [row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='view' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        return {'exists': True, 'size': os.path.getsize(path), 'tables': tables, 'views': views}
    except sqlite3.Error as exc:
        return {'exists': True, 'error': str(exc), 'tables': []}
    finally:
        connection.close()


def delete_objects(workspace, config, target, objects):
    """Drop exactly the selected SQLite tables and views in a single transaction."""
    if config.get('engine', 'sqlite') != 'sqlite':
        raise TestDataError('Das Löschen ist nur für SQLite-Testdatenbanken verfügbar.')
    target = _validate_target(target)
    if not target or target != _validate_target(config.get('target')):
        raise TestDataError('Die Zieldatenbank wurde geändert. Bitte aktualisieren und erneut auswählen.', status=409)
    if not isinstance(objects, list) or not objects:
        raise TestDataError('Bitte mindestens eine Tabelle oder View auswählen.')
    if any(not isinstance(item, dict) or item.get('type') not in ('table', 'view')
           or not isinstance(item.get('name'), str) or not item['name'] for item in objects):
        raise TestDataError('Ungültige Auswahl.')
    selections = [(item['type'], item['name']) for item in objects]
    if len(set(selections)) != len(selections):
        raise TestDataError('Die Auswahl enthält doppelte Einträge.')
    root = os.path.realpath(workspace)
    path = os.path.realpath(os.path.join(root, target))
    git_dir = os.path.realpath(os.path.join(root, '.git'))
    if (os.path.commonpath([root, path]) != root or os.path.commonpath([git_dir, path]) == git_dir
            or not os.path.isfile(path) or os.stat(path).st_nlink != 1):
        raise TestDataError('Die Testdatenbank muss eine eigene Datei innerhalb der Arbeitskopie sein.')
    connection = None
    try:
        connection = sqlite3.connect(Path(path).as_uri() + '?mode=rw', uri=True, timeout=10)
        connection.execute('PRAGMA foreign_keys=OFF')
        connection.execute('BEGIN IMMEDIATE')
        shadow = {row[1] for row in connection.execute('PRAGMA table_list') if row[2] == 'shadow'}
        available = set(connection.execute("SELECT type, name FROM sqlite_master WHERE type IN ('table', 'view') "
                                           "AND name NOT LIKE 'sqlite_%'").fetchall())
        if any(item not in available or item[1] in shadow for item in selections):
            raise TestDataError('Die Datenbankstruktur hat sich geändert. Bitte aktualisieren und erneut auswählen.', status=409)
        for kind, name in sorted(selections, key=lambda item: item[0] != 'view'):
            quoted = '"' + name.replace('"', '""') + '"'
            connection.execute('DROP ' + ('VIEW ' if kind == 'view' else 'TABLE ') + quoted)
        connection.commit()
        return {'ok': True, 'deleted': objects}
    except sqlite3.Error as exc:
        raise TestDataError('Löschen fehlgeschlagen: ' + str(exc)[:400])
    finally:
        if connection:
            connection.close()


def sample_rows(workspace, target, per_table=2, max_chars=6000):
    """A few example rows per table, so generators match formats (e.g. JSON stored in TEXT columns)."""
    path = os.path.join(workspace, _validate_target(target))
    if not os.path.isfile(path):
        return ''
    out = []
    try:
        connection = sqlite3.connect('file:' + path + '?mode=ro', uri=True, timeout=5)
        for (name,) in connection.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"):
            cursor = connection.execute('SELECT * FROM "' + name.replace('"', '""') + '" LIMIT ' + str(int(per_table)))
            columns = [item[0] for item in cursor.description]
            for row in cursor.fetchall():
                out.append(name + ': ' + json.dumps({key: (str(value)[:600] if value is not None else None) for key, value in zip(columns, row)}, ensure_ascii=False))
        connection.close()
    except sqlite3.Error:
        return ''
    return '\n'.join(out)[:max_chars]


# ----- connection of the instance -----

DB_SYSTEMS = {'postgres': ('PostgreSQL', 5432), 'postgresql': ('PostgreSQL', 5432), 'mysql': ('MySQL', 3306), 'mariadb': ('MariaDB', 3306),
              'mongodb': ('MongoDB', 27017), 'mongodb+srv': ('MongoDB', 27017), 'redis': ('Redis', 6379), 'rediss': ('Redis', 6379),
              'mssql': ('SQL Server', 1433), 'sqlserver': ('SQL Server', 1433), 'sqlite': ('SQLite', None), 'sqlite3': ('SQLite', None)}
PORT_SYSTEMS = {5432: 'PostgreSQL', 3306: 'MySQL/MariaDB', 27017: 'MongoDB', 6379: 'Redis', 1433: 'SQL Server', 1521: 'Oracle', 9042: 'Cassandra'}
_DB_KEY = re.compile(r'(?:DATABASE|_DB|^DB|MONGO|REDIS|POSTGRES|PG|MYSQL|SQLITE)[A-Z_]*$', re.IGNORECASE)
_CODE_SUFFIXES = ('.py', '.js', '.mjs', '.cjs', '.ts', '.json', '.yml', '.yaml', '.toml', '.ini', '.cfg', '.env', '.rb', '.php', '.go')


def parse_db_url(url):
    """System, host, port and database of a connection URL; the password is never returned."""
    match = re.match(r'^([a-z0-9+]+)://(?:([^:@/]*)(?::[^@/]*)?@)?([^/:?]*)(?::(\d+))?/?([^?]*)', str(url or '').strip(), re.IGNORECASE)
    if not match:
        return None
    scheme = match.group(1).lower().split('+')[0]
    system = DB_SYSTEMS.get(scheme) or DB_SYSTEMS.get(match.group(1).lower())
    if not system:
        return None
    if system[0] == 'SQLite':
        path = _sqlite_url_path(url)
        return {'system': 'SQLite', 'file': path, 'host': '', 'port': None, 'database': path}
    return {'system': system[0], 'host': match.group(3) or 'localhost', 'port': int(match.group(4)) if match.group(4) else system[1],
            'database': match.group(5) or '', 'user': match.group(2) or ''}


def _env_file_values(workspace):
    values = {}
    for name in ('.env', '.env.local'):
        try:
            with open(os.path.join(workspace, name), encoding='utf-8', errors='replace') as handle:
                for line in handle:
                    match = re.match(r'^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$', line)
                    if match:
                        values.setdefault(match.group(1), match.group(2).strip().strip('"\''))
        except OSError:
            pass
    return values


def code_references(workspace, needle, limit=6):
    """Places in the project that name the database file (e.g. a fixed DB_PATH)."""
    hits = []
    if not needle:
        return hits
    for root, dirs, files in os.walk(workspace):
        dirs[:] = [name for name in dirs if name not in _SKIP_DIRS and name != 'data']
        for name in files:
            if not name.endswith(_CODE_SUFFIXES) and not name.startswith('.env'):
                continue
            full = os.path.join(root, name)
            try:
                if os.path.getsize(full) > 2 * 1024 * 1024:
                    continue
                with open(full, encoding='utf-8', errors='replace') as handle:
                    for number, line in enumerate(handle, 1):
                        if needle in line:
                            hits.append({'path': os.path.relpath(full, workspace).replace(os.sep, '/'), 'line': number, 'text': line.strip()[:200]})
                            break
            except OSError:
                continue
            if len(hits) >= limit:
                return hits
    return hits


def connection_config(workspace, config, env_overrides=None):
    """What the instance is configured to use: the test database setting, database URLs from the test environment and
    .env, and code that names the database file."""
    config = config or {}
    result = {'engine': config.get('engine') or 'sqlite', 'target': config.get('target') or '', 'urls': [], 'references': []}
    values = dict(_env_file_values(workspace), **(env_overrides or {}))
    for key, value in values.items():
        if _DB_KEY.search(key) or re.match(r'^[a-z0-9+]+://', value or ''):
            parsed = parse_db_url(value)
            if parsed:
                parsed['key'] = key
                parsed['source'] = 'Testumgebung' if key in (env_overrides or {}) else '.env'
                result['urls'].append(parsed)
    target = result['target']
    if target and result['engine'] == 'sqlite':
        path = os.path.join(workspace, target)
        result['exists'] = os.path.isfile(path)
        result['size'] = os.path.getsize(path) if result['exists'] else 0
        result['references'] = code_references(workspace, os.path.basename(target))
        sqlite_urls = [item for item in result['urls'] if item['system'] == 'SQLite' and item.get('file')]
        result['urlMismatch'] = [item for item in sqlite_urls if os.path.normpath(item['file']) != os.path.normpath(target)]
    return result


# ----- import -----

def _quote(name):
    if not _IDENT.match(str(name)):
        raise TestDataError('Ungültiger Tabellen- oder Spaltenname: ' + str(name)[:60])
    return '"' + name + '"'


def _insert_rows(connection, table, rows):
    rows = [row for row in rows if isinstance(row, dict)]
    if not rows:
        return 0
    columns = []
    for row in rows:
        for key in row:
            if key not in columns:
                columns.append(key)
    existing = [row[1] for row in connection.execute('PRAGMA table_info(' + _quote(table) + ')')]
    if not existing:
        connection.execute('CREATE TABLE ' + _quote(table) + ' (' + ', '.join(_quote(column) for column in columns) + ')')
        existing = columns
    usable = [column for column in columns if column in existing]
    sql = 'INSERT OR REPLACE INTO ' + _quote(table) + ' (' + ', '.join(_quote(column) for column in usable) + ') VALUES (' + ', '.join('?' * len(usable)) + ')'

    def cell(value):
        return json.dumps(value, ensure_ascii=False) if isinstance(value, (dict, list)) else value
    connection.executemany(sql, [[cell(row.get(column)) for column in usable] for row in rows])
    return len(rows)


def _merge_sqlite(connection, source):
    connection.execute('ATTACH DATABASE ? AS incoming', (source,))
    counts = {}
    try:
        for (name, sql) in connection.execute("SELECT name, sql FROM incoming.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall():
            if not connection.execute("SELECT 1 FROM main.sqlite_master WHERE type='table' AND name=?", (name,)).fetchone():
                connection.execute(sql)
            columns = [row[1] for row in connection.execute('PRAGMA incoming.table_info("' + name.replace('"', '""') + '")')]
            existing = {row[1] for row in connection.execute('PRAGMA main.table_info("' + name.replace('"', '""') + '")')}
            usable = ', '.join('"' + column.replace('"', '""') + '"' for column in columns if column in existing)
            quoted = '"' + name.replace('"', '""') + '"'
            connection.execute('INSERT OR REPLACE INTO main.' + quoted + ' (' + usable + ') SELECT ' + usable + ' FROM incoming.' + quoted)
            counts[name] = connection.execute('SELECT COUNT(*) FROM incoming.' + quoted).fetchone()[0]
        for (kind, name, sql) in connection.execute("SELECT type, name, sql FROM incoming.sqlite_master WHERE type IN ('index', 'view', 'trigger') "
                                                    "AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%'").fetchall():
            if not connection.execute('SELECT 1 FROM main.sqlite_master WHERE type=? AND name=?', (kind, name)).fetchone():
                try:
                    connection.execute(sql)
                except sqlite3.Error:
                    pass
        connection.commit()
    finally:
        connection.execute('DETACH DATABASE incoming')
    return counts


def table_counts(path):
    if not path or not os.path.isfile(path):
        return {}
    try:
        connection = sqlite3.connect('file:' + path + '?mode=ro', uri=True, timeout=10)
    except sqlite3.Error:
        return {}
    try:
        return {name: connection.execute('SELECT COUNT(*) FROM "' + name.replace('"', '""') + '"').fetchone()[0]
                for (name,) in connection.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall()}
    except sqlite3.Error:
        return {}
    finally:
        connection.close()


ROW_DIGEST_LIMIT = 50000


def table_digests(path):
    """Content hashes per table (per row for tables up to ROW_DIGEST_LIMIT rows), to notice which imported data later
    preparation steps changed."""
    result = {}
    if not path or not os.path.isfile(path):
        return result
    try:
        connection = sqlite3.connect('file:' + path + '?mode=ro', uri=True, timeout=10)
    except sqlite3.Error:
        return result
    try:
        for (name,) in connection.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall():
            quoted = '"' + name.replace('"', '""') + '"'
            count = connection.execute('SELECT COUNT(*) FROM ' + quoted).fetchone()[0]
            if count <= ROW_DIGEST_LIMIT:
                keys = [row[1] for row in connection.execute('PRAGMA table_info(' + quoted + ')') if row[5]]
                select = ', '.join('"' + key.replace('"', '""') + '"' for key in keys) if keys else 'rowid'
                rows = {}
                for row in connection.execute('SELECT ' + select + ', * FROM ' + quoted):
                    width = len(keys) or 1
                    rows[repr(row[:width])] = hashlib.sha1(repr(row[width:]).encode('utf-8', 'replace')).hexdigest()
                result[name] = rows
            else:
                digest = hashlib.sha256()
                for row in connection.execute('SELECT * FROM ' + quoted):
                    digest.update(repr(row).encode('utf-8', 'replace'))
                result[name] = digest.hexdigest()
    except sqlite3.Error:
        pass
    finally:
        connection.close()
    return result


def changed_rows(before, after):
    """Number of imported rows that were changed or removed (None when only a table digest exists)."""
    if not isinstance(before, dict) or not isinstance(after, dict):
        return None
    return sum(1 for key, value in before.items() if after.get(key) != value)


def target_path(workspace, testdata):
    target = _validate_target((testdata or {}).get('config', {}).get('target'))
    return os.path.join(workspace, target) if target and (testdata or {}).get('config', {}).get('engine', 'sqlite') == 'sqlite' else ''


def protect_target(workspace, target, exclude):
    """Keeps the test database out of commits: local exclude, or skip-worktree when the project tracks the file."""
    tracked = subprocess.run(['git', 'ls-files', '--', target], cwd=workspace, capture_output=True, text=True, timeout=30).stdout.strip()
    if tracked:
        subprocess.run(['git', 'update-index', '--skip-worktree', '--', target], cwd=workspace, capture_output=True, timeout=30)
        return 'skip-worktree'
    exclude(workspace, [target, target + '-journal', target + '-wal', target + '-shm'])
    return 'exclude'


def apply(workspace, testdata, phase, env, log, run_command, exclude):
    """Imports the datasets of one phase ('base': SQLite replacements before setup, 'merge': everything else).
    Returns a summary; raises TestDataError when an import fails."""
    if not testdata:
        return None
    config = testdata['config']
    engine = config.get('engine') or 'sqlite'
    target = _validate_target(config.get('target'))
    items = [item for item in testdata['datasets'] if is_full(item) == (phase == 'base')]
    # Only the last complete database counts; earlier ones would be replaced anyway.
    if phase == 'base' and len(items) > 1:
        items = items[-1:]
    if not items:
        return None
    if engine == 'command':
        command = (config.get('command') or '').strip()
        if not command:
            raise TestDataError('Für Datenbanken außer SQLite fehlt der Import-Befehl. Unter „Testdatenbank → Zieldatenbank“ '
                                'einen Import-Befehl eintragen oder SQLite auswählen und den Prüfserver erneut starten.')
        for item in items:
            extra = dict(env, TESTDATA_FILE=item['path'], TESTDATA_KIND=item['kind'], TESTDATA_TABLE=item.get('table', ''))
            if item['kind'] == 'script':
                _prepare_script_file(item, log)
                code = run_command(_script_command(item), extra, 'Testdaten: ' + item['name'])
            else:
                code = run_command(command, extra, 'Testdaten: ' + item['name'])
            if code != 0:
                raise TestDataError('Import von ' + item['name'] + ' fehlgeschlagen (Exit ' + str(code) + ').')
        return {'engine': 'command', 'imported': [item['name'] for item in items]}
    if not target:
        raise TestDataError('Keine Testdatenbank festgelegt – im Bereich „Testdatenbank“ den Pfad der SQLite-Datei angeben.')
    path = os.path.join(workspace, target)
    os.makedirs(os.path.dirname(path) or workspace, exist_ok=True)
    protection = protect_target(workspace, target, exclude)
    counts = {}
    for item in items:
        started = time.monotonic()
        if is_full(item):
            for suffix in ('', '-wal', '-shm', '-journal'):
                if os.path.exists(path + suffix):
                    os.unlink(path + suffix)
            if item['kind'] == 'sqlite':
                shutil.copyfile(item['path'], path)
            else:
                connection = sqlite3.connect(path, timeout=30)
                try:
                    with open(item['path'], encoding='utf-8-sig') as handle:
                        connection.executescript(handle.read())
                    connection.commit()
                except sqlite3.Error as exc:
                    raise TestDataError('SQL-Dump ' + item['name'] + ' konnte nicht eingespielt werden: ' + str(exc)[:400])
                finally:
                    connection.close()
            summary = table_counts(path)
            log('Vollständige Datenbank ' + item['name'] + ' übernommen: ' + str(len(summary)) + ' Tabellen, '
                + str(sum(summary.values())) + ' Zeilen.')
            continue
        if item['kind'] == 'script':
            _prepare_script_file(item, log)
            code = run_command(_script_command(item), dict(env, TESTDB_PATH=path, TESTDB_TARGET=target), 'Generator ' + item['name'])
            if code != 0:
                raise TestDataError('Generator ' + item['name'] + ' fehlgeschlagen (Exit ' + str(code) + ').')
            log('Generator ' + item['name'] + ' ausgeführt (' + '{:.1f}'.format(time.monotonic() - started) + ' s).')
            continue
        connection = sqlite3.connect(path, timeout=30)
        try:
            if item['kind'] == 'sqlite':
                merged = _merge_sqlite(connection, item['path'])
                counts.update(merged)
                log(item['name'] + ' zusammengeführt: ' + ', '.join(name + ' (' + str(count) + ')' for name, count in merged.items()) + '.')
            else:
                with open(item['path'], encoding='utf-8-sig') as handle:
                    text = handle.read()
                if item['kind'] == 'sql':
                    connection.executescript(text)
                    log('SQL-Dump ' + item['name'] + ' eingespielt.')
                elif item['kind'] == 'json':
                    # Same mapping as the conversion (project tables, key-value entries, new tables), but existing
                    # rows are kept; the result replaces the test database in one consistent step.
                    connection.close()
                    database, report = build_from_json(text, item['name'], path if os.path.isfile(path) else '', keep_rows=True)
                    _write_database(path, database)
                    connection = sqlite3.connect(path, timeout=30)
                    parts = [table['name'] + ' (' + str(table['rows']) + ')' for table in report['tables']]
                    parts += [entry['key'] + ' (' + entry['status'] + ')' for entry in (report['kv'] or {}).get('entries', [])]
                    counts.update({table['name']: table['rows'] for table in report['tables']})
                    log(item['name'] + ' importiert: ' + ', '.join(parts) + '.' + (' ' + '; '.join(report['notes']) + '.' if report['notes'] else ''))
                else:
                    rows = list(csv.DictReader(io.StringIO(text)))
                    counts[item['table']] = _insert_rows(connection, item['table'], rows)
                    log(item['name'] + ' importiert: ' + item['table'] + ' (' + str(len(rows)) + ').')
                connection.commit()
        except (sqlite3.Error, ValueError) as exc:
            raise TestDataError('Import von ' + item['name'] + ' fehlgeschlagen: ' + str(exc)[:400])
        finally:
            connection.close()
    return {'engine': 'sqlite', 'target': target, 'protection': protection, 'counts': counts}


# ----- JSON → complete database -----

JSON_WRAPPERS = ('data', 'tables', 'payload', 'database', 'db', 'records')
_JSON_META = re.compile(r'^(version|schema_?version|format|app|application|source|generator|exported_?(at|by|on)|export_?(date|time)|generated_?(at|on)|created_?at|timestamp|date)$', re.IGNORECASE)
MAX_JSON_DEPTH = 3
_KV_KEY_COLUMNS = ('key', 'name', 'k', 'id')
_KV_VALUE_COLUMNS = ('value', 'data', 'json', 'v', 'content')


def _snake(name):
    return re.sub(r'(?<=[a-z0-9])([A-Z])', r'_\1', str(name)).lower()


def _ident(name, taken=()):
    base = re.sub(r'\W+', '_', str(name)).strip('_')[:60] or 'tabelle'
    if base[0].isdigit():
        base = 't_' + base
    result, index = base, 2
    while result.lower() in taken:
        result, index = base + '_' + str(index), index + 1
    return result


def _singular(name):
    return name[:-3] + 'y' if name.endswith('ies') else name[:-1] if name.endswith('s') and not name.endswith('ss') else name


def _unwrap_json(value, fallback):
    """Top-level JSON as {name: value}; export envelopes like {"exportedAt": …, "data": {…}} are unpacked."""
    notes = []
    if isinstance(value, list):
        return {fallback: value}, notes
    if not isinstance(value, dict) or not value:
        raise TestDataError('Die JSON-Datei braucht ein Objekt {"tabelle": [zeilen], …} oder eine Liste von Zeilen.')
    nested = [key for key, item in value.items() if isinstance(item, dict)]
    scalars = [key for key, item in value.items() if not isinstance(item, (dict, list))]
    if len(nested) == 1 and len(nested) + len(scalars) == len(value) and (nested[0].lower() in JSON_WRAPPERS or scalars):
        notes.append('Hülle „' + nested[0] + '“ entpackt' + (' (' + ', '.join(scalars) + ' ignoriert)' if scalars else ''))
        value = value[nested[0]]
        if not isinstance(value, dict) or not value:
            raise TestDataError('„' + nested[0] + '“ enthält keine Daten.')
    # Export metadata next to the data (e.g. {"version": "1.0", "exportedAt": …, "projects": […]}) is not data.
    meta = [key for key, item in value.items() if not isinstance(item, (dict, list)) and _JSON_META.match(str(key))]
    if meta and len(meta) < len(value):
        notes.append('Metadaten ' + ', '.join(meta) + ' ignoriert')
        value = {key: item for key, item in value.items() if key not in meta}
    return value, notes


def _sql_type(values):
    present = [value for value in values if value is not None]
    if not present:
        return 'TEXT'
    if all(isinstance(value, (bool, int)) for value in present):
        return 'INTEGER'
    if all(isinstance(value, (bool, int, float)) for value in present):
        return 'REAL'
    return 'TEXT'


def _cell(value):
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return int(value) if isinstance(value, bool) else value


def _plan_table(plans, name, rows, taken, depth=0, parent=None):
    """Relational plan for a list of JSON objects: typed columns, primary key, child tables for lists of objects."""
    table = _ident(name, taken)
    taken.add(table.lower())
    rows = [row if isinstance(row, dict) else {'value': row} for row in rows]
    columns = []
    for row in rows:
        for key in row:
            if key not in columns:
                columns.append(key)
    children = [key for key in columns if depth < MAX_JSON_DEPTH and any(
        isinstance(row.get(key), list) and row.get(key) and all(isinstance(item, dict) for item in row[key]) for row in rows)]
    plan = {'table': table, 'columns': [], 'rows': [], 'pk': None, 'parent': parent, 'source': name}
    plans.append(plan)
    names = {}
    for key in columns:
        if key in children:
            continue
        names[key] = _ident(key, {item.lower() for item in names.values()})
    ids = [row.get('id') for row in rows]
    if 'id' in names and all(isinstance(value, (int, str)) and not isinstance(value, bool) for value in ids) and len(set(ids)) == len(ids):
        plan['pk'] = 'id'
    elif children:
        plan['pk'] = _ident('_id', {item.lower() for item in names.values()})
    if parent:
        parent['column'] = _ident(_singular(parent['table']) + '_id', {item.lower() for item in names.values()})
    for key, column in names.items():
        plan['columns'].append((column, _sql_type([row.get(key) for row in rows]), key))
    child_rows = {key: [] for key in children}
    for index, row in enumerate(rows):
        values = {column: _cell(row.get(key)) for column, _type, key in plan['columns']}
        if plan['pk'] and plan['pk'] != 'id':
            values[plan['pk']] = index + 1
        if parent:
            values[parent['column']] = parent['value'][index]
        plan['rows'].append(values)
        for key in children:
            for item in row.get(key) or []:
                if isinstance(item, dict):
                    child_rows[key].append((values[plan['pk']], item))
    for key in children:
        items = child_rows[key]
        link = {'table': table, 'pk': plan['pk'], 'value': [item[0] for item in items]}
        _plan_table(plans, table + '_' + _ident(_snake(key)), [item[1] for item in items], taken, depth + 1, link)
    return plan


def _create_planned(connection, plans, known_pks):
    """Creates the planned tables; columns like projectId/project_id reference a table with that id."""
    for plan in plans:
        definitions, references = [], []
        if plan['pk'] and plan['pk'] not in [column for column, _kind, _key in plan['columns']]:
            definitions.append(_quote(plan['pk']) + ' INTEGER PRIMARY KEY')
        for column, kind, _key in plan['columns']:
            definitions.append(_quote(column) + ' ' + kind + (' PRIMARY KEY' if column == plan['pk'] else ''))
            match = re.match(r'^(.+?)(?:_id|Id|ID)$', column)
            if match and column.lower() != 'id':
                stem = _snake(match.group(1)).strip('_')
                for candidate in (stem, stem + 's', stem + 'es', stem[:-1] + 'ies' if stem.endswith('y') else stem):
                    if known_pks.get(candidate.lower()) == 'id' and candidate.lower() != plan['table'].lower():
                        references.append((column, next(name for name in known_pks if name.lower() == candidate.lower())))
                        break
        parent = plan['parent']
        if parent:
            definitions.append(_quote(parent['column']) + ' ' + _sql_type(parent['value']))
            references.append((parent['column'], parent['table'], parent['pk']))
        for reference in references:
            target_pk = reference[2] if len(reference) > 2 else 'id'
            definitions.append('FOREIGN KEY (' + _quote(reference[0]) + ') REFERENCES ' + _quote(reference[1]) + ' (' + _quote(target_pk) + ')'
                               + (' ON DELETE CASCADE' if len(reference) > 2 else ''))
        connection.execute('CREATE TABLE ' + _quote(plan['table']) + ' (' + ', '.join(definitions) + ')')
        for reference in references:
            connection.execute('CREATE INDEX ' + _quote(_ident('idx_' + plan['table'] + '_' + reference[0])) + ' ON ' + _quote(plan['table'])
                               + ' (' + _quote(reference[0]) + ')')
        plan['references'] = [{'column': item[0], 'table': item[1]} for item in references]
        if plan['rows']:
            keys = list(plan['rows'][0].keys())
            connection.executemany('INSERT INTO ' + _quote(plan['table']) + ' (' + ', '.join(_quote(key) for key in keys) + ') VALUES ('
                                   + ', '.join('?' * len(keys)) + ')', [[row.get(key) for key in keys] for row in plan['rows']])


def _kv_table(connection):
    """Key-value table of the application (e.g. kv_store(key, value, updatedAt)): (table, key column, value column)."""
    for (name,) in connection.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").fetchall():
        info = list(connection.execute('PRAGMA table_info("' + name.replace('"', '""') + '")'))
        lower = {row[1].lower(): row for row in info}
        key = next((lower[item] for item in _KV_KEY_COLUMNS if item in lower and lower[item][5]), None)
        value = next((lower[item] for item in _KV_VALUE_COLUMNS if item in lower), None)
        if key and value and len(info) <= 5:
            return name, key[1], value[1], [row for row in info if row[1] not in (key[1], value[1])]
    return None


def _kv_resolver(existing):
    prefixes = {}
    for key in existing:
        match = re.match(r'^([A-Za-z]{1,8}_)', key)
        if match:
            prefixes[match.group(1)] = prefixes.get(match.group(1), 0) + 1
    prefix = max(prefixes, key=prefixes.get) if prefixes and max(prefixes.values()) >= 2 else ''
    lookup = {key.lower(): key for key in existing}

    def resolve(name):
        candidates = [name, _snake(name)]
        candidates += [prefix + item for item in candidates] if prefix else []
        for candidate in candidates:
            if candidate.lower() in lookup:
                return lookup[candidate.lower()], True
        return (name if '_' in name or not prefix else prefix + _snake(name)), False
    return resolve


def build_from_json(content, name, reference='', keep_rows=False):
    """Complete SQLite database from a JSON file. With a reference database (the project's own) its whole schema and
    data are the base: top-level keys that match a table fill it, keys of the application's key-value table
    (e.g. projects → pd_projects in kv_store) replace their value; everything else becomes new relational tables with
    typed columns, primary keys, child tables (foreign keys) for nested lists and references for *Id columns."""
    try:
        value = json.loads(content.decode('utf-8-sig') if isinstance(content, bytes) else content)
    except ValueError as exc:
        raise TestDataError('JSON ungültig: ' + str(exc))
    fallback = re.sub(r'\W+', '_', os.path.splitext(name)[0]).strip('_') or 'daten'
    data, notes = _unwrap_json(value, fallback)
    folder = tempfile.mkdtemp(prefix='pd-json-db-')
    path = os.path.join(folder, 'database.sqlite')
    report = {'reference': '', 'tables': [], 'kv': None, 'kept': [], 'notes': notes, 'strategy': 'generic'}
    try:
        connection = sqlite3.connect(path)
        if reference and os.path.isfile(reference):
            source = sqlite3.connect('file:' + reference + '?mode=ro', uri=True, timeout=10)
            try:
                source.backup(connection)
            finally:
                source.close()
            report['reference'] = reference
        existing = {row[0].lower(): row[0] for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall()}
        kv = _kv_table(connection) if existing else None
        kv_keys = [row[0] for row in connection.execute('SELECT ' + _quote(kv[1]) + ' FROM ' + _quote(kv[0]))] if kv else []
        resolve = _kv_resolver(kv_keys) if kv else None
        tables, kv_items, generic = {}, [], []
        for key, item in data.items():
            table = existing.get(str(key).lower()) or existing.get(_snake(key))
            if table and isinstance(item, list) and table != (kv and kv[0]):
                tables[table] = (key, item)
            elif kv:
                kv_items.append((key, item) + resolve(str(key)))
            else:
                generic.append((key, item))
        # Keys the key-value table does not know become new tables; only an empty key-value table takes everything.
        if kv and kv_keys:
            generic += [item[:2] for item in kv_items if not item[3]]
            kv_items = [item for item in kv_items if item[3]]
        for table, (key, rows) in tables.items():
            info = {row[1]: row for row in connection.execute('PRAGMA table_info(' + _quote(table) + ')')}
            if not keep_rows:
                connection.execute('DELETE FROM ' + _quote(table))
            dicts = [row for row in rows if isinstance(row, dict)]
            added = []
            for row in dicts:
                for column in row:
                    if column not in info and column not in added and _IDENT.match(str(column)):
                        added.append(column)
            for column in added:
                connection.execute('ALTER TABLE ' + _quote(table) + ' ADD COLUMN ' + _quote(column) + ' ' + _sql_type([row.get(column) for row in dicts]))
            usable = [column for column in list(info) + added if any(column in row for row in dicts)]
            try:
                connection.executemany('INSERT OR REPLACE INTO ' + _quote(table) + ' (' + ', '.join(_quote(column) for column in usable) + ') VALUES ('
                                       + ', '.join('?' * len(usable)) + ')', [[_cell(row.get(column)) for column in usable] for row in dicts])
            except sqlite3.Error as exc:
                raise TestDataError('„' + str(key) + '“ passt nicht in die Tabelle ' + table + ': ' + str(exc)[:300])
            report['tables'].append({'name': table, 'rows': len(dicts), 'source': key, 'origin': 'app', 'addedColumns': added})
        if kv_items:
            now = time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime())
            entries = []
            for key, item, target_key, known in kv_items:
                extra = {row[1]: now if re.search(r'(at|time|date)$', row[1], re.IGNORECASE) else '' for row in kv[3]
                         if re.search(r'(at|time|date)$', row[1], re.IGNORECASE) or (row[3] and row[4] is None)}
                columns = [kv[1], kv[2]] + list(extra)
                connection.execute('INSERT OR REPLACE INTO ' + _quote(kv[0]) + ' (' + ', '.join(_quote(column) for column in columns) + ') VALUES ('
                                   + ', '.join('?' * len(columns)) + ')',
                                   [target_key, item if isinstance(item, str) else json.dumps(item, ensure_ascii=False, separators=(',', ':'))] + list(extra.values()))
                entries.append({'source': key, 'key': target_key, 'status': 'ersetzt' if known else 'neu',
                                'items': len(item) if isinstance(item, (list, dict)) else None})
            report['kv'] = {'table': kv[0], 'entries': entries,
                            'kept': [key for key in kv_keys if key not in {entry['key'] for entry in entries}]}
        if generic:
            plans, taken = [], set(existing)
            loose = [{'key': key, 'value': item} for key, item in generic if not isinstance(item, (list, dict))]
            for key, item in generic:
                if isinstance(item, (list, dict)):
                    _plan_table(plans, key, item if isinstance(item, list) else [item], taken)
            if loose:
                _plan_table(plans, 'key_value', loose, taken)
                plans[-1]['pk'] = 'key'
            known_pks = {plan['table']: plan['pk'] for plan in plans}
            for table in existing.values():
                pk = [row[1] for row in connection.execute('PRAGMA table_info(' + _quote(table) + ')') if row[5]]
                known_pks.setdefault(table, pk[0] if len(pk) == 1 else None)
            _create_planned(connection, plans, known_pks)
            for plan in plans:
                report['tables'].append({'name': plan['table'], 'rows': len(plan['rows']), 'source': plan['source'], 'origin': 'new',
                                         'columns': [{'name': column, 'type': kind} for column, kind, _key in plan['columns']],
                                         'primaryKey': plan['pk'], 'references': plan['references']})
        filled = {item['name'] for item in report['tables']} | ({kv[0]} if report['kv'] else set())
        report['kept'] = sorted(table for table in existing.values() if table not in filled)
        apps = bool(tables) or bool(report['kv'] and any(entry['status'] == 'ersetzt' for entry in report['kv']['entries']))
        report['strategy'] = 'mixed' if apps and generic else 'app' if apps else 'generic'
        connection.commit()
        connection.execute('VACUUM')
        connection.close()
        report['summary'] = table_counts(path)
        with open(path, 'rb') as handle:
            return handle.read(), report
    except sqlite3.Error as exc:
        raise TestDataError('Datenbank konnte nicht aus der JSON-Datei erstellt werden: ' + str(exc)[:400])
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def _write_database(path, database):
    for suffix in ('-wal', '-shm', '-journal'):
        if os.path.exists(path + suffix):
            os.unlink(path + suffix)
    temp = path + '.pd-import'
    with open(temp, 'wb') as handle:
        handle.write(database)
    os.replace(temp, path)


def convert_json(root_dir, session_id, dataset_id, workspace=''):
    """Turns an uploaded JSON dataset into a complete SQLite database (mode replace) and replaces the JSON entry."""
    item, content = read_dataset(root_dir, session_id, dataset_id)
    if item['kind'] != 'json':
        raise TestDataError('Nur JSON-Dateien lassen sich in eine Datenbank umwandeln.')
    config = load(root_dir, session_id)['config']
    target = config.get('target') or ''
    if not target and workspace:
        target = (detect_targets(workspace) or [''])[0]
    reference = os.path.join(workspace, _validate_target(target)) if workspace and target else ''
    database, report = build_from_json(content, item['name'], reference)
    report['reference'] = target if report['reference'] else ''
    base = re.sub(r'^td-[0-9a-f]+-', '', os.path.splitext(item['name'])[0])
    entry = {'name': _clean_name(base + '.sqlite', 'testdaten.sqlite'), 'kind': 'sqlite', 'mode': 'replace', 'from': item['name'],
             'description': 'Aus ' + item['name'] + ' erstellt: ' + str(len(report['summary'])) + ' Tabellen, '
                            + str(sum(report['summary'].values())) + ' Zeilen.', 'report': report}
    data = load(root_dir, session_id)
    data['datasets'] = [other for other in data['datasets'] if other['id'] != dataset_id]
    _save(root_dir, session_id, data)
    try:
        os.unlink(os.path.join(_session_dir(root_dir, session_id), item['file']))
    except OSError:
        pass
    entry = _add(root_dir, session_id, entry, database)
    if not config.get('target'):
        configure(root_dir, session_id, target=target or 'data/testdata.sqlite')
    return dict(listing(root_dir, session_id), dataset=entry, report=report)


def try_script(workspace, target, content, language, env, timeout=180):
    """Runs a generator against a temporary copy of the test database (or an empty one) and reports output and the
    resulting tables, so broken scripts are fixed before they reach the instance."""
    if language not in SCRIPT_RUNNERS or not str(content or '').strip() or len(content) > MAX_SCRIPT_CHARS:
        raise TestDataError('Generator-Skript fehlt, ist zu lang oder hat eine unbekannte Sprache.')
    try:
        content, notes = prepare_script(content, language)
    except TestDataError as exc:
        return {'ok': False, 'exitCode': -1, 'output': str(exc), 'durationMs': 0, 'tables': [], 'notes': []}
    target = _validate_target(target)
    folder = tempfile.mkdtemp(prefix='pd-testdata-try-')
    try:
        db = os.path.join(folder, os.path.basename(target or 'test.sqlite'))
        source = os.path.join(workspace, target) if target else ''
        if source and os.path.isfile(source):
            src = sqlite3.connect('file:' + source + '?mode=ro', uri=True, timeout=10)
            dst = sqlite3.connect(db)
            try:
                src.backup(dst)
            finally:
                src.close()
                dst.close()
        ext, runner = SCRIPT_RUNNERS[language]
        script = os.path.join(folder, 'generator.' + ext)
        with open(script, 'w', encoding='utf-8') as handle:
            handle.write(content)
        before = {table['name']: table['rows'] for table in inspect(folder, os.path.basename(db))['tables']}
        started = time.monotonic()
        try:
            completed = subprocess.run([runner, script], cwd=workspace, env=dict(env, TESTDB_PATH=db, TESTDB_TARGET=target or ''),
                                       capture_output=True, text=True, timeout=timeout)
            code, output = completed.returncode, (completed.stdout + completed.stderr)
        except subprocess.TimeoutExpired:
            code, output = -1, 'Abgebrochen nach ' + str(timeout) + ' s.'
        after = inspect(folder, os.path.basename(db))
        tables = [{'name': table['name'], 'rows': table['rows'], 'added': table['rows'] - before.get(table['name'], 0)} for table in after['tables']]
        return {'ok': code == 0, 'exitCode': code, 'output': output[-6000:], 'durationMs': int((time.monotonic() - started) * 1000),
                'tables': tables, 'notes': notes, 'content': content}
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def _prepare_script_file(item, log):
    with open(item['path'], encoding='utf-8') as handle:
        content = handle.read()
    fixed, notes = prepare_script(content, item.get('language') or 'python')
    if fixed != content:
        with open(item['path'], 'w', encoding='utf-8') as handle:
            handle.write(fixed)
    for note in notes:
        log('Generator ' + item['name'] + ': ' + note + '.')


def _script_command(item):
    runner = SCRIPT_RUNNERS[item.get('language') or 'python'][1]
    return runner + ' "' + item['path'].replace('"', '\\"') + '"'


def export(workspace, target):
    target = _validate_target(target)
    path = os.path.join(workspace, target) if target else ''
    if not target or not os.path.isfile(path):
        raise TestDataError('Die Testdatenbank existiert noch nicht – zuerst den Prüfserver starten.', status=404)
    # The backup API gives a consistent copy even while the instance writes to the database.
    handle, temp = tempfile.mkstemp(suffix='.sqlite')
    os.close(handle)
    source = sqlite3.connect('file:' + path + '?mode=ro', uri=True, timeout=10)
    copy = sqlite3.connect(temp)
    try:
        source.backup(copy)
        copy.close()
        with open(temp, 'rb') as stream:
            return stream.read(), os.path.basename(target)
    finally:
        source.close()
        try:
            os.unlink(temp)
        except OSError:
            pass
