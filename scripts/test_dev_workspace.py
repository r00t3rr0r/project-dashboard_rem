import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import dev_workspace  # noqa: E402
import storage_server as storage  # noqa: E402

DevError = dev_workspace.DevWorkspaceError


def git(cwd, *args):
    return subprocess.run(['git', '-c', 'user.email=t@example.com', '-c', 'user.name=Test', *args], cwd=cwd, check=True,
                          capture_output=True, text=True).stdout


class DevWorkspaceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = self.tmp.name
        self.remote_base = 'file://' + os.path.join(base, 'remote')
        self.bare = os.path.join(base, 'remote', 'acme', 'app.git')
        work = os.path.join(base, 'work')
        self.root = os.path.join(base, 'workspaces')
        self.sessions = os.path.join(base, 'sessions')
        os.makedirs(self.bare)
        git(self.bare, 'init', '--bare', '-q', '-b', 'main')
        git(base, 'clone', '-q', self.bare, work)
        os.makedirs(os.path.join(work, 'src'))
        with open(os.path.join(work, 'src', 'app.js'), 'w') as handle:
            handle.write('function greet(name) {\n    return "Hallo " + name;\n}\nmodule.exports = greet;\n')
        with open(os.path.join(work, '.env'), 'w') as handle:
            handle.write('TOKEN=secret\n')
        git(work, 'add', '-A', '-f')
        git(work, 'commit', '-q', '-m', 'init')
        git(work, 'push', '-q', 'origin', 'HEAD:main')

    def tearDown(self):
        self.tmp.cleanup()

    def prepare(self, session='session-0001', work_branch=''):
        return dev_workspace.prepare(self.root, session, 'p1', 'acme', 'app', '', work_branch, '',
                                     remote_base=self.remote_base)

    def test_remote_head_access_error_preserves_status(self):
        error = dev_workspace.repo_search.RepoSearchError('Repository nicht gefunden oder kein Zugriff', status=403)
        with mock.patch.object(dev_workspace.repo_search, '_remote_head', side_effect=error):
            with self.assertRaises(DevError) as raised:
                self.prepare()
        self.assertEqual(raised.exception.status, 403)

    def test_full_cycle_applies_edits_commits_and_pushes_only_to_the_work_branch(self):
        prepared = self.prepare()
        self.assertEqual((prepared['action'], prepared['baseBranch'], prepared['currentBranch']), ('cloned', 'main', 'main'))
        self.assertIn('src/app.js', [entry['path'] for entry in prepared['files']])
        self.assertNotIn('.env', [entry['path'] for entry in prepared['files']])
        with self.assertRaises(DevError):
            dev_workspace.commit(self.root, 'session-0001', 'feat: x')
        with self.assertRaises(DevError):
            dev_workspace.checkout_work_branch(self.root, 'session-0001', 'main')
        self.assertTrue(dev_workspace.checkout_work_branch(self.root, 'session-0001', 'ki/greeting')['created'])

        # Indentation differs from the file: the tolerant line match still applies it exactly once.
        applied = dev_workspace.apply_edits(self.root, 'session-0001', [
            {'op': 'replace', 'path': 'src/app.js', 'search': '\treturn "Hallo " + name;', 'replace': '    return `Hallo ${name}!`;'},
            {'op': 'replace', 'path': 'src/new.js', 'search': '', 'replace': 'module.exports = 1;\n'},
        ])
        self.assertTrue(applied['ok'])
        self.assertEqual(applied['results'][0]['mode'], 'indentation')
        self.assertEqual(sorted(item['path'] for item in applied['files']), ['src/app.js', 'src/new.js'])
        self.assertIn('+    return `Hallo ${name}!`;', applied['patch'])

        committed = dev_workspace.commit(self.root, 'session-0001', 'feat: begruessung', 'Ada')
        self.assertEqual(sorted(committed['files']), ['src/app.js', 'src/new.js'])
        dev_workspace.push(self.root, 'session-0001', '', remote_base=self.remote_base)
        self.assertEqual(git(self.tmp.name, '--git-dir=' + self.bare, 'log', '-1', '--format=%s%x1f%an', 'ki/greeting').strip(), 'feat: begruessung\x1fAda')
        self.assertEqual(git(self.tmp.name, '--git-dir=' + self.bare, 'log', '-1', '--format=%s', 'main').strip(), 'init')

    def test_failed_edit_writes_nothing_and_rejects_unsafe_paths(self):
        self.prepare()
        result = dev_workspace.apply_edits(self.root, 'session-0001', [
            {'op': 'replace', 'path': 'src/app.js', 'search': 'function greet(name) {', 'replace': 'function hi(name) {'},
            {'op': 'replace', 'path': 'src/app.js', 'search': 'not in the file', 'replace': 'x'},
            {'op': 'write', 'path': '../escape.js', 'content': 'x'},
            {'op': 'write', 'path': '.git/config', 'content': 'x'},
            {'op': 'write', 'path': 'config/.env', 'content': 'x'},
        ])
        self.assertFalse(result['ok'])
        self.assertEqual([item['ok'] for item in result['results']], [True, False, False, False, False])
        self.assertIn('nicht gefunden', result['results'][1]['error'])
        self.assertEqual(dev_workspace.diff(self.root, 'session-0001')['files'], [])
        with self.assertRaises(DevError):
            dev_workspace.apply_replace('a\nb\na\nb\n', 'a\nb', 'c')
        overwrite = dev_workspace.apply_edits(self.root, 'session-0001', [{'op': 'write', 'path': 'src/app.js', 'content': 'x'}])
        self.assertIn('existiert bereits', overwrite['results'][0]['error'])
        self.assertTrue(dev_workspace.apply_edits(self.root, 'session-0001', [
            {'op': 'write', 'path': 'src/app.js', 'content': 'x\n', 'overwrite': True}])['ok'])
        with open(os.path.join(self.root, 'session-0001', 'legacy.txt'), 'wb') as handle:
            handle.write('Gr\xfc\xdfe\n'.encode('latin-1'))
        legacy = dev_workspace.apply_edits(self.root, 'session-0001', [{'op': 'replace', 'path': 'legacy.txt', 'search': 'Gr', 'replace': 'Hi'}])
        self.assertIn('UTF-8', legacy['results'][0]['error'])

    def test_read_files_masks_secrets_and_skips_secret_files(self):
        self.prepare()
        files = dev_workspace.read_files(self.root, 'session-0001', ['src/app.js', '.env', 'missing.js'])['files']
        self.assertTrue(files[0]['exists'])
        self.assertIn('function greet', files[0]['content'])
        self.assertIn('Geheimnis', files[1]['skipped'])
        self.assertFalse(files[2]['exists'])

    def test_syntax_check_covers_direct_changes_of_the_working_copy(self):
        self.prepare()
        workspace, _meta = dev_workspace.require_workspace(self.root, 'session-0001')
        with open(os.path.join(workspace, 'src', 'app.js'), 'a') as handle:
            handle.write('function broken( {\n')
        with open(os.path.join(workspace, 'data.json'), 'w') as handle:
            handle.write('{"ok": true}\n')
        os.makedirs(os.path.join(workspace, 'src', '__pycache__'))
        with open(os.path.join(workspace, 'src', '__pycache__', 'app.cpython-313.pyc'), 'wb') as handle:
            handle.write(b'\0generated')
        result = dev_workspace.syntax_check_changes(self.root, 'session-0001')
        # Generated artifacts of tests or the agent are excluded locally and never staged.
        self.assertEqual(sorted(result['files']), ['data.json', 'src/app.js'])
        if dev_workspace._node_binary():
            self.assertEqual([problem['path'] for problem in result['syntax']], ['src/app.js'])

    def test_missing_clone_resumes_from_the_pushed_work_branch(self):
        self.prepare(work_branch='ki/resume')
        dev_workspace.checkout_work_branch(self.root, 'session-0001', 'ki/resume')
        dev_workspace.apply_edits(self.root, 'session-0001', [{'op': 'write', 'path': 'NOTES.md', 'content': 'x\n'}])
        dev_workspace.commit(self.root, 'session-0001', 'docs: notes')
        dev_workspace.push(self.root, 'session-0001', '', remote_base=self.remote_base)
        import shutil
        shutil.rmtree(os.path.join(self.root, 'session-0001'))
        resumed = self.prepare(work_branch='ki/resume')
        self.assertEqual((resumed['action'], resumed['currentBranch']), ('resumed', 'ki/resume'))
        self.assertIn('NOTES.md', [entry['path'] for entry in resumed['files']])
        with self.assertRaises(DevError):
            dev_workspace.prepare(self.root, 'session-0001', 'other-project', 'acme', 'app', '', '', '',
                                  remote_base=self.remote_base)
        foreign = self.prepare(session='session-0002', work_branch='ki/resume')
        self.assertEqual((foreign['action'], foreign['currentBranch']), ('cloned', 'main'))

    def test_sessions_are_saved_listed_and_deleted_per_project(self):
        session = {'id': 'session-0002', 'projectId': 'p1', 'title': 'Login', 'status': 'planned',
                   'updatedAt': '2026-12-05T10:00:00Z', 'plan': {'steps': [{'status': 'done'}, {'status': 'pending'}]}}
        dev_workspace.save_session(self.sessions, 'p1', session)
        with self.assertRaises(DevError):
            dev_workspace.save_session(self.sessions, 'p2', session)
        listed = dev_workspace.list_sessions(self.sessions, 'p1')
        self.assertEqual((listed[0]['id'], listed[0]['stepCount'], listed[0]['doneCount']), ('session-0002', 2, 1))
        self.assertEqual(dev_workspace.list_sessions(self.sessions, 'p2'), [])
        self.assertEqual(dev_workspace.load_session(self.sessions, 'p1', 'session-0002')['title'], 'Login')
        dev_workspace.delete_session(self.sessions, self.root, 'p1', 'session-0002')
        with self.assertRaises(DevError):
            dev_workspace.load_session(self.sessions, 'p1', 'session-0002')

    def test_session_revision_rejects_stale_device_writes(self):
        first = {'id': 'revision-session', 'projectId': 'p1', 'notes': 'Original'}
        created = dev_workspace.save_session(self.sessions, 'p1', first)
        self.assertEqual(created['revision'], 1)
        current = dev_workspace.load_session(self.sessions, 'p1', first['id'])
        updated = dev_workspace.save_session(self.sessions, 'p1', dict(current, notes='New'))
        self.assertEqual(updated['revision'], 2)
        with self.assertRaises(DevError) as caught:
            dev_workspace.save_session(self.sessions, 'p1', dict(current, notes='Stale'))
        self.assertEqual(caught.exception.status, 409)
        saved = dev_workspace.load_session(self.sessions, 'p1', first['id'])
        self.assertEqual((saved['notes'], saved['revision']), ('New', 2))


