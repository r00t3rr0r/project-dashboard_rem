import json
import contextlib
import io
import os
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import dev_runtime  # noqa: E402
import dev_testdata  # noqa: E402
import storage_server  # noqa: E402

APP = '''
import http.server, os
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.end_headers(); self.wfile.write(b'ok')
    def log_message(self, *args):
        pass
http.server.HTTPServer(('127.0.0.1', int(os.environ['PORT'])), Handler).serve_forever()
'''


def sqlite_bytes(statements):
    handle, path = tempfile.mkstemp(suffix='.sqlite')
    os.close(handle)
    connection = sqlite3.connect(path)
    connection.executescript(statements)
    connection.close()
    with open(path, 'rb') as stream:
        data = stream.read()
    os.unlink(path)
    return data


class TestDataTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = os.path.join(self.tmp.name, 'store')
        self.work = os.path.join(self.tmp.name, 'work')
        os.makedirs(os.path.join(self.work, 'data'))
        with open(os.path.join(self.work, 'app.py'), 'w') as handle:
            handle.write(APP)
        subprocess.run(['git', 'init', '-q'], cwd=self.work, check=True)
        subprocess.run(['git', 'add', '-A'], cwd=self.work, check=True)

    def tearDown(self):
        dev_runtime.stop_all()
        self.tmp.cleanup()

    def boot(self, setup_command='', reset=False):
        dev_runtime.start('session-td01', self.work, sys.executable + ' app.py', setup_command=setup_command,
                          reset_setup=reset, testdata=dev_testdata.for_runtime(self.store, 'session-td01'))
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            state = dev_runtime.status('session-td01')
            if state['state'] in ('running', 'failed'):
                return state
            time.sleep(0.2)
        raise AssertionError('Zeitüberschreitung')

    def rows(self, sql):
        connection = sqlite3.connect(os.path.join(self.work, 'data', 'app.sqlite'))
        try:
            return connection.execute(sql).fetchall()
        finally:
            connection.close()

    def test_selectively_deletes_tables_and_views_only_from_the_stopped_test_database(self):
        sid = 'session-td01'
        config = {'target': 'data/app.sqlite', 'engine': 'sqlite'}
        path = os.path.join(self.work, config['target'])
        with contextlib.closing(sqlite3.connect(path)) as connection:
            connection.executescript('CREATE TABLE "odd name" (id INTEGER); INSERT INTO "odd name" VALUES (1);'
                                     'CREATE TABLE keep (id INTEGER); INSERT INTO keep VALUES (2);'
                                     'CREATE INDEX ix ON "odd name"(id);'
                                     'CREATE VIEW v AS SELECT * FROM "odd name";')
        schema = dev_testdata.inspect(self.work, config['target'])
        self.assertEqual(schema['views'], ['v'])
        selected = [{'type': 'table', 'name': 'odd name'}, {'type': 'view', 'name': 'v'}]
        with self.assertRaises(dev_testdata.TestDataError):
            dev_testdata.delete_objects(self.work, config, config['target'], selected + [{'type': 'table', 'name': 'missing'}])
        self.assertEqual(self.rows('SELECT id FROM "odd name"'), [(1,)])
        with self.assertRaises(dev_testdata.TestDataError):
            dev_testdata.delete_objects(self.work, config, 'data/other.sqlite', selected)
        outside = os.path.join(self.tmp.name, 'outside.sqlite')
        with contextlib.closing(sqlite3.connect(outside)) as connection:
            connection.execute('CREATE TABLE private_data (id INTEGER)')
        os.symlink(outside, os.path.join(self.work, 'data', 'link.sqlite'))
        with self.assertRaises(dev_testdata.TestDataError):
            dev_testdata.delete_objects(self.work, {'target': 'data/link.sqlite'}, 'data/link.sqlite',
                                        [{'type': 'table', 'name': 'private_data'}])
        self.assertEqual(self.boot()['state'], 'running')
        with self.assertRaises(dev_runtime.RuntimeError_):
            with dev_runtime.stopped_session(sid):
                dev_testdata.delete_objects(self.work, config, config['target'], selected)
        dev_runtime.stop(sid)
        with dev_runtime.stopped_session(sid):
            dev_testdata.delete_objects(self.work, config, config['target'], selected)
        self.assertEqual(self.rows('SELECT id FROM keep'), [(2,)])
        self.assertEqual(self.rows("SELECT name FROM sqlite_master WHERE name IN ('odd name', 'v', 'ix')"), [])
        with dev_runtime.stopped_session(sid):
            dev_testdata.delete_objects(self.work, config, config['target'], [{'type': 'table', 'name': 'keep'}])
        self.assertEqual(dev_testdata.inspect(self.work, config['target'])['tables'], [])

    def test_stop_waits_for_in_progress_database_preparation(self):
        started, release, stopped = threading.Event(), threading.Event(), threading.Event()
        errors = []

        def delayed_import(_runtime, _env, phase):
            if phase == 'base':
                started.set()
                if not release.wait(5):
                    raise AssertionError('Preparation was not released')

        def stop():
            try:
                dev_runtime.stop('session-td01')
            except Exception as exc:
                errors.append(exc)
            finally:
                stopped.set()

        with mock.patch.object(dev_runtime, '_import_testdata', side_effect=delayed_import):
            dev_runtime.start('session-td01', self.work, sys.executable + ' app.py', setup_command='true')
            self.assertTrue(started.wait(5))
            thread = threading.Thread(target=stop)
            thread.start()
            try:
                self.assertFalse(stopped.wait(0.2))
            finally:
                release.set()
                thread.join(10)
            self.assertTrue(stopped.is_set())
            self.assertEqual(errors, [])
            with dev_runtime.stopped_session('session-td01'):
                self.assertEqual(dev_runtime.status('session-td01')['state'], 'stopped')

    def test_delete_objects_route_uses_the_session_configuration_and_requires_admin(self):
        sid = 'session-td01'
        dev_testdata.configure(self.store, sid, target='data/app.sqlite')
        path = os.path.join(self.work, 'data', 'app.sqlite')
        with contextlib.closing(sqlite3.connect(path)) as connection:
            connection.execute('CREATE TABLE chosen (id INTEGER)')
        payload = {'sessionId': sid, 'target': 'data/app.sqlite', 'objects': [{'type': 'table', 'name': 'chosen'}]}
        body = json.dumps(payload).encode()
        handler = object.__new__(storage_server.StorageHandler)
        handler.headers = {'Content-Length': str(len(body))}
        handler.rfile = io.BytesIO(body)
        with mock.patch.object(handler, '_require_admin', return_value=True), \
                mock.patch.object(handler, '_send_json') as send, \
                mock.patch.object(storage_server, 'DEV_TESTDATA_DIR', self.store), \
                mock.patch.object(storage_server.dev_workspace, 'require_workspace', return_value=(self.work, {})):
            handler._handle_dev_post('/api/dev/testdata/delete-objects')
        self.assertEqual(send.call_args.args[0]['deleted'], payload['objects'])
        self.assertEqual(dev_testdata.inspect(self.work, 'data/app.sqlite')['tables'], [])
        handler.rfile = io.BytesIO(body)
        with mock.patch.object(handler, '_require_admin', return_value=False), \
                mock.patch.object(storage_server.dev_testdata, 'delete_objects') as delete:
            handler._handle_dev_post('/api/dev/testdata/delete-objects')
        delete.assert_not_called()

    def test_imports_uploaded_files_and_generators_into_the_test_database_without_committing_it(self):
        store, sid = self.store, 'session-td01'
        dev_testdata.configure(store, sid, target='data/app.sqlite')
        dev_testdata.add_upload(store, sid, 'basis.sqlite', sqlite_bytes(
            'CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, role TEXT);'
            'CREATE TABLE projects (id INTEGER PRIMARY KEY, owner INTEGER REFERENCES users(id), title TEXT);'
            "INSERT INTO users VALUES (1, 'alt@test', 'user');"), mode='replace')
        dev_testdata.add_upload(store, sid, 'extra.sql', b"INSERT INTO users VALUES (2, 'sql@test', 'user');")
        dev_testdata.add_upload(store, sid, 'daten.json', json.dumps({'projects': [{'id': 1, 'owner': 1, 'title': 'Alpha'}],
                                                                       'tags': [{'name': 'x', 'meta': {'a': 1}}]}).encode())
        dev_testdata.add_upload(store, sid, 'users.csv', b'id,email,role\n3,csv@test,admin\n')
        dev_testdata.add_upload(store, sid, 'mehr.sqlite', sqlite_bytes(
            "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, role TEXT); INSERT INTO users VALUES (4, 'merge@test', 'user');"), mode='merge')
        dev_testdata.add_script(store, sid, 'generator', (
            'import os, sqlite3\n'
            'c = sqlite3.connect(os.environ["TESTDB_PATH"])\n'
            'c.executemany("INSERT INTO projects (owner, title) VALUES (?, ?)", [(1, "P%d" % i) for i in range(500)])\n'
            'c.commit()\n'))
        # A complete database is authoritative: the seed command would overwrite it and is skipped.
        seed = (sys.executable + ' -c "import sqlite3; c=sqlite3.connect(\'data/app.sqlite\'); '
                'c.execute(\'DELETE FROM users\'); c.execute(\'INSERT INTO users VALUES (9, \\"seed@test\\", \\"admin\\")\'); c.commit()"')
        state = self.boot(setup_command=seed)
        self.assertEqual((state['state'], state['setupState']), ('running', 'done'), state.get('error'))
        self.assertEqual([row[0] for row in self.rows('SELECT email FROM users ORDER BY id')],
                         ['alt@test', 'sql@test', 'csv@test', 'merge@test'])
        self.assertTrue(any('Vorbereitungsbefehl übersprungen' in entry['text'] for entry in state['logs']))
        self.assertEqual(state['testdata']['complete']['missing'], [])
        self.assertEqual(self.rows('SELECT COUNT(*) FROM projects')[0][0], 501)
        self.assertEqual(self.rows('SELECT meta FROM tags')[0][0], '{"a": 1}')
        self.assertEqual(state['testdataSets'], 6)
        status = subprocess.run(['git', 'status', '--porcelain', '--untracked-files=all'], cwd=self.work, capture_output=True, text=True).stdout
        self.assertNotIn('app.sqlite', status)
        schema = dev_testdata.inspect(self.work, 'data/app.sqlite')
        self.assertEqual({table['name']: table['rows'] for table in schema['tables']}, {'projects': 501, 'tags': 1, 'users': 4})
        self.assertEqual(next(t for t in schema['tables'] if t['name'] == 'projects')['foreignKeys'][0]['table'], 'users')
        content, name = dev_testdata.export(self.work, 'data/app.sqlite')
        self.assertTrue(content.startswith(b'SQLite format 3\x00'))
        self.assertEqual(name, 'app.sqlite')
        self.assertIn('data/app.sqlite', dev_testdata.detect_targets(self.work))
        dev_runtime.stop('session-td01')
        self.assertEqual(self.boot(setup_command=seed)['setupState'], 'skipped')

    def test_failing_import_stops_the_preparation_and_bad_uploads_are_rejected(self):
        store, sid = self.store, 'session-td01'
        with self.assertRaises(dev_testdata.TestDataError):
            dev_testdata.add_upload(store, sid, 'kaputt.sqlite', b'keine datenbank')
        with self.assertRaises(dev_testdata.TestDataError):
            dev_testdata.add_upload(store, sid, 'bild.png', b'x')
        with self.assertRaises(dev_testdata.TestDataError):
            dev_testdata.configure(store, sid, target='../ausserhalb.sqlite')
        dev_testdata.configure(store, sid, target='data/app.sqlite')
        dev_testdata.add_upload(store, sid, 'fehler.sql', b'INSERT INTO gibtsnicht VALUES (1);')
        state = self.boot()
        self.assertEqual((state['state'], state['setupState']), ('failed', 'failed'))
        self.assertIn('fehler.sql', state['error'])

    def test_other_databases_are_filled_by_the_import_command(self):
        store, sid = self.store, 'session-td01'
        dev_testdata.configure(store, sid, engine='command', command='cat "$TESTDATA_FILE" >> data/imported.txt')
        dev_testdata.add_upload(store, sid, 'dump.sql', b'INSERT INTO t VALUES (1);\n')
        state = self.boot()
        self.assertEqual(state['state'], 'running', state.get('error'))
        with open(os.path.join(self.work, 'data', 'imported.txt')) as handle:
            self.assertEqual(handle.read(), 'INSERT INTO t VALUES (1);\n')

    def test_missing_external_import_command_can_be_corrected_to_sqlite(self):
        store, sid = self.store, 'session-td01'
        dev_testdata.configure(store, sid, target='data/app.sqlite', engine='command')
        dev_testdata.add_upload(store, sid, 'base.sqlite',
                                sqlite_bytes('CREATE TABLE records (id INTEGER PRIMARY KEY); INSERT INTO records VALUES (42);'))
        state = self.boot()
        self.assertEqual((state['state'], state['setupState']), ('failed', 'failed'))
        self.assertIn('Zieldatenbank', state['error'])
        self.assertIn('SQLite', state['error'])
        self.assertFalse(os.path.exists(os.path.join(self.work, 'data', 'app.sqlite')))
        dev_testdata.configure(store, sid, engine='sqlite')
        state = self.boot()
        self.assertEqual((state['state'], state['setupState']), ('running', 'done'), state.get('error'))
        self.assertEqual(self.rows('SELECT id FROM records'), [(42,)])


    def test_generator_trial_runs_on_a_copy_and_reports_rows_and_errors(self):
        connection = sqlite3.connect(os.path.join(self.work, 'data', 'app.sqlite'))
        connection.executescript("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT); INSERT INTO users VALUES (1, 'a@test');")
        connection.close()
        good = ('import os, sqlite3\nc = sqlite3.connect(os.environ["TESTDB_PATH"])\n'
                'c.executemany("INSERT INTO users (email) VALUES (?)", [("u%d@test" % i,) for i in range(200)])\nc.commit()\nprint("200 Nutzer")\n')
        result = dev_testdata.try_script(self.work, 'data/app.sqlite', good, 'python', dev_runtime.isolated_env(0))
        self.assertTrue(result['ok'], result['output'])
        self.assertEqual(result['tables'], [{'name': 'users', 'rows': 201, 'added': 200}])
        self.assertIn('200 Nutzer', result['output'])
        self.assertEqual(dev_testdata.inspect(self.work, 'data/app.sqlite')['tables'][0]['rows'], 1)
        bad = dev_testdata.try_script(self.work, 'data/app.sqlite', 'import sqlite3\nraise ValueError("kaputt")\n', 'python', dev_runtime.isolated_env(0))
        self.assertFalse(bad['ok'])
        self.assertIn('ValueError: kaputt', bad['output'])


    def test_missing_standard_imports_are_added_and_syntax_errors_stop_early(self):
        script = '#!/usr/bin/env python3\n"""Seed."""\ncon = sqlite3.connect(os.path.join("data", "app.sqlite"))\ncon.execute("CREATE TABLE IF NOT EXISTS t (v TEXT)")\ncon.execute("INSERT INTO t VALUES (?)", (json.dumps({"a": 1}),))\ncon.commit()\n'
        fixed, added = dev_testdata.fix_python_imports(script)
        self.assertEqual(added, ['os', 'json', 'sqlite3'])
        self.assertTrue(fixed.startswith('#!/usr/bin/env python3\n"""Seed."""\nimport os\n'))
        self.assertEqual(dev_testdata.fix_python_imports('import sqlite3 as db\nfrom datetime import datetime\ndb.connect("x")\ndatetime.now()\n')[1], [])
        dev_runtime.start('session-td01', self.work, sys.executable + ' app.py', setup_script={'language': 'python', 'content': script})
        state = self.wait_for_state('session-td01')
        self.assertEqual((state['state'], state['setupState']), ('running', 'done'), state.get('error'))
        self.assertTrue(any('fehlende Importe ergänzt: os, json, sqlite3' in entry['text'] for entry in state['logs']))
        self.assertEqual(self.rows('SELECT v FROM t'), [('{"a": 1}',)])
        dev_runtime.stop('session-td01')
        dev_runtime.start('session-td01', self.work, sys.executable + ' app.py', setup_script={'language': 'python', 'content': 'def x(:\n  pass\n'})
        state = self.wait_for_state('session-td01')
        self.assertEqual(state['setupState'], 'failed')
        self.assertIn('Syntaxfehler in Zeile 1', state['error'])
        trial = dev_testdata.try_script(self.work, '', 'print(json.dumps([1]))\n', 'python', dev_runtime.isolated_env(0))
        self.assertTrue(trial['ok'], trial['output'])
        self.assertTrue(trial['content'].startswith('import json\n'))

    def wait_for_state(self, session):
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            state = dev_runtime.status(session)
            if state['state'] in ('running', 'failed'):
                return state
            time.sleep(0.2)
        raise AssertionError('Zeitüberschreitung')


    def test_a_complete_database_is_kept_with_indexes_and_the_login_script_only_adds(self):
        store, sid = self.store, 'session-td01'
        dev_testdata.configure(store, sid, target='data/app.sqlite')
        dev_testdata.add_upload(store, sid, 'voll.sql', (
            'CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT); CREATE INDEX idx_value ON kv_store(value);'
            'CREATE TABLE audit (id INTEGER PRIMARY KEY, msg TEXT);'
            "INSERT INTO kv_store VALUES ('pd_projects', '[1,2,3]'), ('pd_employees', '[{\"id\": \"emp-1\"}]');"
            "INSERT INTO audit (msg) VALUES ('a'), ('b');").encode())
        self.assertEqual(dev_testdata.load(store, sid)['datasets'][0]['mode'], 'replace')
        logins = {'language': 'python', 'content': (
            'c = sqlite3.connect("data/app.sqlite")\n'
            'emps = json.loads(c.execute("SELECT value FROM kv_store WHERE key=\'pd_employees\'").fetchone()[0])\n'
            'emps[0]["auth"] = {"login": {"username": "pruef.admin"}}\n'
            'c.execute("UPDATE kv_store SET value=? WHERE key=\'pd_employees\'", (json.dumps(emps),))\nc.commit()\n')}
        dev_runtime.start('session-td01', self.work, sys.executable + ' app.py', setup_command='python3 -c "raise SystemExit(5)"',
                          setup_script=logins, testdata=dev_testdata.for_runtime(store, sid))
        state = self.wait_for_state('session-td01')
        self.assertEqual(state['state'], 'running', state.get('error'))
        self.assertEqual(self.rows("SELECT value FROM kv_store WHERE key='pd_projects'"), [('[1,2,3]',)])
        self.assertIn('pruef.admin', self.rows("SELECT value FROM kv_store WHERE key='pd_employees'")[0][0])
        self.assertEqual(self.rows('SELECT COUNT(*) FROM audit'), [(2,)])
        self.assertEqual(self.rows("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_value'"), [('idx_value',)])
        complete = state['testdata']['complete']
        self.assertEqual((complete['tables'], complete['rows'], complete['missing'], complete['fewer'], complete['changed']), (2, 4, [], [], ['kv_store']))
        self.assertEqual(complete['changedRows'], {'kv_store': 1})
        dev_runtime.stop('session-td01')
        wipe = {'language': 'python', 'content': 'c = sqlite3.connect("data/app.sqlite")\nc.execute("DELETE FROM audit")\nc.commit()\n'}
        dev_runtime.start('session-td01', self.work, sys.executable + ' app.py', setup_script=wipe, testdata=dev_testdata.for_runtime(store, sid))
        state = self.wait_for_state('session-td01')
        self.assertEqual(state['testdata']['complete']['fewer'], ['audit'])
        self.assertTrue(any('hat Daten der importierten Datenbank entfernt' in entry['text'] for entry in state['logs']))


    def test_a_json_file_becomes_a_complete_database_in_the_project_schema_or_as_new_tables(self):
        store, sid = self.store, 'session-td01'
        with open(os.path.join(self.work, 'data', 'app.sqlite'), 'wb') as handle:
            handle.write(sqlite_bytes(
                'CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL, updatedAt TEXT NOT NULL);'
                'CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL);'
                "INSERT INTO kv_store VALUES ('pd_projects', '[]', 'x'), ('pd_calendar_events', '[]', 'x'), ('pd_theme', 'light', 'x');"
                "INSERT INTO users VALUES (1, 'alt');"))
        payload = {'projects': [{'id': 'p1'}, {'id': 'p2'}], 'calendarEvents': [{'id': 'c1'}], 'users': [{'id': 7, 'name': 'Neu', 'email': 'n@x.de'}],
                   'orders': [{'id': 1, 'userId': 7, 'total': 9.5, 'items': [{'sku': 'A', 'qty': 2}, {'sku': 'B', 'qty': 1}]}]}
        upload = dev_testdata.add_upload(store, sid, 'project-data.json', json.dumps(payload).encode())
        result = dev_testdata.convert_json(store, sid, upload['id'], self.work)
        report = result['report']
        self.assertEqual((report['strategy'], report['reference']), ('mixed', 'data/app.sqlite'))
        self.assertEqual([(entry['key'], entry['status']) for entry in report['kv']['entries']], [('pd_projects', 'ersetzt'), ('pd_calendar_events', 'ersetzt')])
        self.assertEqual(report['kv']['kept'], ['pd_theme'])
        self.assertEqual([item['kind'] for item in result['datasets']], ['sqlite'])
        self.assertEqual((result['dataset']['mode'], result['config']['target']), ('replace', 'data/app.sqlite'))

        state = self.boot()
        self.assertEqual(state['state'], 'running', state.get('error'))
        self.assertEqual(self.rows("SELECT key, value FROM kv_store ORDER BY key"),
                         [('pd_calendar_events', '[{"id":"c1"}]'), ('pd_projects', '[{"id":"p1"},{"id":"p2"}]'), ('pd_theme', 'light')])
        self.assertEqual(self.rows('SELECT id, name, email FROM users'), [(7, 'Neu', 'n@x.de')])
        self.assertEqual(self.rows('SELECT id, userId, total FROM orders'), [(1, 7, 9.5)])
        self.assertEqual(self.rows('SELECT sku, qty, order_id FROM orders_items ORDER BY sku'), [('A', 2, 1), ('B', 1, 1)])
        foreign = {(row[3], row[2]) for table in ('orders', 'orders_items') for row in self.rows("SELECT * FROM pragma_foreign_key_list('" + table + "')")}
        self.assertEqual(foreign, {('userId', 'users'), ('order_id', 'orders')})

        _database, report = dev_testdata.build_from_json(json.dumps({'exportedAt': 'heute', 'data': {'teams': [{'id': 'a', 'size': 3}], 'theme': 'dark'}}), 'x.json')
        self.assertEqual((report['strategy'], report['summary']), ('generic', {'teams': 1, 'key_value': 1}))
        self.assertIn('Hülle „data“ entpackt', report['notes'][0])
        with self.assertRaises(dev_testdata.TestDataError):
            dev_testdata.build_from_json(b'{kaputt', 'x.json')

        # The dashboard's own export has metadata next to the data; merged, it keeps rows and replaces known entries.
        dev_runtime.stop('session-td01')
        export = {'version': '1.0', 'exportedAt': '2026-12-08T00:53:06Z', 'projects': [{'id': 'p9'}], 'teamChatMessages': [{'id': 'm1', 'text': 'Hallo'}]}
        dev_testdata.add_upload(store, sid, 'projekt-dashboard-export.json', json.dumps(export).encode(), 'merge')
        state = self.boot()
        self.assertEqual(state['state'], 'running', state.get('error'))
        self.assertEqual(self.rows("SELECT value FROM kv_store WHERE key='pd_projects'"), [('[{"id":"p9"}]',)])
        self.assertEqual(self.rows('SELECT id, text FROM teamChatMessages'), [('m1', 'Hallo')])
        self.assertEqual(self.rows('SELECT COUNT(*) FROM orders_items'), [(2,)])
        self.assertTrue(any('Metadaten version, exportedAt ignoriert' in entry['text'] for entry in state['logs']))

    def test_the_running_app_is_checked_against_the_test_database_even_for_short_connections(self):
        app = (
            'import http.server, os, sqlite3\n'
            'DB = os.environ.get("APP_DB", "data/app.sqlite")\n'
            'class H(http.server.BaseHTTPRequestHandler):\n'
            '    def do_GET(self):\n'
            '        c = sqlite3.connect(DB); c.execute("SELECT 1"); c.close()\n'
            '        self.send_response(200); self.end_headers(); self.wfile.write(b"ok")\n'
            '    def log_message(self, *a):\n'
            '        pass\n'
            'http.server.HTTPServer(("127.0.0.1", int(os.environ["PORT"])), H).serve_forever()\n')
        with open(os.path.join(self.work, 'dbapp.py'), 'w') as handle:
            handle.write(app)
        outside = os.path.join(self.tmp.name, 'produktion.sqlite')
        dev_testdata.configure(self.store, 'session-td01', target='data/app.sqlite')
        results = {}
        for name, env in (('test', {}), ('andere', {'APP_DB': 'data/other.sqlite'}), ('extern', {'APP_DB': outside})):
            dev_runtime.start('session-td01', self.work, sys.executable + ' dbapp.py', env=env,
                              testdata=dev_testdata.for_runtime(self.store, 'session-td01'))
            self.assertEqual(self.wait_for_state('session-td01')['state'], 'running')
            results[name] = dev_runtime.probe_db('session-td01', 1.0)
            dev_runtime.stop('session-td01')
        self.assertEqual((results['test']['verdict'], results['test']['files']), ('connected', ['data/app.sqlite']))
        self.assertEqual((results['andere']['verdict'], results['andere']['files']), ('other', ['data/other.sqlite']))
        self.assertEqual(results['extern']['verdict'], 'outside')
        self.assertEqual(results['extern']['outside'], [os.path.realpath(outside)])
        status = subprocess.run(['git', 'status', '--porcelain', '--untracked-files=all'], cwd=self.work, capture_output=True, text=True).stdout
        self.assertNotIn('.pd-testdata', status)
        info = dev_testdata.connection_config(self.work, {'target': 'data/app.sqlite', 'engine': 'sqlite'}, {'DATABASE_URL': 'postgresql://app:geheim@db.local:6543/shop'})
        self.assertEqual(info['references'][0]['path'], 'dbapp.py')
        self.assertEqual({key: info['urls'][0][key] for key in ('system', 'host', 'port', 'database', 'source')},
                         {'system': 'PostgreSQL', 'host': 'db.local', 'port': 6543, 'database': 'shop', 'source': 'Testumgebung'})
        self.assertNotIn('geheim', json.dumps(info))


if __name__ == '__main__':
    unittest.main()
