import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import wave
from concurrent.futures import ThreadPoolExecutor
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

import storage_server as storage
import voice_inbox as voice


class VoiceInboxTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.patches = [
            mock.patch.object(storage, 'DB_PATH', os.path.join(self.tmp.name, 'main.sqlite')),
            mock.patch.object(storage, 'VOICE_DB_PATH', os.path.join(self.tmp.name, 'voice.sqlite')),
            mock.patch.object(storage, 'ensure_daily_backup'),
            mock.patch.object(storage, 'schedule_full_backup'),
            mock.patch.object(storage.VOICE_EXECUTOR, 'submit'),
            mock.patch.object(storage, 'VOICE_SLOTS', threading.BoundedSemaphore(5)),
        ]
        for patch in self.patches:
            patch.start()
        conn = storage.open_db_connection()
        conn.execute('CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL, updatedAt TEXT NOT NULL)')
        employees = []
        for role in ('employee', 'management', 'admin'):
            employees.append({'id': role, 'name': role, 'auth': {'accessLevel': role, 'login': {
                'enabled': True, 'username': role, 'passwordHash': hashlib.sha256(b'password').hexdigest()}}})
        for key, value in [('pd_employees', employees), ('pd_projects', [{'id': 'p1', 'name': 'Projekt'}]),
                           ('pd_tasks', [])]:
            conn.execute('INSERT INTO kv_store VALUES (?, ?, ?)', (key, json.dumps(value), storage.utc_now_iso_z()))
        conn.commit()
        conn.close()
        self.server = storage.DashboardHTTPServer(('127.0.0.1', 0), storage.StorageHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.url = 'http://127.0.0.1:' + str(self.server.server_address[1])
        self.cookies = {}
        for role in ('employee', 'management', 'admin'):
            payload = json.dumps({'username': role, 'password': 'password'}).encode()
            request = urllib.request.Request(self.url + '/api/auth/login', data=payload,
                                             headers={'Content-Type': 'application/json'})
            with urllib.request.urlopen(request) as response:
                self.cookies[role] = response.headers['Set-Cookie'].split(';')[0]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        for patch in reversed(self.patches):
            patch.stop()
        self.tmp.cleanup()

    def request(self, role, path, body=None, content_type='application/json'):
        headers = {'Cookie': self.cookies[role], 'Content-Type': content_type}
        request = urllib.request.Request(self.url + path, data=body, headers=headers)
        try:
            with urllib.request.urlopen(request) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()

    def test_submit_process_review_and_atomic_adoption(self):
        status, body = self.request('employee', '/api/voice', b'fake audio', 'audio/webm')
        self.assertEqual(status, 201)
        entry_id = json.loads(body)['id']
        self.assertEqual(self.request('employee', '/api/voice')[0], 403)
        self.assertEqual(self.request('employee', '/api/voice/audio/' + entry_id)[0], 403)
        own = json.loads(self.request('employee', '/api/voice/mine')[1])['entries']
        self.assertEqual((len(own), own[0]['id']), (1, entry_id))
        self.assertNotIn('transcript', own[0])
        self.assertEqual(json.loads(self.request('admin', '/api/voice/mine')[1])['entries'], [])
        self.assertEqual(self.request('management', '/api/voice/audio/' + entry_id), (200, b'fake audio'))
        with mock.patch.object(voice, '_transcribe', return_value='Bitte Aufgabe erstellen'), \
                mock.patch.object(voice, '_classify', return_value=[
                    {'title': 'Entwurf', 'description': '', 'projectId': 'p1', 'subtasks': ['Teil']}
                ]):
            voice.process(storage.connect_sqlite, storage.VOICE_DB_PATH, entry_id, lambda: [])
        status, body = self.request('management', '/api/voice')
        self.assertEqual(status, 200)
        entry = json.loads(body)['entries'][0]
        self.assertEqual((entry['status'], entry['transcript']), ('ready', 'Bitte Aufgabe erstellen'))
        tasks = [{'title': 'Geprüft', 'description': 'Text', 'projectId': 'p1',
                  'assigneeId': 'employee', 'subtasks': ['Teil']}]
        payload = json.dumps({'id': entry_id, 'tasks': tasks}).encode()
        self.assertEqual(self.request('employee', '/api/voice/approve', payload)[0], 403)
        self.assertEqual(self.request('management', '/api/voice/approve', payload)[0], 200)
        self.assertEqual(self.request('admin', '/api/voice/approve', payload)[0], 409)
        conn = storage.open_db_connection()
        try:
            saved = json.loads(conn.execute("SELECT value FROM kv_store WHERE key='pd_tasks'").fetchone()[0])
        finally:
            conn.close()
        self.assertEqual(len(saved), 1)
        self.assertEqual(saved[0]['title'], 'Geprüft')
        self.assertEqual(saved[0]['assignmentResponses']['employee']['status'], 'pending')
        self.assertEqual(saved[0]['subtasks'][0]['title'], 'Teil')
        self.assertEqual(voice.list_entries(storage.connect_sqlite, storage.VOICE_DB_PATH)[0]['status'], 'adopted')

    def test_upload_runs_background_processing(self):
        with ThreadPoolExecutor(max_workers=1) as executor, \
                mock.patch.object(storage, 'VOICE_EXECUTOR', executor), \
                mock.patch.object(voice, '_transcribe', return_value='Text'), \
                mock.patch.object(voice, '_classify', return_value=[
                    {'title': 'Aufgabe', 'description': '', 'projectId': 'p1', 'subtasks': []}]):
            status, body = self.request('employee', '/api/voice', b'audio', 'audio/webm')
            self.assertEqual(status, 201)
            entry_id = json.loads(body)['id']
            executor.shutdown(wait=True)
        entries = voice.list_entries(storage.connect_sqlite, storage.VOICE_DB_PATH)
        self.assertEqual((entries[0]['id'], entries[0]['status']), (entry_id, 'ready'))
        self.assertEqual(entries[0]['tasks'][0]['title'], 'Aufgabe')

    def test_expiry_retry_and_recovery(self):
        entry_id = voice.create(storage.connect_sqlite, storage.VOICE_DB_PATH, 'employee', 'E', 'audio/ogg', b'a')
        with mock.patch.object(voice, '_transcribe', side_effect=RuntimeError('Modell fehlt')):
            voice.process(storage.connect_sqlite, storage.VOICE_DB_PATH, entry_id, lambda: [])
        self.assertEqual(voice.list_entries(storage.connect_sqlite, storage.VOICE_DB_PATH)[0]['status'], 'error')
        self.assertTrue(voice.retry(storage.connect_sqlite, storage.VOICE_DB_PATH, entry_id))
        voice.recover(storage.connect_sqlite, storage.VOICE_DB_PATH)
        self.assertEqual(voice.list_entries(storage.connect_sqlite, storage.VOICE_DB_PATH)[0]['status'], 'error')
        conn = storage.connect_sqlite(storage.VOICE_DB_PATH)
        conn.execute('UPDATE voice_entries SET created=? WHERE id=?', (time.time() - voice.RETENTION_SECONDS - 1, entry_id))
        conn.commit()
        conn.close()
        self.assertIsNone(voice.audio_for(storage.connect_sqlite, storage.VOICE_DB_PATH, entry_id))
        voice.cleanup(storage.connect_sqlite, storage.VOICE_DB_PATH)
        conn = storage.connect_sqlite(storage.VOICE_DB_PATH)
        self.assertEqual(conn.execute('SELECT count(*) FROM voice_entries').fetchone()[0], 0)
        conn.close()

    def test_missing_project_and_invalid_audio_are_rejected(self):
        self.assertEqual(self.request('employee', '/api/voice', b'data', 'text/html')[0], 400)
        entry_id = voice.create(storage.connect_sqlite, storage.VOICE_DB_PATH, 'employee', 'E', 'audio/ogg', b'a')
        voice.set_status(storage.connect_sqlite, storage.VOICE_DB_PATH, entry_id, 'ready', tasks=[])
        payload = json.dumps({'id': entry_id, 'tasks': [{'title': 'X', 'projectId': 'missing', 'subtasks': []}]}).encode()
        self.assertEqual(self.request('management', '/api/voice/approve', payload)[0], 400)
        self.assertEqual(voice.list_entries(storage.connect_sqlite, storage.VOICE_DB_PATH)[0]['status'], 'ready')

    def test_retry_after_status_write_failure_does_not_duplicate_tasks(self):
        entry_id = voice.create(storage.connect_sqlite, storage.VOICE_DB_PATH, 'employee', 'E', 'audio/ogg', b'a')
        voice.set_status(storage.connect_sqlite, storage.VOICE_DB_PATH, entry_id, 'ready', tasks=[])
        payload = json.dumps({'id': entry_id, 'tasks': [{'title': 'X', 'projectId': 'p1', 'subtasks': []}]}).encode()
        with mock.patch.object(voice, 'set_status', return_value=False):
            self.assertEqual(self.request('management', '/api/voice/approve', payload)[0], 400)
        self.assertEqual(self.request('management', '/api/voice/approve', payload)[0], 200)
        conn = storage.open_db_connection()
        try:
            tasks = json.loads(conn.execute("SELECT value FROM kv_store WHERE key='pd_tasks'").fetchone()[0])
            self.assertEqual(len(tasks), 1)
        finally:
            conn.close()

    def test_claude_response_requires_completion_and_known_project(self):
        result = {'stop_reason': 'end_turn', 'content': [{'type': 'text', 'text': json.dumps({
            'tasks': [{'title': 'Aufgabe', 'projectId': 'invented', 'subtasks': ['Teil']}]})}]}
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.read.return_value = json.dumps(result).encode()
        with mock.patch.dict(os.environ, {'ANTHROPIC_API_KEY': 'test', 'PROJECT_DASHBOARD_CLAUDE_MODEL': 'test'}), \
                mock.patch.object(voice.urllib.request, 'urlopen', return_value=response):
            tasks = voice._classify('Text', [{'id': 'p1', 'name': 'Projekt'}])
            self.assertEqual(tasks[0]['projectId'], '')
            result['stop_reason'] = 'max_tokens'
            response.read.return_value = json.dumps(result).encode()
            with self.assertRaises(RuntimeError):
                voice._classify('Text', [])

    @unittest.skipUnless(shutil.which('ffmpeg'), 'ffmpeg is not installed')
    def test_ffmpeg_conversion_passes_local_wav_to_whisper(self):
        sample = io.BytesIO()
        with wave.open(sample, 'wb') as audio:
            audio.setnchannels(1)
            audio.setsampwidth(2)
            audio.setframerate(16000)
            audio.writeframes(b'\0\0' * 1600)
        model = os.path.join(self.tmp.name, 'model.bin')
        with open(model, 'wb') as handle:
            handle.write(b'model')
        real_run = subprocess.run
        def run(args, **kwargs):
            if args[0] == 'whisper-cli':
                self.assertTrue(os.path.isfile(args[-1]))
                return subprocess.CompletedProcess(args, 0, stdout=b'Test', stderr=b'')
            return real_run(args, **kwargs)
        with mock.patch.dict(os.environ, {'PROJECT_DASHBOARD_WHISPER_MODEL': model}), \
                mock.patch.object(voice, 'SCRATCH_DIR', os.path.join(self.tmp.name, 'scratch')), \
                mock.patch.object(voice.subprocess, 'run', side_effect=run):
            self.assertEqual(voice._transcribe(sample.getvalue(), 'audio/wav'), 'Test')


if __name__ == '__main__':
    unittest.main()