class ApplyPrecisionTest(unittest.TestCase):
    CODE = 'def total(items):\n    result = 0\n    for item in items:\n        result += item.price\n    return result\n'

    def test_replacement_is_reindented_to_the_matched_lines(self):
        updated, mode = dev_workspace.apply_replace(
            self.CODE, 'for item in items:\n    result += item.price',
            'for item in items:\n    if item.active:\n        result += item.price')
        self.assertEqual(mode, 'indentation')
        self.assertIn('    for item in items:\n        if item.active:\n            result += item.price\n', updated)

    def test_near_exact_search_applies_and_otherwise_names_the_closest_lines(self):
        updated, mode = dev_workspace.apply_replace(
            self.CODE, '    for item in items:\n        result += item.price;', '    return 0')
        self.assertEqual(mode, 'fuzzy')
        self.assertEqual(updated, 'def total(items):\n    result = 0\n    return 0\n    return result\n')
        with self.assertRaises(DevError) as caught:
            dev_workspace.apply_replace(self.CODE, '    for entry in entries:\n        result += entry.cost', 'x')
        self.assertIn('Zeilen 3-4', str(caught.exception))
        self.assertIn('        result += item.price', str(caught.exception))

    def test_syntax_errors_introduced_by_edits_are_reported_but_old_ones_are_not(self):
        problems = dev_workspace._syntax_problems(
            {'a.py': 'def broken(:\n    pass\n', 'old.py': 'def x(:\n', 'data.json': '{"a": 1,}', 'ok.py': 'x = 1\n',
             'gone.py': None},
            {'old.py': 'def x(\n'})
        self.assertEqual(sorted(problem['path'] for problem in problems), ['a.py', 'data.json'])
        self.assertEqual(problems[0]['line'], 1)
        self.assertIn('1| def broken(:', problems[0]['excerpt'])

    @unittest.skipUnless(dev_workspace._node_binary(), 'node not installed')
    def test_javascript_is_parsed_with_node_check_including_es_modules(self):
        self.assertIsNone(dev_workspace.syntax_error('a.js', 'import x from "y";\nexport default x;\n'))
        self.assertIsNone(dev_workspace.syntax_error('a.js', 'const el = <Button onClick={go}>Hi</Button>;\n'))
        line, message = dev_workspace.syntax_error('a.js', 'function a() {\n  return 1;\n\nmodule.exports = a;\n')
        self.assertIn('SyntaxError', message)


