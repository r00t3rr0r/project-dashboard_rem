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
                _json_tables(json.loads(text), os.path.splitext(name)[0])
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
        for (name, sql) in connection.execute("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"):
            columns = [{'name': row[1], 'type': row[2], 'pk': bool(row[5])} for row in connection.execute('PRAGMA table_info("' + name.replace('"', '""') + '")')]
            count = connection.execute('SELECT COUNT(*) FROM "' + name.replace('"', '""') + '"').fetchone()[0]
            foreign = [{'column': row[3], 'table': row[2], 'to': row[4]} for row in connection.execute('PRAGMA foreign_key_list("' + name.replace('"', '""') + '")')]
            tables.append({'name': name, 'rows': count, 'columns': columns, 'foreignKeys': foreign, 'sql': (sql or '')[:2000]})
        return {'exists': True, 'size': os.path.getsize(path), 'tables': tables[:200]}
    except sqlite3.Error as exc:
        return {'exists': True, 'error': str(exc), 'tables': []}
    finally:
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

def _json_tables(value, fallback_table):
    if isinstance(value, list):
        return {fallback_table: value}
    if isinstance(value, dict) and value and all(isinstance(rows, list) for rows in value.values()):
        return value
    raise ValueError('erwartet {"tabelle": [{"spalte": wert}]} oder eine Liste von Zeilen')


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
        command = config.get('command') or ''
        if not command:
            raise TestDataError('Für Datenbanken außer SQLite fehlt der Import-Befehl (z. B. psql "$DATABASE_URL" -f "$TESTDATA_FILE").')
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
                    tables = _json_tables(json.loads(text), re.sub(r'\W+', '_', os.path.splitext(item['name'])[0].split('-', 2)[-1]))
                    for table, rows in tables.items():
                        counts[table] = _insert_rows(connection, table, rows)
                    log(item['name'] + ' importiert: ' + ', '.join(name + ' (' + str(count) + ')' for name, count in counts.items() if name in tables) + '.')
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
