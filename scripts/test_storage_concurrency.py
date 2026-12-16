import json
import hashlib
import http.client
import os
import sys
import tempfile
import threading
import unittest
from unittest import mock
import urllib.parse
import urllib.request
import urllib.error
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

import storage_server as storage


class GitHubCommitQueryTest(unittest.TestCase):
    def test_commit_query_time_filters_and_existing_defaults(self):
        handler = object.__new__(storage.StorageHandler)
        handler.headers = {'X-GitHub-Token': 'test-token'}
        queries = [
            ('owner=acme&repo=app', {'per_page': ['100'], 'page': ['1']}),
            ('owner=acme&repo=app&page=2&per_page=50&since=2026-11-16T12%3A00%3A00Z&until=2026-11-17T12%3A00%3A00Z',
             {'per_page': ['50'], 'page': ['2'], 'since': ['2026-11-16T12:00:00Z'], 'until': ['2026-11-17T12:00:00Z']}),
        ]
        for query, expected in queries:
            with self.subTest(query=query), mock.patch.object(handler, '_proxy_github_json') as proxy:
                handler._handle_github_commits_get(urllib.parse.urlparse('/api/github/commits?' + query))
                endpoint, token = proxy.call_args.args
                self.assertEqual(urllib.parse.urlparse(endpoint).path, '/repos/acme/app/commits')
                self.assertEqual(urllib.parse.parse_qs(urllib.parse.urlparse(endpoint).query), expected)
                self.assertEqual(token, 'test-token')

    def test_missing_repository_rejected(self):
        handler = object.__new__(storage.StorageHandler)
        with mock.patch.object(handler, '_send_json') as send:
            handler._handle_github_commits_get(urllib.parse.urlparse('/api/github/commits?owner=acme'))
            self.assertEqual(send.call_args.kwargs['status'], 400)

    def test_single_commit_returns_only_file_names_and_truncated_patches(self):
        handler = object.__new__(storage.StorageHandler)
        handler.headers = {'X-GitHub-Token': 'test-token'}
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.read.return_value = json.dumps({'sha': 'a' * 40, 'author': {'login': 'x'}, 'files': [
            {'filename': 'modules/calendar.js', 'status': 'modified', 'patch': 'x' * (storage.GITHUB_COMMIT_PATCH_LIMIT + 10), 'raw_url': 'u'},
            {'filename': 'big.bin', 'status': 'added'}]}).encode()
        with mock.patch.object(storage.urllib.request, 'urlopen', return_value=response) as urlopen, \
                mock.patch.object(handler, '_send_json') as send:
            handler._handle_github_commit_get(urllib.parse.urlparse('/api/github/commit?owner=acme&repo=app&sha=' + 'a' * 40))
        request = urlopen.call_args.args[0]
        self.assertEqual(urllib.parse.urlparse(request.full_url).path, '/repos/acme/app/commits/' + 'a' * 40)
        self.assertEqual(request.get_header('Authorization'), 'token test-token')
        body = send.call_args.args[0]
        self.assertEqual(set(body), {'sha', 'files'})
        self.assertEqual(len(body['files'][0]['patch']), storage.GITHUB_COMMIT_PATCH_LIMIT)
        self.assertEqual(body['files'][1], {'filename': 'big.bin', 'status': 'added', 'patch': ''})

    def test_single_commit_rejects_invalid_sha_or_repository(self):
        handler = object.__new__(storage.StorageHandler)
        handler.headers = {}
        for query in ('owner=acme&repo=app&sha=main', 'owner=acme&repo=a/b&sha=' + 'a' * 40):
            with self.subTest(query=query), mock.patch.object(handler, '_send_json') as send, \
                    mock.patch.object(storage.urllib.request, 'urlopen') as urlopen:
                handler._handle_github_commit_get(urllib.parse.urlparse('/api/github/commit?' + query))
                self.assertEqual(send.call_args.kwargs['status'], 400)
                urlopen.assert_not_called()

    def test_project_knowledge_ollama_rejects_truncated_or_interrupted_streams(self):
        handler = object.__new__(storage.StorageHandler)
        for pieces in ([{'response': 'Teil', 'done': True, 'done_reason': 'length'}],
                       [{'response': 'Teil'}]):
            response = mock.MagicMock()
            response.__enter__.return_value = response
            response.__iter__.return_value = iter((json.dumps(piece) + '\n').encode() for piece in pieces)
            with self.subTest(pieces=pieces), mock.patch.object(storage, 'OLLAMA_BASE_URLS', ['http://localhost:11434']), \
                    mock.patch.object(storage.urllib.request, 'urlopen', return_value=response) as urlopen:
                with self.assertRaises(RuntimeError):
                    handler._call_ollama('model', 'prompt', require_complete=True)
                payload = json.loads(urlopen.call_args.args[0].data)
                self.assertFalse(payload['truncate'])
                self.assertFalse(payload['think'])
                self.assertEqual(payload['options']['num_ctx'], 8192)

    def test_project_knowledge_stream_does_not_retry_after_partial_output(self):
        handler = object.__new__(storage.StorageHandler)
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.__iter__.return_value = iter([b'{"response":"Teil"}\n'])
        chunks = []
        with mock.patch.object(storage, 'OLLAMA_BASE_URLS', ['http://first', 'http://second']), \
                mock.patch.object(storage.urllib.request, 'urlopen', return_value=response) as urlopen:
            with self.assertRaisesRegex(RuntimeError, 'vorzeitig'):
                handler._call_ollama('model', 'prompt', require_complete=True, on_chunk=chunks.append)
        self.assertEqual(chunks, ['Teil'])
        self.assertEqual(urlopen.call_count, 1)

    def test_project_knowledge_allows_longer_context_and_generation_timeout(self):
        handler = object.__new__(storage.StorageHandler)
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.__iter__.return_value = iter([b'{"response":"Fertig","done":true}\n'])
        with mock.patch.object(storage, 'OLLAMA_BASE_URLS', ['http://localhost:11434']), \
                mock.patch.object(storage.urllib.request, 'urlopen', return_value=response) as urlopen:
            self.assertEqual(handler._call_ollama('model', 'prompt', max_tokens=4096, require_complete=True,
                                                   num_ctx=16384, timeout=900)[0], 'Fertig')
        payload = json.loads(urlopen.call_args.args[0].data)
        self.assertEqual(payload['options']['num_predict'], 4096)
        self.assertEqual(payload['options']['num_ctx'], 16384)
        self.assertEqual(urlopen.call_args.kwargs['timeout'], 900)

    def test_tailscale_instance_header_selects_tailscale_ollama(self):
        handler = object.__new__(storage.StorageHandler)
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.__iter__.return_value = iter([b'{"response":"Hallo","done":true}\n'])
        response.read.return_value = b'{"models":[{"name":"ts-model"}]}'
        with mock.patch.object(storage, 'OLLAMA_BASE_URLS', ('http://default',)), \
                mock.patch.object(storage, 'OLLAMA_TAILSCALE_URLS', ('http://100.68.192.31:11434',)), \
                mock.patch.object(storage.urllib.request, 'urlopen', return_value=response) as urlopen:
            handler.headers = {'X-Ollama-Instance': 'tailscale'}
            self.assertEqual(handler._call_ollama('model', 'prompt')[0], 'Hallo')
            self.assertEqual(handler._check_ai_health()['ollamaBaseUrl'], 'http://100.68.192.31:11434')
            handler.headers = {}
            self.assertEqual(handler._check_ai_health()['ollamaBaseUrl'], 'http://default')
        self.assertEqual([call.args[0].full_url for call in urlopen.call_args_list], [
            'http://100.68.192.31:11434/api/generate', 'http://100.68.192.31:11434/api/tags', 'http://default/api/tags'])

    def test_instance_status_reports_active_requests_and_loaded_models(self):
        handler = object.__new__(storage.StorageHandler)
        handler.headers = {'X-Ollama-Instance': 'tailscale-2'}
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.read.return_value = b'{"models":[{"name":"qwen3:8b"}]}'
        seen = {}

        def generate(model, prompt, **kwargs):
            seen.update({item['id']: item for item in handler._ollama_instances_status()['instances']})
            return 'ok', ['ok']

        def urlopen(request, timeout=None):
            if request.full_url.startswith('http://offline'):
                raise OSError('connection refused')
            return response

        with mock.patch.object(storage, 'OLLAMA_BASE_URLS', ('http://offline',)), \
                mock.patch.object(storage, 'OLLAMA_TAILSCALE_2_URLS', ('http://100.95.253.36:11434',)), \
                mock.patch.object(storage.urllib.request, 'urlopen', side_effect=urlopen), \
                mock.patch.object(handler, '_generate_ollama', side_effect=generate):
            handler._call_ollama('model', 'prompt')
            after = {item['id']: item for item in handler._ollama_instances_status()['instances']}
        self.assertEqual((seen['tailscale-2']['busy'], seen['tailscale-2']['activeRequests']), (True, 1))
        self.assertEqual(seen['tailscale-2']['loadedModels'], ['qwen3:8b'])
        self.assertFalse(seen['local']['busy'])
        self.assertFalse(seen['local']['reachable'])
        self.assertEqual(after['tailscale-2']['activeRequests'], 0)

    def test_simultaneous_status_readers_share_probes_but_receive_fresh_activity(self):
        handler = object.__new__(storage.StorageHandler)
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.read.return_value = b'{"models":[]}'
        with mock.patch.dict(storage.OLLAMA_STATUS_CACHE, {}, clear=True), \
                mock.patch.dict(storage.OLLAMA_ACTIVE_REQUESTS, {'local': 0}, clear=True), \
                mock.patch.object(storage.urllib.request, 'urlopen', return_value=response) as urlopen:
            with ThreadPoolExecutor(max_workers=8) as executor:
                snapshots = list(executor.map(lambda _: handler._ollama_instances_status(), range(8)))
            self.assertEqual(urlopen.call_count, len(storage.OLLAMA_INSTANCE_IDS))
            self.assertTrue(all(not snapshot['instances'][0]['busy'] for snapshot in snapshots))
            storage.OLLAMA_ACTIVE_REQUESTS['local'] = 3
            latest = handler._ollama_instances_status()['instances'][0]
            self.assertEqual((latest['activeRequests'], latest['busy']), (3, True))
            self.assertEqual(urlopen.call_count, len(storage.OLLAMA_INSTANCE_IDS))


class StorageConcurrencyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_dir = tempfile.TemporaryDirectory()
        data_dir = cls.temp_dir.name
        storage.DB_PATH = os.path.join(data_dir, 'test.sqlite')
        storage.BACKUP_PATH = os.path.join(data_dir, 'backup.sqlite')
        storage.BACKUP_JSON_PATH = os.path.join(data_dir, 'backup.json')
        storage.BACKUP_STAMP_PATH = os.path.join(data_dir, 'backup.stamp')
        storage.KV_SNAPSHOT_PATH = os.path.join(data_dir, 'snapshot.json')
        storage.KV_SNAPSHOT_GZIP_PATH = storage.KV_SNAPSHOT_PATH + '.gz'
        storage.TASK_ATTACHMENT_DIR = os.path.join(data_dir, 'task-attachments')
        storage.KV_SNAPSHOT_METADATA = None
        storage.KV_SNAPSHOT_REVISION = 0
        storage.BACKUP_DELAY_SECONDS = 60
        storage.AUTH_ATTEMPTS.clear()

        connection = storage.open_db_connection(storage.DB_PATH)
        connection.execute(
            'CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL, updatedAt TEXT NOT NULL)'
        )
        connection.execute('INSERT INTO kv_store VALUES (?, ?, ?)', ('pd_employees', json.dumps([{
            'id': 'test-admin', 'auth': {'accessLevel': 'admin', 'login': {
                'enabled': True, 'username': 'test.admin',
                'passwordHash': hashlib.sha256(b'test-password').hexdigest()
            }}
        }]), storage.utc_now_iso_z()))
        connection.commit()
        connection.close()

        cls.server = storage.DashboardHTTPServer(('127.0.0.1', 0), storage.StorageHandler)
        cls.base_url = 'http://127.0.0.1:' + str(cls.server.server_address[1])
        cls.server_thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.server_thread.start()
        cls.cookie = cls.login_cookie(False)

    @classmethod
    def login_cookie(cls, remember):
        request = urllib.request.Request(cls.base_url + '/api/auth/login', data=json.dumps({
            'username': 'test.admin', 'password': 'test-password', 'remember': remember
        }).encode(), headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.headers['Set-Cookie']

    @classmethod
    def employee_cookie(cls):
        request = urllib.request.Request(cls.base_url + '/api/auth/login', data=json.dumps({
            'username': 'test.employee', 'password': 'employee-password', 'remember': False
        }).encode(), headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.headers['Set-Cookie']

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.server_thread.join(timeout=3)
        with storage.BACKUP_SCHEDULE_LOCK:
            if storage.BACKUP_TIMER is not None:
                storage.BACKUP_TIMER.cancel()
                storage.BACKUP_TIMER = None
        cls.temp_dir.cleanup()

    @classmethod
    def request_json(cls, method, path, payload=None, cookie=None, headers=None):
        body = None if payload is None else json.dumps(payload).encode('utf-8')
        use_default_cookie = cookie is None

        def send():
            request = urllib.request.Request(
                cls.base_url + path,
                data=body,
                method=method,
                headers={
                    'Content-Type': 'application/json',
                    'Cookie': (cookie or cls.cookie).split(';')[0],
                    **(headers or {})
                }
            )
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status, json.loads(response.read().decode('utf-8'))

        try:
            return send()
        except urllib.error.HTTPError as error:
            if not use_default_cookie or error.code != 401:
                raise
            cls.cookie = cls.login_cookie(False)
            return send()

    def test_authentication_required_and_pin_removed(self):
        for path in ('/api/kv', '/api/kv/stream?pin=1337', '/api/auth/session', '/api/auth/sessions',
                     '/api/hosting/checks', '/api/hosting/screenshot?projectId=p1',
                     '/api/ai/project-knowledge?projectId=p1', '/api/project-knowledge/runs?details=1',
                     '/api/project-knowledge/history?dashboard=1&projectId=p1'):
            request = urllib.request.Request(self.base_url + path, headers={'X-Admin-Pin': '1337'})
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(request, timeout=10)
            self.assertEqual(caught.exception.code, 401)

    def test_employee_cannot_change_authentication_or_roles_of_other_accounts(self):
        conn = storage.open_db_connection()
        old = conn.execute('SELECT value, updatedAt FROM kv_store WHERE key = ?', ('pd_employees',)).fetchone()
        employees = json.loads(old[0])
        employees[0]['github'] = {'privateAccessToken': 'admin-test-token'}
        employees[0]['aiKeys'] = {'openai': 'admin-test-key'}
        employees.append({'id': 'test-employee', 'name': 'Employee',
                          'auth': {'accessLevel': 'employee', 'login': {
                              'enabled': True, 'username': 'test.employee',
                              'passwordHash': hashlib.sha256(b'employee-password').hexdigest()}}})
        base = json.dumps(employees)
        conn.execute('UPDATE kv_store SET value=? WHERE key=?', (base, 'pd_employees'))
        conn.commit()
        conn.close()
        try:
            cookie = self.employee_cookie()
            for alteration in ('own-role', 'admin-password', 'delete-admin', 'admin-token', 'admin-ai-key', 'duplicate'):
                modified = json.loads(base)
                if alteration == 'own-role':
                    modified[1]['auth']['accessLevel'] = 'admin'
                elif alteration == 'admin-password':
                    modified[0]['auth']['login']['passwordHash'] = 'replacement'
                elif alteration == 'delete-admin':
                    modified.pop(0)
                elif alteration == 'admin-token':
                    modified[0]['github']['privateAccessToken'] = 'replacement'
                elif alteration == 'admin-ai-key':
                    modified[0]['aiKeys']['openai'] = 'replacement'
                else:
                    modified.append(modified[0])
                with self.subTest(alteration=alteration):
                    with self.assertRaises(urllib.error.HTTPError) as caught:
                        self.request_json('POST', '/api/kv', {'key': 'pd_employees', 'value': json.dumps(modified),
                                                              'baseValue': base}, cookie=cookie)
                    self.assertEqual(caught.exception.code, 403)
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.request_json('POST', '/api/kv', {'clear': True}, cookie=cookie)
            self.assertEqual(caught.exception.code, 403)

            modified = json.loads(base)
            modified[1]['currentActivity'] = 'Eigene Tätigkeit'
            status, result = self.request_json('POST', '/api/kv', {'key': 'pd_employees',
                'value': json.dumps(modified), 'baseValue': base}, cookie=cookie)
            self.assertEqual(status, 200)
            stale = json.loads(base)
            stale[1]['auth']['accessLevel'] = 'admin'
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.request_json('POST', '/api/kv', {'key': 'pd_employees', 'value': json.dumps(stale),
                                                      'baseValue': base}, cookie=cookie)
            self.assertEqual(caught.exception.code, 403)
            modified = json.loads(result['value'])
            modified[1]['auth']['login']['username'] = 'new.employee'
            modified[1]['auth']['login']['passwordHash'] = hashlib.sha256(b'new-password').hexdigest()
            status, result = self.request_json('POST', '/api/kv', {'key': 'pd_employees',
                'value': json.dumps(modified), 'baseValue': result['value']}, cookie=cookie)
            self.assertEqual(status, 200)
            request = urllib.request.Request(self.base_url + '/api/auth/login', data=json.dumps({
                'username': 'new.employee', 'password': 'new-password'
            }).encode(), headers={'Content-Type': 'application/json'})
            with urllib.request.urlopen(request, timeout=10) as response:
                self.assertEqual(response.status, 200)

            modified = json.loads(result['value'])
            modified[1]['auth']['accessLevel'] = 'admin'
            status, result = self.request_json('POST', '/api/kv', {'key': 'pd_employees',
                'value': json.dumps(modified), 'baseValue': result['value']})
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(result['value'])[1]['auth']['accessLevel'], 'admin')
        finally:
            conn = storage.open_db_connection()
            conn.execute('UPDATE kv_store SET value=?, updatedAt=? WHERE key=?', (*old, 'pd_employees'))
            conn.commit()
            conn.close()

    def test_knowledge_run_status_lifecycle_and_expiry(self):
        steps = [{'title': str(index), 'status': 'pending'} for index in range(7)]
        payload = {'runId': 'run-1', 'projectId': 'p1', 'percent': 23,
                   'message': 'Dateibaum laden', 'steps': steps, 'progressLabel': 'Schritt 5/7',
                   'elapsedSeconds': 73, 'percentBasis': 'sections', 'logs': 'Meldung ä', 'preview': 'Wissen 😀',
                   'previewTruncated': False, 'logsTruncated': True}
        self.request_json('POST', '/api/project-knowledge/runs', payload)
        runs = self.request_json('GET', '/api/project-knowledge/runs')[1]['runs']
        self.assertEqual(runs[0]['projectId'], 'p1')
        self.assertEqual(runs[0]['percent'], 23)
        self.assertEqual(runs[0]['runId'], 'run-1')
        self.assertNotIn('preview', runs[0])
        self.assertNotIn('logs', runs[0])
        details = self.request_json('GET', '/api/project-knowledge/runs?details=1')[1]['runs'][0]
        self.assertEqual(details['preview'], 'Wissen 😀')
        self.assertEqual(details['logs'], 'Meldung ä')
        self.assertTrue(details['logsTruncated'])
        self.assertEqual(details['elapsedSeconds'], 73)
        self.assertEqual(details['percentBasis'], 'sections')
        for field, value in [('preview', 'ä' * (5 * 1024 * 1024 + 1)),
                             ('logs', 'ä' * (128 * 1024 + 1)),
                             ('elapsedSeconds', True), ('percentBasis', 'invalid'), ('previewTruncated', 'true')]:
            with self.subTest(field=field), self.assertRaises(urllib.error.HTTPError) as caught:
                self.request_json('POST', '/api/project-knowledge/runs', {**payload, field: value})
            self.assertEqual(caught.exception.code, 400)
        with storage.KNOWLEDGE_RUN_LOCK:
            storage.KNOWLEDGE_RUNS[('test-admin', 'run-1')]['seen'] -= storage.KNOWLEDGE_RUN_TTL + 1
        self.assertEqual(self.request_json('GET', '/api/project-knowledge/runs')[1]['runs'], [])
        self.request_json('POST', '/api/project-knowledge/runs', payload)
        self.request_json('POST', '/api/project-knowledge/runs', {'runId': 'run-1', 'projectId': 'p1', 'finished': True})
        self.assertEqual(self.request_json('GET', '/api/project-knowledge/runs')[1]['runs'], [])

    def test_knowledge_workspace_status_and_draft_privacy(self):
        payload = {'runId': 'workspace-test', 'projectId': 'p1', 'kind': 'workspace',
                   'percent': 20, 'percentBasis': 'areas', 'message': '1 von 2 Rückfragen ausgefüllt',
                   'steps': [], 'interactions': [{'status': 'draft', 'question': 'Welche URL?', 'answer': ''}]}
        self.request_json('POST', '/api/project-knowledge/runs', {**payload, 'employeeName': 'Gefälscht'})
        runs = self.request_json('GET', '/api/project-knowledge/runs')[1]['runs']
        run = next(run for run in runs if run['runId'] == 'workspace-test')
        self.assertEqual(run['employeeId'], 'test-admin')
        self.assertNotEqual(run['employeeName'], 'Gefälscht')
        self.assertTrue(run['employeeName'])
        self.assertEqual(run['interactions'], payload['interactions'])
        self.assertEqual(run['percentBasis'], 'areas')
        for invalid in ({**payload, 'steps': [{'title': 'x', 'status': 'active'}]},
                        {**payload, 'interactions': [{'status': 'draft', 'question': 'x', 'answer': 'Entwurf'}]}):
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.request_json('POST', '/api/project-knowledge/runs', invalid)
            self.assertEqual(caught.exception.code, 400)
        self.request_json('POST', '/api/project-knowledge/runs',
                          {'runId': 'workspace-test', 'projectId': 'p1', 'finished': True})
        self.assertFalse(any(run['runId'] == 'workspace-test'
                             for run in self.request_json('GET', '/api/project-knowledge/runs')[1]['runs']))

    def test_project_knowledge_link_reads_only_the_project_file(self):
        project = {'id': 'knowledge-test', 'aiKnowledge': {'filePath': 'data/project-knowledge/test.md'}}
        conn = storage.open_db_connection()
        old = conn.execute('SELECT value, updatedAt FROM kv_store WHERE key = ?', ('pd_projects',)).fetchone()
        conn.execute('INSERT OR REPLACE INTO kv_store VALUES (?, ?, ?)',
                     ('pd_projects', json.dumps([project]), storage.utc_now_iso_z()))
        conn.commit()
        conn.close()
        try:
            with tempfile.TemporaryDirectory() as directory, mock.patch.object(storage, 'KNOWLEDGE_DIR', directory):
                with open(os.path.join(directory, 'test.md'), 'w', encoding='utf-8') as output:
                    output.write('# Projektwissen')
                request = urllib.request.Request(self.base_url + '/api/ai/project-knowledge?projectId=knowledge-test',
                                                 headers={'Cookie': self.cookie.split(';')[0]})
                with urllib.request.urlopen(request) as response:
                    self.assertEqual(response.read().decode('utf-8'), '# Projektwissen')
                    self.assertEqual(response.headers.get_content_type(), 'text/plain')
                project['aiKnowledge']['filePath'] = '/data/project-knowledge/test.md'
                conn = storage.open_db_connection()
                conn.execute('UPDATE kv_store SET value = ? WHERE key = ?', (json.dumps([project]), 'pd_projects'))
                conn.commit()
                conn.close()
                with urllib.request.urlopen(request) as response:
                    self.assertEqual(response.read().decode('utf-8'), '# Projektwissen')
                project['aiKnowledge']['filePath'] = 'data/project-knowledge/../test.md'
                conn = storage.open_db_connection()
                conn.execute('UPDATE kv_store SET value = ? WHERE key = ?', (json.dumps([project]), 'pd_projects'))
                conn.commit()
                conn.close()
                with self.assertRaises(urllib.error.HTTPError) as caught:
                    urllib.request.urlopen(request)
                self.assertEqual(caught.exception.code, 404)
                project['aiKnowledge']['filePath'] = '/data/project-knowledge/missing.md'
                conn = storage.open_db_connection()
                conn.execute('UPDATE kv_store SET value = ? WHERE key = ?', (json.dumps([project]), 'pd_projects'))
                conn.commit()
                conn.close()
                with self.assertRaises(urllib.error.HTTPError) as caught:
                    urllib.request.urlopen(request)
                self.assertEqual(caught.exception.code, 404)
                self.assertIn('Sicherung', json.loads(caught.exception.read())['error'])
        finally:
            conn = storage.open_db_connection()
            if old:
                conn.execute('UPDATE kv_store SET value = ?, updatedAt = ? WHERE key = ?', (*old, 'pd_projects'))
            else:
                conn.execute('DELETE FROM kv_store WHERE key = ?', ('pd_projects',))
            conn.commit()
            conn.close()

    def test_project_knowledge_save_validates_and_persists_markdown(self):
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(storage, 'KNOWLEDGE_DIR', directory):
            status, result = self.request_json('POST', '/api/project-knowledge', {
                'projectId': 'p1', 'projectTitle': 'Demo', 'markdown': '# Wissen\n\nInhalt', 'expectedMarkdown': None
            })
            self.assertEqual(status, 200)
            self.assertTrue(result['filePath'].startswith('data/project-knowledge/projekt-'))
            with open(os.path.join(directory, os.path.basename(result['filePath'])), encoding='utf-8') as saved:
                self.assertEqual(saved.read(), '# Wissen\n\nInhalt')
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.request_json('POST', '/api/project-knowledge', {
                    'projectId': 'p1', 'projectTitle': 'Demo', 'markdown': ' '
                })
            self.assertEqual(caught.exception.code, 400)

    def test_project_knowledge_versions_conflicts_and_recovery(self):
        project = {'id': 'revision-test', 'aiKnowledge': {'filePath': 'data/project-knowledge/old.md'}}
        conn = storage.open_db_connection()
        old = conn.execute('SELECT value, updatedAt FROM kv_store WHERE key = ?', ('pd_projects',)).fetchone()
        conn.execute('INSERT OR REPLACE INTO kv_store VALUES (?, ?, ?)',
                     ('pd_projects', json.dumps([project]), storage.utc_now_iso_z()))
        conn.commit()
        conn.close()
        try:
            with tempfile.TemporaryDirectory() as directory, mock.patch.object(storage, 'KNOWLEDGE_DIR', directory):
                path = os.path.join(directory, 'old.md')
                with open(path, 'w', encoding='utf-8') as output:
                    output.write('Original')
                base = {'projectId': 'revision-test', 'projectTitle': 'Umbenannt'}
                _, saved = self.request_json('POST', '/api/project-knowledge',
                                             {**base, 'markdown': 'Neuer Stand', 'expectedMarkdown': 'Original'})
                self.assertEqual(saved['filePath'], 'data/project-knowledge/old.md')
                with self.assertRaises(urllib.error.HTTPError) as caught:
                    self.request_json('POST', '/api/project-knowledge',
                                      {**base, 'markdown': 'Veralteter Stand', 'expectedMarkdown': 'Original'})
                self.assertEqual(caught.exception.code, 409)
                with open(path, encoding='utf-8') as source:
                    self.assertEqual(source.read(), 'Neuer Stand')
                _, history = self.request_json('GET', '/api/project-knowledge/history?projectId=revision-test')
                self.assertEqual(len(history['versions']), 2)
                revisions = {}
                for version in history['versions']:
                    _, result = self.request_json('GET', '/api/project-knowledge/history?projectId=revision-test&revision=' + version['id'])
                    revisions[result['markdown']] = version['id']
                self.assertEqual(set(revisions), {'Original', 'Neuer Stand'})
                os.unlink(path)
                with self.assertRaises(urllib.error.HTTPError) as caught:
                    self.request_json('POST', '/api/project-knowledge',
                                      {**base, 'markdown': 'Unbeabsichtigt', 'expectedMarkdown': None})
                self.assertEqual(caught.exception.code, 409)
                self.request_json('POST', '/api/project-knowledge',
                                  {**base, 'markdown': 'Original', 'expectedMarkdown': None,
                                   'restoreRevision': revisions['Original']})
                with open(path, encoding='utf-8') as source:
                    self.assertEqual(source.read(), 'Original')
        finally:
            conn = storage.open_db_connection()
            if old:
                conn.execute('UPDATE kv_store SET value = ?, updatedAt = ? WHERE key = ?', (*old, 'pd_projects'))
            else:
                conn.execute('DELETE FROM kv_store WHERE key = ?', ('pd_projects',))
            conn.commit()
            conn.close()

    def test_project_knowledge_snapshot_failure_does_not_replace_raw_file(self):
        project = {'id': 'snapshot-failure', 'aiKnowledge': {'filePath': 'data/project-knowledge/old.md'}}
        conn = storage.open_db_connection()
        old = conn.execute('SELECT value, updatedAt FROM kv_store WHERE key = ?', ('pd_projects',)).fetchone()
        conn.execute('INSERT OR REPLACE INTO kv_store VALUES (?, ?, ?)',
                     ('pd_projects', json.dumps([project]), storage.utc_now_iso_z()))
        conn.commit()
        conn.close()
        try:
            with tempfile.TemporaryDirectory() as directory, mock.patch.object(storage, 'KNOWLEDGE_DIR', directory):
                path = os.path.join(directory, 'old.md')
                with open(path, 'w', encoding='utf-8') as output:
                    output.write('Original')
                with mock.patch.object(storage, '_atomic_write_text', side_effect=OSError('Datenträger voll')):
                    with self.assertRaises(urllib.error.HTTPError) as caught:
                        self.request_json('POST', '/api/project-knowledge', {
                            'projectId': 'snapshot-failure', 'projectTitle': 'Demo',
                            'markdown': 'Neu', 'expectedMarkdown': 'Original'
                        })
                self.assertEqual(caught.exception.code, 500)
                with open(path, encoding='utf-8') as source:
                    self.assertEqual(source.read(), 'Original')
        finally:
            conn = storage.open_db_connection()
            if old:
                conn.execute('UPDATE kv_store SET value = ?, updatedAt = ? WHERE key = ?', (*old, 'pd_projects'))
            else:
                conn.execute('DELETE FROM kv_store WHERE key = ?', ('pd_projects',))
            conn.commit()
            conn.close()

    def test_project_knowledge_document_history_is_separate_and_restorable(self):
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(storage, 'KNOWLEDGE_DIR', directory):
            payload = {'projectId': 'p-history', 'documentId': 'doc-1', 'name': 'Analyse.md',
                       'previousMarkdown': 'Alt', 'markdown': 'Neu'}
            self.request_json('POST', '/api/project-knowledge/document-history', payload)
            _, documents = self.request_json('GET', '/api/project-knowledge/document-history?projectId=p-history')
            self.assertEqual(documents['documents'], [{'id': 'doc-1', 'name': 'Analyse.md'}])
            _, raw = self.request_json('GET', '/api/project-knowledge/history?projectId=p-history')
            self.assertEqual(raw['versions'], [])
            _, other = self.request_json('GET', '/api/project-knowledge/history?projectId=p-history&documentId=doc-2')
            self.assertEqual(other['versions'], [])
            _, history = self.request_json('GET', '/api/project-knowledge/history?projectId=p-history&documentId=doc-1')
            self.assertEqual(len(history['versions']), 2)
            contents = []
            for version in history['versions']:
                _, result = self.request_json('GET', '/api/project-knowledge/history?projectId=p-history&documentId=doc-1&revision=' + version['id'])
                contents.append(result['markdown'])
            self.assertEqual(set(contents), {'Alt', 'Neu'})

    def test_project_knowledge_draft_replace_discards_obsolete_chunks(self):
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(storage, 'KNOWLEDGE_DRAFT_DIR', directory):
            base = {'projectId': 'p1', 'scope': 'provider|model|repo'}
            self.request_json('POST', '/api/project-knowledge/draft', {
                **base, 'items': {'old': {'text': 'old'}, 'kept': {'text': 'kept'}}
            })
            self.request_json('POST', '/api/project-knowledge/draft', {
                **base, 'items': {'new': {'text': 'new'}}
            })
            _, before = self.request_json('GET', '/api/project-knowledge/draft?projectId=p1&scope=provider%7Cmodel%7Crepo')
            self.assertEqual(set(before['items']), {'old', 'kept', 'new'})
            self.request_json('POST', '/api/project-knowledge/draft', {
                **base, 'items': {'kept': {'text': 'kept'}, 'new': {'text': 'new'}}, 'replace': True,
                'expectedItems': before['items']
            })
            _, after = self.request_json('GET', '/api/project-knowledge/draft?projectId=p1&scope=provider%7Cmodel%7Crepo')
            self.assertEqual(set(after['items']), {'kept', 'new'})

    def test_project_knowledge_draft_migrates_legacy_and_writes_incrementally(self):
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(storage, 'KNOWLEDGE_DRAFT_DIR', directory):
            name = hashlib.sha256(b'p1').hexdigest()[:32] + '.json'
            path = os.path.join(directory, name)
            with open(path, 'w', encoding='utf-8') as output:
                json.dump({'scope': 'legacy', 'items': {'first': {'text': 'Älter', 'model': 'old'}}}, output)
            _, before = self.request_json('GET', '/api/project-knowledge/draft?projectId=p1&scope=legacy')
            self.assertEqual(before['items']['first']['text'], 'Älter')
            self.assertFalse(os.path.exists(path))
            self.request_json('POST', '/api/project-knowledge/draft', {
                'projectId': 'p1', 'scope': 'legacy', 'items': {'second': {'text': 'Neu', 'model': 'new'}}
            })
            _, after = self.request_json('GET', '/api/project-knowledge/draft?projectId=p1&scope=legacy')
            self.assertEqual(set(after['items']), {'first', 'second'})
            self.request_json('POST', '/api/project-knowledge/draft', {
                'projectId': 'p1', 'scope': 'legacy', 'clear': True, 'expectedItems': after['items']})
            _, cleared = self.request_json('GET', '/api/project-knowledge/draft?projectId=p1&scope=legacy')
            self.assertEqual(cleared['items'], {})

    def test_project_knowledge_draft_oversize_update_rolls_back(self):
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(storage, 'KNOWLEDGE_DRAFT_DIR', directory):
            base = {'projectId': 'p1', 'scope': 'repo'}
            self.request_json('POST', '/api/project-knowledge/draft', {**base, 'items': {'old': {'text': 'Alt'}}})
            with self.assertRaises(urllib.error.HTTPError):
                self.request_json('POST', '/api/project-knowledge/draft', {
                    **base, 'replace': True, 'items': {'large': {'text': 'x' * (21 * 1024 * 1024)}}
                })
            _, after = self.request_json('GET', '/api/project-knowledge/draft?projectId=p1&scope=repo')
            self.assertEqual(after['items']['old']['text'], 'Alt')

    def test_project_knowledge_resume_checkpoint_lifecycle(self):
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(storage, 'KNOWLEDGE_DRAFT_DIR', directory):
            path = '/api/project-knowledge/resume'
            self.assertIsNone(self.request_json('GET', path + '?projectId=p1')[1]['checkpoint'])
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.request_json('POST', path, {'projectId': 'p1', 'split': 'k1'})
            self.assertEqual(caught.exception.code, 400)
            checkpoint = {'version': 1, 'checkpointId': 'test-checkpoint', 'scope': 'ollama|["m"]|repo', 'commit': 'abc', 'sections': [{'label': 'Ä'}], 'splits': []}
            self.request_json('POST', path, {'projectId': 'p1', 'checkpoint': checkpoint})
            self.request_json('POST', path, {'projectId': 'p1', 'split': 'k1', 'checkpointId': checkpoint['checkpointId']})
            self.request_json('POST', path, {'projectId': 'p1', 'split': 'k1', 'checkpointId': checkpoint['checkpointId']})
            stored = self.request_json('GET', path + '?projectId=p1')[1]['checkpoint']
            self.assertEqual(stored, {**checkpoint, 'splits': ['k1']})
            self.assertIsNone(self.request_json('GET', path + '?projectId=p2')[1]['checkpoint'])
            for invalid in ({'projectId': 'p1', 'checkpoint': []}, {'projectId': 'p1', 'checkpoint': {'scope': 1}},
                            {'projectId': '', 'checkpoint': checkpoint}, {'projectId': 'p1', 'split': '', 'checkpointId': checkpoint['checkpointId']}):
                with self.subTest(payload=invalid), self.assertRaises(urllib.error.HTTPError) as caught:
                    self.request_json('POST', path, invalid)
                self.assertEqual(caught.exception.code, 400)
            self.request_json('POST', path, {'projectId': 'p1', 'clear': True, 'checkpointId': checkpoint['checkpointId']})
            self.assertIsNone(self.request_json('GET', path + '?projectId=p1')[1]['checkpoint'])

    def test_project_knowledge_analysis_only_returns_markdown_without_writing(self):
        with mock.patch.object(storage.StorageHandler, '_call_ollama', return_value=('# Analyse', ['# Analyse'])) as call:
            status, result = self.request_json('POST', '/api/ai/project-knowledge', {
                'projectId': 'p1', 'projectTitle': 'Demo', 'model': 'test-model',
                'analysisOnly': True, 'knowledgePrompt': 'Analysiere diesen Abschnitt'
            })
        self.assertEqual(status, 200)
        self.assertEqual(result['markdown'], '# Analyse')
        self.assertNotIn('filePath', result)
        self.assertEqual(call.call_args.args, ('test-model', 'Analysiere diesen Abschnitt'))
        self.assertTrue(call.call_args.kwargs['require_complete'])
        self.assertEqual(call.call_args.kwargs['max_tokens'], 4096)

    def test_project_knowledge_stream_sends_partial_text_before_completion(self):
        released = threading.Event()

        def fake_ollama(handler, model, prompt, **kwargs):
            kwargs['on_chunk']('Teil ä')
            if not released.wait(3):
                raise RuntimeError('Testzeitlimit')
            kwargs['on_chunk'](' fertig')
            return 'Teil ä fertig', ['Teil ä', ' fertig']

        payload = {'projectId': 'p1', 'projectTitle': 'Demo', 'model': 'test-model',
                   'analysisOnly': True, 'knowledgePrompt': 'Abschnitt', 'stream': True}
        request = urllib.request.Request(self.base_url + '/api/ai/project-knowledge', data=json.dumps(payload).encode(),
                                         headers={'Content-Type': 'application/json', 'Cookie': self.cookie.split(';')[0]})
        with mock.patch.object(storage.StorageHandler, '_call_ollama', fake_ollama):
            try:
                with urllib.request.urlopen(request, timeout=5) as response:
                    self.assertEqual(response.headers.get_content_type(), 'application/x-ndjson')
                    self.assertEqual(json.loads(response.readline()), {'type': 'delta', 'text': 'Teil ä'})
                    released.set()
                    self.assertEqual(json.loads(response.readline()), {'type': 'delta', 'text': ' fertig'})
                    self.assertEqual(json.loads(response.readline()), {'type': 'done', 'model': 'test-model'})
            finally:
                released.set()

    def test_project_knowledge_stream_reports_truncation_after_partial_text(self):
        def fake_ollama(handler, model, prompt, **kwargs):
            kwargs['on_chunk']('Teil')
            raise RuntimeError('Antwort abgeschnitten')

        payload = {'projectId': 'p1', 'projectTitle': 'Demo', 'analysisOnly': True,
                   'knowledgePrompt': 'Abschnitt', 'stream': True}
        request = urllib.request.Request(self.base_url + '/api/ai/project-knowledge', data=json.dumps(payload).encode(),
                                         headers={'Content-Type': 'application/json', 'Cookie': self.cookie.split(';')[0]})
        with mock.patch.object(storage.StorageHandler, '_call_ollama', fake_ollama):
            with urllib.request.urlopen(request, timeout=5) as response:
                self.assertEqual(json.loads(response.readline()), {'type': 'delta', 'text': 'Teil'})
                error = json.loads(response.readline())
                self.assertEqual(error['type'], 'error')
                self.assertEqual(error['code'], 'AI_OUTPUT_TRUNCATED')
                self.assertEqual(response.readline(), b'')

    def test_project_knowledge_endpoints_are_admin_only(self):
        conn = storage.open_db_connection()
        old = conn.execute('SELECT value, updatedAt FROM kv_store WHERE key = ?', ('pd_employees',)).fetchone()
        employees = json.loads(old[0])
        employees.append({'id': 'test-employee', 'auth': {'accessLevel': 'employee', 'login': {
            'enabled': True, 'username': 'test.employee',
            'passwordHash': hashlib.sha256(b'employee-password').hexdigest()
        }}})
        conn.execute('UPDATE kv_store SET value = ?, updatedAt = ? WHERE key = ?',
                     (json.dumps(employees), storage.utc_now_iso_z(), 'pd_employees'))
        conn.commit()
        conn.close()
        try:
            employee_cookie = self.employee_cookie()
            requests = [
                ('GET', '/api/ai/project-knowledge?projectId=p1', None),
                ('GET', '/api/project-knowledge/history?projectId=p1', None),
                ('GET', '/api/project-knowledge/document-history?projectId=p1', None),
                ('POST', '/api/project-knowledge/runs', {'runId': 'r1', 'projectId': 'p1', 'finished': True}),
                ('GET', '/api/project-knowledge/resume?projectId=p1', None),
                ('POST', '/api/project-knowledge/resume', {'projectId': 'p1', 'clear': True}),
                ('POST', '/api/project-knowledge/document-history', {
                    'projectId': 'p1', 'documentId': 'd1', 'name': 'Wissen.md', 'markdown': 'Wissen'
                }),
                ('POST', '/api/project-knowledge', {
                    'projectId': 'p1', 'projectTitle': 'Demo', 'markdown': '# Wissen'
                }),
                ('POST', '/api/ai/project-knowledge', {
                    'projectId': 'p1', 'projectTitle': 'Demo',
                    'analysisOnly': True, 'knowledgePrompt': 'Analyse'
                }),
                ('POST', '/api/ai/project-context', {'projects': [{'id': 'p1'}]})
            ]
            with mock.patch.object(storage.StorageHandler, '_call_ollama') as call:
                for method, path, payload in requests:
                    with self.subTest(method=method, path=path), self.assertRaises(urllib.error.HTTPError) as caught:
                        self.request_json(method, path, payload, cookie=employee_cookie)
                    self.assertEqual(caught.exception.code, 403)
                call.assert_not_called()
            payload = {'runId': 'employee-visible', 'projectId': 'p1', 'percent': 42, 'message': 'Läuft',
                       'steps': [{'title': str(i), 'status': 'pending'} for i in range(7)],
                       'preview': 'Vorschau', 'logs': 'Protokoll'}
            self.request_json('POST', '/api/project-knowledge/runs', payload)
            runs = self.request_json('GET', '/api/project-knowledge/runs?details=1', cookie=employee_cookie)[1]['runs']
            self.assertEqual(next(run for run in runs if run['runId'] == 'employee-visible')['preview'], 'Vorschau')
            buildout = {**payload, 'runId': 'buildout-visible', 'kind': 'buildout',
                        'steps': [{'title': str(i), 'status': 'error' if i == 0 else 'pending'} for i in range(10)]}
            buildout['steps'][0].update(icon='cloud_download', detail='Nicht lesbar', elapsedSeconds=73,
                                        hint='Bitte warten', logCount=2,
                                        log=[{'elapsedSeconds': 1, 'text': 'Beginn'}, {'elapsedSeconds': 2, 'text': 'Fehler'}])
            buildout['interactions'] = [
                {'status': 'open', 'question': 'Welche URL?', 'answer': ''},
                {'status': 'answered', 'question': 'Wer ist zuständig?', 'answer': 'Das Team.'}
            ]
            self.request_json('POST', '/api/project-knowledge/runs', buildout)
            runs = self.request_json('GET', '/api/project-knowledge/runs', cookie=employee_cookie)[1]['runs']
            visible = next(run for run in runs if run['runId'] == 'buildout-visible')
            self.assertEqual(visible['kind'], 'buildout')
            self.assertEqual(visible['steps'][0], buildout['steps'][0])
            self.assertEqual(visible['interactions'], buildout['interactions'])
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.request_json('POST', '/api/project-knowledge/runs', {**buildout, 'steps': buildout['steps'][:7]})
            self.assertEqual(caught.exception.code, 400)
            for interactions in [
                [{'status': 'open', 'question': 'x', 'answer': ''}] * 17,
                [{'status': 'open', 'question': '', 'answer': ''}],
                [{'status': 'answered', 'question': 'x', 'answer': 'x' * 4001}],
                [{'status': 'unknown', 'question': 'x', 'answer': ''}]
            ]:
                with self.subTest(interactions=interactions), self.assertRaises(urllib.error.HTTPError) as caught:
                    self.request_json('POST', '/api/project-knowledge/runs', {**buildout, 'interactions': interactions})
                self.assertEqual(caught.exception.code, 400)
            for field, value in [('icon', '<script>'), ('detail', 'x' * 501), ('hint', 'x' * 501),
                                 ('elapsedSeconds', True), ('elapsedSeconds', -1), ('logCount', -1),
                                 ('log', [{'elapsedSeconds': 1, 'text': 'x'}] * 9),
                                 ('log', [{'elapsedSeconds': True, 'text': 'x'}]),
                                 ('log', [{'elapsedSeconds': 0, 'text': 'x' * 501}])]:
                invalid_steps = [{**buildout['steps'][0], field: value}, *buildout['steps'][1:]]
                with self.subTest(field=field, value=value), self.assertRaises(urllib.error.HTTPError) as caught:
                    self.request_json('POST', '/api/project-knowledge/runs', {**buildout, 'steps': invalid_steps})
                self.assertEqual(caught.exception.code, 400)
            self.request_json('POST', '/api/project-knowledge/runs', {'runId': 'buildout-visible', 'projectId': 'p1', 'finished': True})
            self.assertEqual(self.request_json('GET', '/api/project-knowledge/history?dashboard=1&projectId=p1', cookie=employee_cookie)[0], 200)
            self.assertEqual(self.request_json('GET', '/api/project-knowledge/document-history?dashboard=1&projectId=p1', cookie=employee_cookie)[0], 200)
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.request_json('GET', '/api/project-knowledge/history?dashboard=1&projectId=inactive', cookie=employee_cookie)
            self.assertEqual(caught.exception.code, 403)
            self.request_json('POST', '/api/project-knowledge/runs', {'runId': 'employee-visible', 'projectId': 'p1', 'finished': True})
            workspace = {'runId': 'workspace-visible', 'projectId': 'p1', 'kind': 'workspace',
                         'steps': [], 'percent': 10, 'percentBasis': 'areas', 'message': 'Editor geöffnet',
                         'interactions': [{'status': 'draft', 'question': 'Welche URL?', 'answer': ''}]}
            self.request_json('POST', '/api/project-knowledge/runs', workspace)
            runs = self.request_json('GET', '/api/project-knowledge/runs', cookie=employee_cookie)[1]['runs']
            self.assertEqual(next(run for run in runs if run['runId'] == 'workspace-visible')['interactions'],
                             workspace['interactions'])
            self.assertEqual(self.request_json('GET', '/api/project-knowledge/history?dashboard=1&projectId=p1',
                                               cookie=employee_cookie)[0], 200)
            self.request_json('POST', '/api/project-knowledge/runs',
                              {'runId': 'workspace-visible', 'projectId': 'p1', 'finished': True})
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.request_json('GET', '/api/project-knowledge/history?dashboard=1&projectId=p1', cookie=employee_cookie)
            self.assertEqual(caught.exception.code, 403)
        finally:
            conn = storage.open_db_connection()
            conn.execute('UPDATE kv_store SET value = ?, updatedAt = ? WHERE key = ?',
                         (*old, 'pd_employees'))
            conn.commit()
            conn.close()

    def test_project_knowledge_rejects_context_overflow_before_generation(self):
        with mock.patch.object(storage.StorageHandler, '_call_ollama') as call:
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.request_json('POST', '/api/ai/project-knowledge', {
                    'projectId': 'p1', 'projectTitle': 'Demo', 'analysisOnly': True,
                    'knowledgePrompt': '漢' * 1100, 'promptConfig': {'maxTokens': 4096}
                })
            self.assertEqual(json.loads(caught.exception.read())['code'], 'AI_CONTEXT_LIMIT')
            call.assert_not_called()

    def test_project_knowledge_returns_retryable_truncation_code(self):
        with mock.patch.object(storage.StorageHandler, '_call_ollama', side_effect=RuntimeError('Antwort abgeschnitten')):
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.request_json('POST', '/api/ai/project-knowledge', {
                    'projectId': 'p1', 'projectTitle': 'Demo', 'analysisOnly': True, 'knowledgePrompt': 'Chunk'
                })
            self.assertEqual(json.loads(caught.exception.read())['code'], 'AI_OUTPUT_TRUNCATED')

    def test_hosting_checks_endpoint_is_available_to_a_session(self):
        status, payload = self.request_json('GET', '/api/hosting/checks')
        self.assertEqual(status, 200)
        self.assertIsInstance(payload['checks'], dict)

    def test_screenshot_is_saved_for_the_current_project_url(self):
        project = {'id': 'screenshot-test', 'hosting': {'url': 'https://example.com/'}}
        conn = storage.open_db_connection()
        old = conn.execute('SELECT value, updatedAt FROM kv_store WHERE key = ?', ('pd_projects',)).fetchone()
        conn.execute('INSERT OR REPLACE INTO kv_store VALUES (?, ?, ?)',
                     ('pd_projects', json.dumps([project]), storage.utc_now_iso_z()))
        conn.commit()
        conn.close()
        image = b'\x89PNG\r\n\x1a\nfixture'
        try:
            with mock.patch.object(storage.screenshot_capture, 'capture', return_value=image) as capture:
                status, result = self.request_json('POST', '/api/hosting/screenshot', {'projectId': 'screenshot-test'})
            self.assertEqual(status, 200)
            self.assertIn('createdAt', result)
            capture.assert_called_once_with('https://example.com/')
            status, metadata = self.request_json('GET', '/api/hosting/screenshot?meta=1&projectId=screenshot-test')
            self.assertEqual(metadata['createdAt'], result['createdAt'])
            request = urllib.request.Request(self.base_url + '/api/hosting/screenshot?projectId=screenshot-test',
                                             headers={'Cookie': self.cookie.split(';')[0]})
            with urllib.request.urlopen(request) as response:
                self.assertEqual(response.headers.get_content_type(), 'image/png')
                self.assertEqual(response.read(), image)
            project['hosting']['url'] = 'https://changed.example/'
            conn = storage.open_db_connection()
            conn.execute('UPDATE kv_store SET value = ? WHERE key = ?', (json.dumps([project]), 'pd_projects'))
            conn.commit()
            conn.close()
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(request)
            self.assertEqual(caught.exception.code, 404)
        finally:
            conn = storage.open_db_connection()
            if old:
                conn.execute('UPDATE kv_store SET value = ?, updatedAt = ? WHERE key = ?', (*old, 'pd_projects'))
            else:
                conn.execute('DELETE FROM kv_store WHERE key = ?', ('pd_projects',))
            conn.execute('DELETE FROM hosting_screenshots WHERE project_id = ?', ('screenshot-test',))
            conn.commit()
            conn.close()

    def test_update_progress_requires_admin_session(self):
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(self.base_url + '/api/system/update/progress', timeout=10)
        self.assertEqual(caught.exception.code, 401)
        status, progress = self.request_json('GET', '/api/system/update/progress')
        self.assertEqual(status, 200)
        self.assertIn(progress['status'], ('idle', 'running', 'restarting', 'complete', 'error'))
        self.assertIsInstance(progress['logs'], list)

    def test_update_progress_is_available_while_update_request_is_running(self):
        started = threading.Event()
        release = threading.Event()
        responses = []

        def delayed_update():
            storage._update_progress('running', 55, 'Datenbank-Backup erstellen.')
            started.set()
            if not release.wait(10):
                raise RuntimeError('Test-Update nicht freigegeben')
            return {'ok': True, 'message': 'Test abgeschlossen.'}, False

        def submit():
            request = urllib.request.Request(
                self.base_url + '/api/system/update/apply', data=b'', method='POST',
                headers={'Cookie': self.cookie.split(';')[0], 'X-Update-Run-Id': 'test-run'}
            )
            with urllib.request.urlopen(request, timeout=15) as response:
                responses.append(json.load(response))

        with mock.patch.object(storage, 'UPDATE_PROGRESS', {'runId': '', 'status': 'idle', 'percent': 0, 'logs': []}), \
             mock.patch.object(storage, 'apply_update', side_effect=delayed_update), \
             mock.patch.object(storage, 'get_version_info', return_value={}):
            worker = threading.Thread(target=submit)
            worker.start()
            try:
                self.assertTrue(started.wait(10))
                status, progress = self.request_json('GET', '/api/system/update/progress')
                self.assertEqual(status, 200)
                self.assertEqual(progress['runId'], 'test-run')
                self.assertEqual(progress['percent'], 55)
                self.assertIn('Datenbank-Backup', progress['logs'][-1])
            finally:
                release.set()
                worker.join(15)
        self.assertFalse(worker.is_alive())
        self.assertTrue(responses[0]['update']['ok'])

    def test_task_attachment_upload_and_download(self):
        content = b'\x00\xfftask attachment\n'
        unauthenticated = urllib.request.Request(self.base_url + '/api/task-attachments', data=content, method='POST')
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(unauthenticated, timeout=10)
        self.assertEqual(caught.exception.code, 401)
        request = urllib.request.Request(
            self.base_url + '/api/task-attachments', data=content, method='POST',
            headers={'Content-Type': 'application/octet-stream', 'Cookie': self.cookie.split(';')[0]}
        )
        with urllib.request.urlopen(request, timeout=10) as response:
            attachment = json.load(response)
        self.assertTrue(attachment['url'].startswith('/api/task-attachments/'))
        download = urllib.request.Request(self.base_url + attachment['url'], headers={'Cookie': self.cookie.split(';')[0]})
        with urllib.request.urlopen(download, timeout=10) as response:
            self.assertEqual(response.read(), content)
            self.assertEqual(response.headers['Content-Type'], 'application/octet-stream')
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(self.base_url + attachment['url'], timeout=10)
        self.assertEqual(caught.exception.code, 401)
        invalid = urllib.request.Request(self.base_url + '/api/task-attachments/not-an-id', headers={'Cookie': self.cookie.split(';')[0]})
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(invalid, timeout=10)
        self.assertEqual(caught.exception.code, 404)

        empty = urllib.request.Request(self.base_url + '/api/task-attachments', data=b'', method='POST', headers={'Cookie': self.cookie.split(';')[0]})
        with urllib.request.urlopen(empty, timeout=10) as response:
            empty_attachment = json.load(response)
        empty_download = urllib.request.Request(self.base_url + empty_attachment['url'], headers={'Cookie': self.cookie.split(';')[0]})
        with urllib.request.urlopen(empty_download, timeout=10) as response:
            self.assertEqual(response.read(), b'')

    def test_task_attachment_larger_than_previous_limit(self):
        chunk = b'x' * (1024 * 1024)
        connection = http.client.HTTPConnection('127.0.0.1', self.server.server_address[1], timeout=60)
        connection.putrequest('POST', '/api/task-attachments')
        connection.putheader('Cookie', self.cookie.split(';')[0])
        connection.putheader('Content-Type', 'application/octet-stream')
        connection.putheader('Content-Length', str(100 * len(chunk) + 1))
        connection.endheaders()
        for _ in range(100):
            connection.send(chunk)
        connection.send(b'y')
        response = connection.getresponse()
        self.assertEqual(response.status, 200)
        attachment = json.load(response)
        connection.close()
        path = os.path.join(storage.TASK_ATTACHMENT_DIR, attachment['url'].rsplit('/', 1)[-1])
        self.assertEqual(os.path.getsize(path), 100 * len(chunk) + 1)
        with open(path, 'rb') as uploaded:
            self.assertEqual(uploaded.read(1), b'x')
            uploaded.seek(-1, os.SEEK_END)
            self.assertEqual(uploaded.read(), b'y')

    def test_login_dropdown_only_exposes_names_and_usernames(self):
        with urllib.request.urlopen(self.base_url + '/api/auth/users', timeout=10) as response:
            payload = json.load(response)
        self.assertEqual(payload, {'users': [{'name': 'test.admin', 'username': 'test.admin'}]})

    def test_expired_session_is_rejected(self):
        cookie = self.login_cookie(True).split(';')[0]
        token = hashlib.sha256(cookie.split('=', 1)[1].encode()).hexdigest()
        with storage.open_db_connection() as connection:
            connection.execute('UPDATE auth_sessions SET expires = 0 WHERE token = ?', (token,))
        request = urllib.request.Request(self.base_url + '/api/auth/session', headers={'Cookie': cookie})
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request, timeout=10)
        self.assertEqual(caught.exception.code, 401)

    def test_session_remember_restore_and_logout(self):
        remembered = self.login_cookie(True)
        self.assertIn('Max-Age=2592000', remembered)
        self.assertIn('HttpOnly', remembered)
        self.assertIn('SameSite=Lax', remembered)
        self.assertNotIn('Max-Age', self.cookie)
        headers = {'Cookie': remembered.split(';')[0]}
        request = urllib.request.Request(self.base_url + '/api/auth/session', headers=headers)
        with urllib.request.urlopen(request, timeout=10) as response:
            self.assertEqual(json.load(response)['employeeId'], 'test-admin')
        request = urllib.request.Request(self.base_url + '/api/auth/logout', data=b'{}', headers=headers)
        with urllib.request.urlopen(request, timeout=10) as response:
            self.assertIn('Max-Age=0', response.headers['Set-Cookie'])
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(urllib.request.Request(self.base_url + '/api/kv', headers=headers), timeout=10)
        self.assertEqual(caught.exception.code, 401)

    def test_remembered_session_expiry_slides_with_activity(self):
        cookie = self.login_cookie(True)
        token = hashlib.sha256(cookie.split(';')[0].split('=', 1)[1].encode()).hexdigest()
        with storage.open_db_connection() as connection:
            connection.execute('UPDATE auth_sessions SET expires=? WHERE token=?',
                               (storage.time.time() + 60, token))

        request = urllib.request.Request(self.base_url + '/api/auth/session',
                                         headers={'Cookie': cookie.split(';')[0]})
        with urllib.request.urlopen(request, timeout=10) as response:
            self.assertEqual(json.load(response)['employeeId'], 'test-admin')
            refreshed_cookie = response.headers['Set-Cookie']

        self.assertIn('Max-Age=2592000', refreshed_cookie)
        with storage.open_db_connection() as connection:
            expires = connection.execute('SELECT expires FROM auth_sessions WHERE token=?', (token,)).fetchone()[0]
        self.assertGreater(expires, storage.time.time() + 29 * 86400)

    def test_login_caps_sessions_and_revokes_oldest_activity_first(self):
        with storage.open_db_connection() as connection:
            existing = connection.execute(
                'SELECT token FROM auth_sessions WHERE employee_id=?', ('test-admin',)).fetchall()
            for (token,) in existing:
                connection.execute('DELETE FROM auth_session_details WHERE token=?', (token,))
                connection.execute('DELETE FROM auth_session_clients WHERE token=?', (token,))
            connection.execute('DELETE FROM auth_sessions WHERE employee_id=?', ('test-admin',))
        cookies = [self.login_cookie(True) for _ in range(10)]
        tokens = [hashlib.sha256(cookie.split(';')[0].split('=', 1)[1].encode()).hexdigest()
                  for cookie in cookies]
        now = storage.time.time()
        with storage.open_db_connection() as connection:
            for index, token in enumerate(tokens):
                connection.execute('UPDATE auth_session_details SET last_seen=? WHERE token=?',
                                   (now - (len(tokens) - index) * 3600, token))
            public_ids = {row[0]: row[1] for row in connection.execute(
                'SELECT token, id FROM auth_session_details').fetchall()}

        current = self.login_cookie(True)
        current_token = hashlib.sha256(current.split(';')[0].split('=', 1)[1].encode()).hexdigest()
        with storage.open_db_connection() as connection:
            current_id = connection.execute(
                'SELECT id FROM auth_session_details WHERE token=?', (current_token,)).fetchone()[0]
        self.login_cookie(True)

        sessions = self.request_json('GET', '/api/auth/sessions', cookie=current)[1]['sessions']
        self.assertEqual(len(sessions), storage.MAX_AUTH_SESSIONS_PER_EMPLOYEE)
        remaining = {session['id'] for session in sessions}
        self.assertNotIn(public_ids[tokens[0]], remaining)
        self.assertNotIn(public_ids[tokens[1]], remaining)
        self.assertIn(public_ids[tokens[2]], remaining)
        self.assertIn(current_id, remaining)
        self.__class__.cookie = self.login_cookie(False)

    def test_independent_device_sessions_share_data_and_logout_only_one(self):
        first = self.login_cookie(False)
        second = self.login_cookie(True)
        self.request_json('POST', '/api/kv', {'key': 'device-test', 'value': 'shared', 'baseValue': None}, cookie=first)
        self.assertEqual(self.request_json('GET', '/api/kv?key=device-test', cookie=second)[1]['value'], 'shared')
        self.request_json('POST', '/api/auth/logout', {}, cookie=first)
        self.assertEqual(self.request_json('GET', '/api/auth/session', cookie=second)[1]['employeeId'], 'test-admin')
        with self.assertRaises(urllib.error.HTTPError) as caught:
            self.request_json('GET', '/api/auth/session', cookie=first)
        self.assertEqual(caught.exception.code, 401)

    def test_device_session_metadata_is_private_persistent_and_removed_on_logout(self):
        ua = 'Mozilla/5.0 (Windows NT 10.0) Firefox/143.0'
        request = urllib.request.Request(self.base_url + '/api/auth/login', data=json.dumps({
            'username': 'test.admin', 'password': 'test-password'
        }).encode(), headers={'Content-Type': 'application/json', 'User-Agent': ua,
                             'X-Forwarded-For': '198.51.100.9, 203.0.113.7'})
        with urllib.request.urlopen(request, timeout=10) as response:
            cookie = response.headers['Set-Cookie']
        token = hashlib.sha256(cookie.split(';')[0].split('=', 1)[1].encode()).hexdigest()
        with storage.open_db_connection() as connection:
            row = connection.execute('SELECT id, ip, user_agent, created FROM auth_session_details WHERE token=?', (token,)).fetchone()
            connection.execute('INSERT INTO auth_sessions VALUES (?, ?, ?, ?, ?)',
                               ('foreign-token', 'another-account', 'tag', storage.time.time() + 300, 0))
            connection.execute('INSERT INTO auth_session_details VALUES (?, ?, ?, ?, ?, ?)',
                               ('foreign-token', 'foreign-id', 'private-ip', 'private-browser', 1, storage.time.time()))
        sessions = self.request_json('GET', '/api/auth/sessions', cookie=cookie)[1]['sessions']
        current = next(session for session in sessions if session['current'])
        self.assertEqual((row[1], row[2]), ('203.0.113.7', ua))
        self.assertEqual((current['id'], current['ip'], current['userAgent']), (row[0], row[1], row[2]))
        self.assertTrue(current['online'])
        self.assertFalse(current['aiActive'])
        self.assertEqual(sum(session['current'] for session in sessions), 1)
        self.assertNotIn('foreign-id', json.dumps(sessions))
        self.assertNotIn(token, json.dumps(sessions))
        self.assertNotIn('password', json.dumps(sessions))
        self.request_json('POST', '/api/auth/logout', {}, cookie=cookie)
        remaining = self.request_json('GET', '/api/auth/sessions')[1]['sessions']
        self.assertNotIn(row[0], [session['id'] for session in remaining])

    def test_client_address_only_trusts_local_proxy(self):
        handler = object.__new__(storage.StorageHandler)
        handler.headers = {'X-Forwarded-For': '203.0.113.7'}
        handler.client_address = ('198.51.100.1', 1234)
        self.assertEqual(handler._client_ip(), '198.51.100.1')
        handler.client_address = ('::1', 1234)
        self.assertEqual(handler._client_ip(), '203.0.113.7')
        handler.headers = {'X-Forwarded-For': 'invalid'}
        self.assertEqual(handler._client_ip(), '')
        handler.headers = {}
        self.assertEqual(handler._client_ip(), '')

    def test_session_ip_refreshes_after_a_network_change(self):
        cookie = self.login_cookie(False)
        token = hashlib.sha256(cookie.split(';')[0].split('=', 1)[1].encode()).hexdigest()
        with storage.open_db_connection() as connection:
            connection.execute('UPDATE auth_session_details SET ip=?, last_seen=? WHERE token=?',
                               ('198.51.100.9', storage.time.time() - 60, token))

        self.request_json('GET', '/api/auth/session', cookie=cookie,
                          headers={'X-Forwarded-For': '203.0.113.7'})
        sessions = self.request_json('GET', '/api/auth/sessions', cookie=cookie)[1]['sessions']
        current = next(session for session in sessions if session['current'])
        self.assertEqual(current['ip'], '203.0.113.7')

        legacy_cookie = self.login_cookie(False)
        legacy_token = hashlib.sha256(legacy_cookie.split(';')[0].split('=', 1)[1].encode()).hexdigest()
        with storage.open_db_connection() as connection:
            connection.execute('UPDATE auth_session_details SET ip=? WHERE token=?',
                               ('127.0.0.1', legacy_token))
            legacy_id = connection.execute(
                'SELECT id FROM auth_session_details WHERE token=?', (legacy_token,)).fetchone()[0]
        sessions = self.request_json('GET', '/api/auth/sessions', cookie=cookie)[1]['sessions']
        legacy = next(session for session in sessions if session['id'] == legacy_id)
        self.assertIsNone(legacy['ip'])

    def test_browser_ai_presence_is_ordered_tab_scoped_and_expires(self):
        cookie = self.login_cookie(False)
        token = hashlib.sha256(cookie.split(';')[0].split('=', 1)[1].encode()).hexdigest()

        def presence(client, sequence, active):
            payload = {'clientId': client, 'sequence': sequence, 'aiActive': active}
            sessions = self.request_json('POST', '/api/auth/presence', payload, cookie=cookie)[1]['sessions']
            return next(session for session in sessions if session['current'])

        self.assertTrue(presence('browser-tab-one', 2, True)['aiActive'])
        self.assertTrue(presence('browser-tab-one', 1, False)['aiActive'])
        self.assertTrue(presence('browser-tab-two', 1, False)['aiActive'])
        self.assertFalse(presence('browser-tab-one', 3, False)['aiActive'])
        public_id = presence('browser-tab-two', 2, True)['id']
        with storage.open_db_connection() as connection:
            connection.execute('UPDATE auth_session_clients SET last_seen=0 WHERE token=?', (token,))
            connection.execute('UPDATE auth_session_details SET last_seen=0 WHERE token=?', (token,))
        sessions = self.request_json('GET', '/api/auth/sessions')[1]['sessions']
        expired = next(session for session in sessions if session['id'] == public_id)
        self.assertFalse(expired['aiActive'])
        self.assertFalse(expired['online'])
        for payload in ({'clientId': 'short', 'sequence': 1, 'aiActive': True},
                        {'clientId': 'browser-tab-one', 'sequence': True, 'aiActive': True},
                        {'clientId': 'browser-tab-one', 'sequence': 4, 'aiActive': 'yes'}):
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.request_json('POST', '/api/auth/presence', payload, cookie=cookie)
            self.assertEqual(caught.exception.code, 400)

    def test_sync_request_reaches_other_sessions_and_expires(self):
        first = self.login_cookie(False)
        second = self.login_cookie(False)
        def presence(cookie, client, sequence, request_sync=False):
            return self.request_json('POST', '/api/auth/presence', {
                'clientId': client, 'sequence': sequence, 'aiActive': False,
                'requestSync': request_sync
            }, cookie=cookie)[1]

        presence(second, 'browser-tab-two', 1)
        request = presence(first, 'browser-tab-one', 1, True)['syncRequestId']
        self.assertEqual(presence(second, 'browser-tab-two', 2)['syncRequestId'], request)
        self.assertNotIn('syncRequestId', presence(second, 'new-browser-tab', 1))
        handler = object.__new__(storage.StorageHandler)
        handler._verified_session = ('another-account', False, 'another-tag')
        handler._session_token = lambda: 'other-token'
        with mock.patch.object(handler, '_read_json_payload', return_value=(
                {'clientId': 'other-tab', 'sequence': 1, 'aiActive': False}, None)), \
                mock.patch.object(handler, '_send_sessions') as send:
            handler._handle_session_presence()
            self.assertIsNone(send.call_args.args[0])
        with storage.open_db_connection() as connection:
            connection.execute('UPDATE auth_session_sync_requests SET created=0 WHERE request_id=?', (request,))
        self.assertNotIn('syncRequestId', presence(second, 'browser-tab-two', 3))
        with self.assertRaises(urllib.error.HTTPError) as caught:
            self.request_json('POST', '/api/auth/presence', {
                'clientId': 'browser-tab-one', 'sequence': 2, 'aiActive': False, 'requestSync': 'yes'
            }, cookie=first)
        self.assertEqual(caught.exception.code, 400)

    def test_server_ai_activity_counts_concurrent_work_and_cleans_up_errors(self):
        cookie = self.login_cookie(False)
        handler = object.__new__(storage.StorageHandler)
        handler.headers = {'Cookie': cookie.split(';')[0]}
        handler._verified_session = ('test-admin', False, '')

        def current():
            return next(session for session in self.request_json('GET', '/api/auth/sessions', cookie=cookie)[1]['sessions']
                        if session['current'])

        with mock.patch.object(handler, '_generate_ollama', return_value=('ok', [])):
            with handler._session_ai_activity():
                self.assertEqual(handler._call_ollama('model', 'prompt')[0], 'ok')
                self.assertTrue(current()['aiActive'])
            self.assertFalse(current()['aiActive'])
        with mock.patch.object(handler, '_generate_ollama', side_effect=RuntimeError('AI failed')):
            with self.assertRaisesRegex(RuntimeError, 'AI failed'):
                handler._call_ollama('model', 'prompt')
            self.assertFalse(current()['aiActive'])

    def test_async_copilot_activity_outlives_start_request(self):
        cookie = self.login_cookie(False)
        handler = object.__new__(storage.StorageHandler)
        handler.headers = {'Cookie': cookie.split(';')[0]}
        with mock.patch.object(storage.dev_workspace, 'require_workspace', return_value=('/tmp/workspace', {})), \
                mock.patch.object(storage.dev_copilot, 'run', return_value={'ok': True, 'status': 'starting'}), \
                mock.patch.object(storage.dev_copilot, 'poll', return_value={'status': 'running'}) as poll:
            handler._handle_dev_copilot('/api/dev/copilot/run', {'sessionId': 'session-presence-test', 'prompt': 'test'})
            sessions = self.request_json('GET', '/api/auth/sessions', cookie=cookie)[1]['sessions']
            self.assertTrue(next(session for session in sessions if session['current'])['aiActive'])
            poll.return_value = {'status': 'done'}
            sessions = self.request_json('GET', '/api/auth/sessions', cookie=cookie)[1]['sessions']
            self.assertFalse(next(session for session in sessions if session['current'])['aiActive'])

    def test_concurrent_device_writes_merge_independent_fields_and_latest_same_field(self):
        first, second = self.login_cookie(False), self.login_cookie(False)
        key = 'device-concurrent'
        base = json.dumps([{'id': 'a', 'title': 'original'}, {'id': 'b', 'title': 'original'}])
        one = json.dumps([{'id': 'a', 'title': 'first'}, {'id': 'b', 'title': 'original'}])
        two = json.dumps([{'id': 'a', 'title': 'original'}, {'id': 'b', 'title': 'second'}])
        self.request_json('POST', '/api/kv', {'key': key, 'value': base, 'baseValue': None}, cookie=first)
        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [executor.submit(self.request_json, 'POST', '/api/kv',
                       {'key': key, 'value': value, 'baseValue': base}, cookie)
                       for value, cookie in ((one, first), (two, second))]
            self.assertTrue(all(future.result()[0] == 200 for future in futures))
        saved = self.request_json('GET', '/api/kv?key=' + key, cookie=first)[1]['value']
        self.assertEqual(json.loads(saved), [{'id': 'a', 'title': 'first'}, {'id': 'b', 'title': 'second'}])
        conflicting = json.dumps([{'id': 'a', 'title': 'other'}, {'id': 'b', 'title': 'original'}])
        self.assertEqual(self.request_json('POST', '/api/kv',
                         {'key': key, 'value': conflicting, 'baseValue': base}, cookie=second)[0], 200)
        resolved = self.request_json('GET', '/api/kv?key=' + key, cookie=first)[1]['value']
        self.assertEqual(json.loads(resolved), [{'id': 'a', 'title': 'other'}, {'id': 'b', 'title': 'second'}])
        deleted = json.dumps([{'id': 'b', 'title': 'second'}])
        self.assertEqual(self.request_json('POST', '/api/kv',
                         {'key': key, 'value': deleted, 'baseValue': saved}, cookie=second)[0], 200)
        self.assertEqual(json.loads(self.request_json('GET', '/api/kv?key=' + key, cookie=first)[1]['value']), json.loads(deleted))
        with self.assertRaises(urllib.error.HTTPError) as caught:
            self.request_json('POST', '/api/kv', {'key': key, 'value': 'legacy'}, cookie=first)
        self.assertEqual(caught.exception.code, 428)

    def test_patch_applies_atomically_and_rejects_stale_or_invalid_bases(self):
        key = 'patch-concurrency'
        base = 'Hallo 😀 alt 🌍'
        self.request_json('POST', '/api/kv', {'key': key, 'value': base, 'baseValue': None})
        patch = {'baseHash': hashlib.sha256(base.encode()).hexdigest(),
                 'prefix': len('Hallo 😀 '.encode('utf-16-le')) // 2,
                 'suffix': len(' 🌍'.encode('utf-16-le')) // 2, 'text': 'neu'}
        status, response = self.request_json('POST', '/api/kv', {'key': key, 'patch': patch})
        self.assertEqual(status, 200)
        self.assertNotIn('value', response)
        self.assertEqual(self.request_json('GET', '/api/kv?key=' + key)[1]['value'], 'Hallo 😀 neu 🌍')
        with self.assertRaises(urllib.error.HTTPError) as caught:
            self.request_json('POST', '/api/kv', {'key': key, 'patch': patch})
        self.assertEqual(caught.exception.code, 409)
        self.assertEqual(json.loads(caught.exception.read())['code'], 'base_mismatch')
        current = 'Hallo 😀 neu 🌍'
        patch.update(baseHash=hashlib.sha256(current.encode()).hexdigest(), prefix=999)
        with self.assertRaises(urllib.error.HTTPError) as caught:
            self.request_json('POST', '/api/kv', {'key': key, 'patch': patch})
        self.assertEqual(caught.exception.code, 400)
        self.assertEqual(self.request_json('GET', '/api/kv?key=' + key)[1]['value'], current)

    def test_patch_can_split_utf16_surrogate_pair(self):
        base = '😀x'
        patch = {'baseHash': hashlib.sha256(base.encode()).hexdigest(),
                 'prefix': 1, 'suffix': 1, 'text': '\ude01'}
        self.assertEqual(storage._apply_storage_patch(base, patch), '😁x')

    def test_full_write_omits_value_only_if_saved_value_is_unchanged(self):
        key = 'compact-response'
        base = json.dumps([{'id': 'a', 'first': 0, 'second': 0}])
        first = json.dumps([{'id': 'a', 'first': 1, 'second': 0}])
        second = json.dumps([{'id': 'a', 'first': 0, 'second': 2}])
        _, response = self.request_json('POST', '/api/kv', {
            'key': key, 'value': base, 'baseValue': None, 'omitUnchangedValue': True})
        self.assertNotIn('value', response)
        self.request_json('POST', '/api/kv', {'key': key, 'value': first, 'baseValue': base})
        _, response = self.request_json('POST', '/api/kv', {
            'key': key, 'value': second, 'baseValue': base, 'omitUnchangedValue': True})
        self.assertEqual(json.loads(response['value']), [{'id': 'a', 'first': 1, 'second': 2}])

    def test_simultaneous_patches_cannot_overwrite_the_same_base(self):
        key = 'concurrent-patches'
        base = 'original'
        self.request_json('POST', '/api/kv', {'key': key, 'value': base, 'baseValue': None})
        def send(text):
            patch = {'baseHash': hashlib.sha256(base.encode()).hexdigest(),
                     'prefix': 0, 'suffix': 0, 'text': text}
            try:
                return self.request_json('POST', '/api/kv', {'key': key, 'patch': patch})[0]
            except urllib.error.HTTPError as error:
                return error.code
        with ThreadPoolExecutor(max_workers=2) as executor:
            statuses = list(executor.map(send, ('first', 'second')))
        self.assertEqual(sorted(statuses), [200, 409])
        self.assertIn(self.request_json('GET', '/api/kv?key=' + key)[1]['value'], ('first', 'second'))

    def test_latest_wins_reordering_preserves_remote_additions_and_independent_edits(self):
        base = [{'id': 'a', 'title': 'A'}, {'id': 'b', 'title': 'B'}]
        local = [{'id': 'b', 'title': 'B'}, {'id': 'a', 'title': 'A'}]
        remote = [{'id': 'a', 'title': 'A'}, {'id': 'b', 'title': 'remote edit'}, {'id': 'c', 'title': 'Remote new'}]
        merged = storage._merge_storage_value(base, local, remote, latest_wins=True)
        self.assertEqual(merged, [
            {'id': 'b', 'title': 'remote edit'}, {'id': 'a', 'title': 'A'}, {'id': 'c', 'title': 'Remote new'}])

    def test_concurrent_first_completion_events_for_legacy_task_are_merged(self):
        first, second = self.login_cookie(False), self.login_cookie(False)
        key = 'completion-event-concurrency'
        base = json.dumps([{'id': 'task', 'title': 'Legacy'}])
        one = json.dumps([{'id': 'task', 'title': 'Legacy',
                           'completionEvents': [{'id': 'event-one', 'kind': 'task'}]}])
        two = json.dumps([{'id': 'task', 'title': 'Legacy',
                           'completionEvents': [{'id': 'event-two', 'kind': 'subtask'}]}])
        self.assertEqual(self.request_json('POST', '/api/kv',
                         {'key': key, 'value': base, 'baseValue': None}, cookie=first)[0], 200)
        for value, cookie in ((one, first), (two, second)):
            self.assertEqual(self.request_json('POST', '/api/kv',
                             {'key': key, 'value': value, 'baseValue': base}, cookie=cookie)[0], 200)
        saved = self.request_json('GET', '/api/kv?key=' + key, cookie=first)[1]['value']
        self.assertEqual({event['id'] for event in json.loads(saved)[0]['completionEvents']},
                         {'event-one', 'event-two'})

    def test_concurrent_first_task_history_entries_are_merged(self):
        base = [{'id': 'task', 'title': 'Legacy', 'status': 'in-progress'}]
        seed = {'id': 'seed-created-task', 'type': 'created', 'at': '2020-01-01T10:00:00Z', 'status': 'in-progress'}
        first = {'id': 'first', 'type': 'progress', 'at': '2020-01-02T10:00:00Z', 'status': 'in-progress'}
        second = {'id': 'second', 'type': 'progress', 'at': '2020-01-03T10:00:00Z', 'status': 'in-progress'}
        local = [dict(base[0], history=[seed, first])]
        remote = [dict(base[0], history=[seed, second])]
        merged = storage._merge_storage_value(base, local, remote, latest_wins=True)
        self.assertEqual({entry['id'] for entry in merged[0]['history']}, {'seed-created-task', 'first', 'second'})

    def test_concurrent_knowledge_activity_preserves_legacy_and_new_entries(self):
        old = {'key': 'generation:one', 'title': 'Legacy', 'at': '2026-01-01'}
        first = {'id': 'first', 'key': 'generation:two', 'at': '2026-01-02'}
        second = {'id': 'second', 'key': 'generation:three', 'at': '2026-01-03'}
        for base_activity in (None, [old], [old, old]):
            base = [{'id': 'task'}]
            if base_activity is not None:
                base[0]['knowledgeActivity'] = base_activity
            prefix = base_activity or []
            local = [{'id': 'task', 'knowledgeActivity': prefix + [first]}]
            remote = [{'id': 'task', 'knowledgeActivity': prefix + [second]}]
            merged = storage._merge_storage_value(base, local, remote, latest_wins=True)
            self.assertEqual(merged[0]['knowledgeActivity'], prefix + [second, first])
        deleted = storage._merge_storage_value([{'id': 'task', 'knowledgeActivity': [old]}], [],
                                               [{'id': 'task', 'knowledgeActivity': [old, second]}],
                                               latest_wins=True)
        self.assertEqual(deleted, [])

    def test_commit_import_is_unique_across_devices_but_not_projects_or_repositories(self):
        first, second = self.login_cookie(False), self.login_cookie(False)
        original = self.request_json('GET', '/api/kv?key=pd_tasks')[1]['value']
        tasks = json.loads(original or '[]')
        base = json.dumps(tasks)
        task = {'id': 'concurrent-commit-a', 'projectId': 'commit-test-project',
                'githubCommitImport': {'repository': 'Acme/App', 'shas': ['a' * 40]}}
        other = dict(task, id='concurrent-commit-b')
        def save(candidate, cookie):
            try:
                status, response = self.request_json('POST', '/api/kv', {
                    'key': 'pd_tasks', 'value': json.dumps(tasks + [candidate]), 'baseValue': original}, cookie)
                return status, response.get('conflict')
            except urllib.error.HTTPError as error:
                return error.code, json.loads(error.read().decode('utf-8')).get('conflict')
        try:
            with ThreadPoolExecutor(max_workers=2) as executor:
                results = list(executor.map(lambda args: save(*args), [(task, first), (other, second)]))
            self.assertEqual(sorted(status for status, _ in results), [200, 409])
            self.assertEqual(next(conflict for status, conflict in results if status == 409), False)
            stored = self.request_json('GET', '/api/kv?key=pd_tasks')[1]['value']
            winner = json.loads(stored)[-1]
            independent = [
                dict(task, id='other-project', projectId='another-project'),
                dict(task, id='other-repo', githubCommitImport={'repository': 'acme/other', 'shas': ['a' * 40]})]
            self.request_json('POST', '/api/kv', {
                'key': 'pd_tasks', 'value': json.dumps(tasks + [winner] + independent), 'baseValue': stored})
            saved = json.loads(self.request_json('GET', '/api/kv?key=pd_tasks')[1]['value'])
            self.assertEqual(len(saved), len(tasks) + 3)
        finally:
            current = self.request_json('GET', '/api/kv?key=pd_tasks')[1]['value']
            self.request_json('POST', '/api/kv', {'key': 'pd_tasks', 'value': original, 'baseValue': current})

    def test_knowledge_cache_scopes_and_stale_compaction_are_isolated(self):
        second = self.login_cookie(False)
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(storage, 'KNOWLEDGE_DRAFT_DIR', directory):
            path = '/api/project-knowledge/draft'
            def read(scope):
                return self.request_json('GET', path + '?projectId=cache-isolation&scope=' + scope)[1]['items']
            def write(scope, items, **options):
                return self.request_json('POST', path, {
                    'projectId': 'cache-isolation', 'scope': scope, 'items': items, **options}, cookie=second)
            write('local', {'chunk': {'text': 'Local', 'model': 'm'}})
            before = read('local')
            write('remote', {'chunk': {'text': 'Remote', 'model': 'm'}})
            self.assertEqual(read('local'), before)
            self.assertEqual(read('remote')['chunk']['text'], 'Remote')
            with self.assertRaises(urllib.error.HTTPError) as caught:
                write('local', {'chunk': {'text': 'Overwrite', 'model': 'm'}})
            self.assertEqual(caught.exception.code, 409)
            write('local', {'new': {'text': 'Concurrent', 'model': 'm'}})
            with self.assertRaises(urllib.error.HTTPError) as caught:
                write('local', before, replace=True, expectedItems=before)
            self.assertEqual(caught.exception.code, 409)
            self.assertEqual(set(read('local')), {'chunk', 'new'})

    def test_resume_rejects_replacement_and_stale_cleanup(self):
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(storage, 'KNOWLEDGE_DRAFT_DIR', directory):
            path = '/api/project-knowledge/resume'
            checkpoint = {'scope': 'repo', 'checkpointId': 'first-run', 'splits': []}
            self.request_json('POST', path, {'projectId': 'p1', 'checkpoint': checkpoint})
            for mutation in ({'checkpoint': dict(checkpoint, checkpointId='second-run')},
                             {'clear': True, 'checkpointId': 'second-run'},
                             {'split': 'chunk', 'checkpointId': 'second-run'}):
                with self.subTest(mutation=mutation), self.assertRaises(urllib.error.HTTPError) as caught:
                    self.request_json('POST', path, {'projectId': 'p1', **mutation})
                self.assertEqual(caught.exception.code, 409)
            self.assertEqual(self.request_json('GET', path + '?projectId=p1')[1]['checkpoint'], checkpoint)

    def test_development_lease_rejects_other_devices_and_fences_old_runs(self):
        first, second = self.login_cookie(False), self.login_cookie(False)
        first_headers, second_headers = {'X-Dev-Client': 'first-tab'}, {'X-Dev-Client': 'second-tab'}
        sid = 'lease-test-session'
        path = '/api/dev/lease'
        def lease(action, lease_id, cookie, headers, session_id=sid):
            return self.request_json('POST', path, {'sessionId': session_id, 'action': action, 'leaseId': lease_id},
                                     cookie=cookie, headers=headers)
        try:
            lease('acquire', 'first-run-id', first, first_headers)
            with self.assertRaises(urllib.error.HTTPError) as caught:
                lease('acquire', 'other-run-id', second, second_headers)
            self.assertEqual(caught.exception.code, 409)
            lease('acquire', 'other-run-id', second, second_headers, sid + '-other')
            lease('acquire', 'newer-run-id', first, first_headers)
            lease('release', 'first-run-id', first, first_headers)
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.request_json('POST', '/api/dev/diff', {'sessionId': sid},
                                  cookie=first, headers={**first_headers, 'X-Dev-Lease': 'first-run-id'})
            self.assertEqual(caught.exception.code, 409)
            entered, released = threading.Event(), threading.Event()
            def pending_diff(*_args):
                entered.set()
                if not released.wait(3):
                    raise OSError('test request was not released')
                return {'patch': ''}
            with mock.patch.object(storage.dev_workspace, 'diff', side_effect=pending_diff), ThreadPoolExecutor(max_workers=1) as executor:
                pending = executor.submit(self.request_json, 'POST', '/api/dev/diff', {'sessionId': sid},
                                          cookie=first, headers={**first_headers, 'X-Dev-Lease': 'newer-run-id'})
                try:
                    self.assertTrue(entered.wait(2))
                    with mock.patch.object(storage.time, 'monotonic', return_value=10 ** 12):
                        with self.assertRaises(urllib.error.HTTPError) as caught:
                            lease('acquire', 'other-run-id', second, second_headers)
                        self.assertEqual(caught.exception.code, 409)
                finally:
                    released.set()
                self.assertEqual(pending.result()[0], 200)
            with mock.patch.object(storage.time, 'monotonic', return_value=10 ** 12):
                with self.assertRaises(urllib.error.HTTPError) as caught:
                    lease('renew', 'newer-run-id', first, first_headers)
                self.assertEqual(caught.exception.code, 409)
        finally:
            with storage.DEV_SESSION_LEASE_LOCK:
                storage.DEV_SESSION_LEASES.pop(sid, None)
                storage.DEV_SESSION_LEASES.pop(sid + '-other', None)

    def test_merge_rejects_delete_update_and_ambiguous_arrays(self):
        with self.assertRaises(storage.StorageConflict):
            storage._merge_storage_value([{'id': 'a', 'x': 1}], [], [{'id': 'a', 'x': 2}])
        with self.assertRaises(storage.StorageConflict):
            storage._merge_storage_value(['a'], ['a', 'b'], ['a', 'c'])
        with self.assertRaises(storage.StorageConflict):
            storage._merge_storage_value([{'id': 'a'}, {'id': 'b'}],
                                         [{'id': 'b'}, {'id': 'a'}],
                                         [{'id': 'a', 'x': 1}, {'id': 'b'}])
        self.assertEqual(json.loads(storage._merge_storage_text(
            None, '[{"id":"a"}]', '[{"id":"b"}]')), [{'id': 'b'}, {'id': 'a'}])
        base = {'id': 'a'}
        local = {'id': 'a', 'dashboardPresenceAt': '2026-12-09T10:00:00.000Z',
                 'updatedAt': '2026-12-09T10:00:00.000Z'}
        remote = {'id': 'a', 'dashboardPresenceAt': '2026-12-09T10:01:00.000Z',
                  'updatedAt': '2026-12-09T10:01:00.000Z'}
        self.assertEqual(storage._merge_storage_value(base, local, remote), remote)

    def test_wrong_password_and_origin_are_rejected(self):
        for headers, expected in (({}, 401), ({'Origin': 'http://untrusted.invalid'}, 403)):
            request = urllib.request.Request(self.base_url + '/api/auth/login', data=json.dumps({
                'username': 'test.admin', 'password': 'wrong'
            }).encode(), headers={'Content-Type': 'application/json', **headers})
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(request, timeout=10)
            self.assertEqual(caught.exception.code, expected)

    def test_private_files_are_not_served(self):
        for path in ('/data/projekt-dashboard.backup.json', '/.git/config', '/storage_server.py'):
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(self.base_url + path, timeout=10)
            self.assertEqual(caught.exception.code, 403)

    def test_supported_password_formats(self):
        handler = object.__new__(storage.StorageHandler)
        password = 'test-password'
        sha = hashlib.sha256(password.encode()).hexdigest()
        derived = hashlib.pbkdf2_hmac('sha256', password.encode(), b'salt', 10000).hex()
        for stored in (sha, 'compat$fallback:0$' + sha, 'pbkdf2$10000$73616c74$' + derived):
            self.assertTrue(handler._verify_login_password(password, stored))
            self.assertFalse(handler._verify_login_password('wrong', stored))

    def test_parallel_writes_and_targeted_reads(self):
        entries = {'load-test-' + str(index): 'value-' + str(index) for index in range(24)}

        with ThreadPoolExecutor(max_workers=12) as executor:
            write_results = list(executor.map(
                lambda item: self.request_json('POST', '/api/kv', {'key': item[0], 'value': item[1], 'baseValue': None}),
                entries.items()
            ))
        self.assertTrue(all(status == 200 for status, _payload in write_results))

        def read_entry(item):
            key, expected_value = item
            path = '/api/kv?key=' + urllib.parse.quote(key, safe='')
            status, payload = self.request_json('GET', path)
            return status, payload, expected_value

        with ThreadPoolExecutor(max_workers=12) as executor:
            read_results = list(executor.map(read_entry, entries.items()))

        for status, payload, expected_value in read_results:
            self.assertEqual(status, 200)
            self.assertTrue(payload['exists'])
            self.assertEqual(payload['value'], expected_value)

        status, snapshot = self.request_json('GET', '/api/kv')
        self.assertEqual(status, 200)
        self.assertEqual({key: snapshot[key] for key in entries}, entries)

    def test_targeted_read_reports_deleted_key(self):
        key = 'deleted-key'
        self.request_json('POST', '/api/kv', {'key': key, 'value': 'temporary', 'baseValue': None})
        self.request_json('POST', '/api/kv', {'key': key, 'value': None, 'baseValue': 'temporary'})

        status, payload = self.request_json('GET', '/api/kv?key=' + key)
        self.assertEqual(status, 200)
        self.assertFalse(payload['exists'])
        self.assertIsNone(payload['value'])

    def test_health_request_does_not_wait_for_running_backup(self):
        storage.BACKUP_RUN_LOCK.acquire()
        try:
            status, payload = self.request_json('GET', '/api/health')
        finally:
            storage.BACKUP_RUN_LOCK.release()

        self.assertEqual(status, 200)
        self.assertEqual(payload['status'], 'ok')


if __name__ == '__main__':
    unittest.main()