class DevRoutesTest(unittest.TestCase):
    def handler(self, payload):
        handler = object.__new__(storage.StorageHandler)
        body = json.dumps(payload).encode()
        handler.headers = {'Content-Length': str(len(body)), 'X-GitHub-Token': 'tok'}
        handler.rfile = mock.MagicMock()
        handler.rfile.read.return_value = body
        return handler

    def test_checks_are_disabled_unless_enabled_on_the_server(self):
        handler = self.handler({'sessionId': 'session-0001', 'command': 'true'})
        with mock.patch.object(handler, '_require_admin', return_value=True), \
                mock.patch.object(storage, 'DEV_CHECKS_ENABLED', False), \
                mock.patch.object(storage.dev_workspace, 'run_check') as run, \
                mock.patch.object(handler, '_send_json') as send:
            handler._handle_dev_post('/api/dev/check')
        run.assert_not_called()
        self.assertEqual(send.call_args.kwargs['status'], 403)

    def test_dev_runs_are_stored_sanitized_listed_and_removed(self):
        handler = self.handler({'sessionId': 'session-0001', 'taskId': 't1', 'percent': 140, 'title': 'x' * 500,
                                'steps': [{'title': 'A', 'status': 'bogus'}], 'logs': [{'t': 1, 'level': 'git', 'msg': 'ok'}]})
        handler._verified_session = ('emp1', False)
        storage.DEV_RUNS.clear()
        with mock.patch.object(handler, '_require_admin', return_value=True), mock.patch.object(handler, '_send_json'):
            handler._handle_dev_post('/api/dev/run')
        reader = object.__new__(storage.StorageHandler)
        with mock.patch.object(reader, '_send_json') as send:
            reader._handle_dev_get(storage.urlparse('/api/dev/runs'))
        run = send.call_args.args[0]['runs'][0]
        self.assertEqual((run['taskId'], run['percent'], len(run['title']), run['steps'][0]['status']), ('t1', 100, 200, 'pending'))
        handler = self.handler({'sessionId': 'session-0001', 'finished': True})
        handler._verified_session = ('emp1', False)
        with mock.patch.object(handler, '_require_admin', return_value=True), mock.patch.object(handler, '_send_json'):
            handler._handle_dev_post('/api/dev/run')
        self.assertEqual(storage.DEV_RUNS, {})

    def test_commit_with_push_forwards_the_token_header(self):
        handler = self.handler({'sessionId': 'session-0001', 'message': 'feat: x', 'push': True})
        with mock.patch.object(handler, '_require_admin', return_value=True), \
                mock.patch.object(storage.dev_workspace, 'commit', return_value={'ok': True, 'sha': 'a'}), \
                mock.patch.object(storage.dev_workspace, 'push', return_value={'ok': True}) as push, \
                mock.patch.object(handler, '_send_json') as send:
            handler._handle_dev_post('/api/dev/commit')
        self.assertEqual(push.call_args.args[2], 'tok')
        self.assertEqual(send.call_args.args[0]['push'], {'ok': True})


if __name__ == '__main__':
    unittest.main()
