import json
import os
import shutil
import sys
import tempfile
import time
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import dev_live  # noqa: E402
import dev_runtime  # noqa: E402

APP = '''
import http.server, json, os
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/env':
            body = json.dumps({'secret': os.environ.get('MY_API_TOKEN'), 'port': os.environ.get('PORT')}).encode()
            self.send_response(200); self.send_header('Content-Type', 'application/json')
        elif self.path == '/away':
            body = b''; self.send_response(302); self.send_header('Location', 'http://example.com/')
        else:
            body = b'<html><body><h1>Rechner</h1><button id="go" onclick="document.querySelector(\\'h1\\').textContent=\\'Ergebnis 6\\'">Rechnen</button></body></html>'
            self.send_response(200); self.send_header('Content-Type', 'text/html')
        self.end_headers(); self.wfile.write(body)
    def log_message(self, *args):
        pass
http.server.HTTPServer(('127.0.0.1', int(os.environ['PORT'])), Handler).serve_forever()
'''


def wait_for(predicate, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.2)
    raise AssertionError('Zeitüberschreitung')


class RuntimeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        with open(os.path.join(self.tmp.name, 'app.py'), 'w') as handle:
            handle.write(APP)

    def tearDown(self):
        dev_runtime.stop_all()
        self.tmp.cleanup()

    def start(self):
        with mock.patch.dict(os.environ, {'MY_API_TOKEN': 'geheim', 'PROJECT_DASHBOARD_DEV_CHECKS': '1'}):
            dev_runtime.start('session-0001', self.tmp.name, sys.executable + ' app.py')
        return wait_for(lambda: dev_runtime.status('session-0001')['state'] in ('running', 'failed')
                        and dev_runtime.status('session-0001'))

    def test_runs_isolated_on_its_own_port_without_secrets_and_never_follows_redirects(self):
        state = self.start()
        self.assertEqual(state['state'], 'running', state.get('error'))
        env = dev_runtime.request('session-0001', 'GET', '/env')
        self.assertEqual(env['status'], 200)
        self.assertIn('"secret": null', env['body'])
        self.assertIn('"port": "' + str(state['port']) + '"', env['body'])
        away = dev_runtime.request('session-0001', 'GET', '/away')
        self.assertEqual((away['status'], away['headers'].get('Location')), (302, 'http://example.com/'))
        for path in ('http://example.com/', '//example.com/', '/a b'):
            with self.assertRaises(dev_runtime.RuntimeError_):
                dev_runtime.request('session-0001', 'GET', path)
        dev_runtime.stop('session-0001')
        self.assertEqual(dev_runtime.status('session-0001')['state'], 'stopped')
        with self.assertRaises(dev_runtime.RuntimeError_):
            dev_runtime.request('session-0001', 'GET', '/')

    def test_failing_start_command_reports_the_exit(self):
        dev_runtime.start('session-0002', self.tmp.name, 'exit 3')
        state = wait_for(lambda: dev_runtime.status('session-0002')['state'] == 'failed' and dev_runtime.status('session-0002'))
        self.assertEqual(state['exitCode'], 3)

    def test_waits_for_a_slow_first_answer_once_the_port_is_open(self):
        with open(os.path.join(self.tmp.name, 'slow.py'), 'w') as handle:
            handle.write(APP.replace('    def do_GET(self):\n', '    def do_GET(self):\n        Handler.warm = getattr(Handler, "warm", 0) or __import__("time").sleep(1.5) or 1\n'))
        dev_runtime.start('session-0005', self.tmp.name, sys.executable + ' slow.py')
        phases = set()

        def ready():
            brief = dev_runtime.brief('session-0005')
            phases.add(brief['phase'])
            return brief['state'] in ('running', 'failed') and brief
        with mock.patch.object(dev_runtime, '_probe', wraps=dev_runtime._probe) as probe, \
                mock.patch.object(dev_runtime, 'PROBE_TIMEOUT_SECONDS', 1):
            state = wait_for(ready)
        self.assertEqual((state['state'], state['readyStatus']), ('running', 200), state.get('error'))
        self.assertGreaterEqual(state['readyMs'], 1500)
        self.assertIn('responding', phases)
        self.assertGreaterEqual(probe.call_count, 2)
        self.assertTrue(any('antwortet langsam' in entry['text'] for entry in dev_runtime.status('session-0005')['logs']))
        self.assertNotIn('logs', state)

    def test_prepares_env_test_data_and_logins_once_and_keeps_them_out_of_commits(self):
        import subprocess
        root = self.tmp.name
        subprocess.run(['git', 'init', '-q'], cwd=root, check=True)
        with open(os.path.join(root, '.env.example'), 'w') as handle:
            handle.write('APP_NAME=Shop\nSECRET_KEY=change-me\nAPI_TOKEN=\nDEBUG=false\n')
        subprocess.run(['git', 'add', '-A'], cwd=root, check=True)
        script = {'language': 'python', 'content': (
            'import os, json\n'
            'os.makedirs("data", exist_ok=True)\n'
            'runs = os.path.join("data", "runs.txt")\n'
            'open(runs, "a").write("x")\n'
            'json.dump({"user": os.environ["TEST_ADMIN_USER"]}, open(os.path.join("data", "users.json"), "w"))\n')}

        def boot(session, **extra):
            dev_runtime.start(session, root, sys.executable + ' app.py', setup_command='echo seeding',
                              env={'TEST_ADMIN_USER': 'admin@test.local', 'PORT': '1', 'bad key': 'x'}, setup_script=script, **extra)
            return wait_for(lambda: dev_runtime.status(session)['state'] in ('running', 'failed') and dev_runtime.status(session))

        state = boot('session-0006')
        self.assertEqual((state['state'], state['setupState'], state['envKeys']), ('running', 'done', ['TEST_ADMIN_USER']), state.get('error'))
        with open(os.path.join(root, '.env')) as handle:
            env_file = handle.read()
        self.assertIn('APP_NAME=Shop', env_file)
        self.assertNotIn('SECRET_KEY=change-me', env_file)
        self.assertRegex(env_file, r'API_TOKEN=[0-9a-f]{48}')
        self.assertIn('TEST_ADMIN_USER=admin@test.local', env_file)
        with open(os.path.join(root, 'data', 'users.json')) as handle:
            self.assertEqual(json.load(handle), {'user': 'admin@test.local'})
        status = subprocess.run(['git', 'status', '--porcelain', '--untracked-files=all'], cwd=root, capture_output=True, text=True).stdout
        self.assertNotIn('.env\n', status.replace('.env.example', ''))
        self.assertNotIn('data/', status)
        self.assertNotIn('.pd-testdata', status)
        dev_runtime.stop('session-0006')
        self.assertEqual(boot('session-0006')['setupState'], 'skipped')
        self.assertEqual(boot('session-0006', reset_setup=True)['setupState'], 'done')
        with open(os.path.join(root, 'data', 'runs.txt')) as handle:
            self.assertEqual(handle.read(), 'xx')

    def test_failing_preparation_stops_before_the_server_starts(self):
        dev_runtime.start('session-0007', self.tmp.name, sys.executable + ' app.py', setup_command='echo kaputt && exit 4')
        state = wait_for(lambda: dev_runtime.status('session-0007')['state'] == 'failed' and dev_runtime.status('session-0007'))
        self.assertEqual((state['setupState'], state['exitCode']), ('failed', 4))
        self.assertIn('Vorbereitung', state['error'])
        self.assertTrue(state['error'].endswith('– kaputt'))
        self.assertFalse(any('$ ' + sys.executable in entry['text'] for entry in state['logs']))

    def test_install_recovers_from_node_modules_left_by_an_interrupted_install(self):
        os.makedirs(os.path.join(self.tmp.name, 'node_modules', '.expo-sqlite-hT364vgp', 'build'))
        os.makedirs(os.path.join(self.tmp.name, 'apps', 'api', 'node_modules', '.semver-MioEpeGM'))
        install = ('if [ -d node_modules/.expo-sqlite-hT364vgp ] || [ -d apps/api/node_modules/.semver-MioEpeGM ]; then echo "npm ERR! errno -39"; '
                   'echo "npm ERR! ENOTEMPTY: directory not empty, rename"; exit 217; fi; mkdir -p node_modules/expo-sqlite')
        dev_runtime.start('session-0003', self.tmp.name, sys.executable + ' app.py', install)
        state = wait_for(lambda: dev_runtime.status('session-0003')['state'] in ('running', 'failed')
                         and dev_runtime.status('session-0003'))
        self.assertEqual(state['state'], 'running', state.get('error'))
        self.assertTrue(os.path.isdir(os.path.join(self.tmp.name, 'node_modules', 'expo-sqlite')))
        self.assertTrue(any('beschädigt' in entry['text'] for entry in state['logs']))

    def test_other_install_failures_are_not_retried(self):
        os.makedirs(os.path.join(self.tmp.name, 'node_modules', 'keep'))
        dev_runtime.start('session-0004', self.tmp.name, sys.executable + ' app.py', 'echo "npm ERR! 404 Not Found"; exit 1')
        state = wait_for(lambda: dev_runtime.status('session-0004')['state'] == 'failed' and dev_runtime.status('session-0004'))
        self.assertEqual(state['error'], 'Installation fehlgeschlagen (Exit 1).')
        self.assertTrue(os.path.isdir(os.path.join(self.tmp.name, 'node_modules', 'keep')))

    def alive(self, pid):
        return any(row[0] == pid for row in dev_runtime._process_table())

    def test_stop_ends_the_whole_project_including_detached_services_and_frees_the_port(self):
        # The app starts a service in its own session (like a daemonised backend); stop must still end it.
        start = (sys.executable + ' -c "import os,subprocess,sys; p=subprocess.Popen([\'sleep\',\'300\'], start_new_session=True); '
                 'open(\'backend.pid\',\'w\').write(str(p.pid)); os.execv(sys.executable,[sys.executable,\'app.py\'])"')
        dev_runtime.start('session-0005', self.tmp.name, start)
        state = wait_for(lambda: dev_runtime.status('session-0005')['state'] in ('running', 'failed') and dev_runtime.status('session-0005'))
        self.assertEqual(state['state'], 'running', state.get('error'))
        with open(os.path.join(self.tmp.name, 'backend.pid')) as handle:
            backend = int(handle.read().strip())
        self.assertTrue(self.alive(backend))
        result = dev_runtime.stop('session-0005')
        self.assertEqual((result['state'], result['portFree'], result['leftoverProcesses']), ('stopped', True, 0))
        self.assertFalse(self.alive(backend))

    @unittest.skipUnless(shutil.which('lsof'), 'lsof nicht verfügbar')
    def test_stop_ends_a_double_forked_server_that_still_holds_the_port(self):
        start = (sys.executable + ' -c "import subprocess,sys; subprocess.Popen([sys.executable,\'app.py\'], start_new_session=True)"; '
                 'exec sleep 300')
        dev_runtime.start('session-0007', self.tmp.name, start)
        state = wait_for(lambda: dev_runtime.status('session-0007')['state'] in ('running', 'failed') and dev_runtime.status('session-0007'))
        self.assertEqual(state['state'], 'running', state.get('error'))
        result = dev_runtime.stop('session-0007')
        self.assertTrue(result['portFree'])
        self.assertFalse(dev_runtime._port_in_use(state['port']))

    def test_stop_during_installation_never_starts_the_server(self):
        dev_runtime.start('session-0006', self.tmp.name, 'touch started; exec ' + sys.executable + ' app.py', 'sleep 1')
        wait_for(lambda: dev_runtime.status('session-0006')['state'] == 'installing')
        self.assertEqual(dev_runtime.stop('session-0006')['state'], 'stopped')
        time.sleep(1.5)
        self.assertFalse(os.path.exists(os.path.join(self.tmp.name, 'started')))

    @unittest.skipUnless(dev_live.available(), 'Playwright nicht installiert')
    def test_browser_scenario_runs_visibly_in_the_live_browser_and_reports_failed_expectations(self):
        self.assertEqual(self.start()['state'], 'running')
        self.addCleanup(dev_live.stop, 'session-0001')
        dev_live.run_scenario('session-0001', dev_runtime.base_url('session-0001'), [
            {'action': 'goto', 'path': '/'},
            {'action': 'click', 'selector': '#go'},
            {'action': 'expectText', 'text': 'Ergebnis 6'},
            {'action': 'expectText', 'text': 'Ergebnis 7'},
            {'action': 'goto', 'path': 'http://example.com/'},
        ], slow_mo=0, name='Rechner')
        live = wait_for(lambda: (dev_live.snapshot('session-0001').get('scenario') or {}).get('state') == 'running'
                        and dev_live.snapshot('session-0001'), 60)
        self.assertEqual((live['scenario']['name'], live['scenario']['total']), ('Rechner', 4))
        result = wait_for(lambda: dev_live.scenario_snapshot('session-0001', True)['state'] != 'running'
                          and dev_live.scenario_snapshot('session-0001', True), 60)
        self.assertEqual(result['state'], 'done', result.get('error'))
        self.assertEqual([step['status'] for step in result['steps']], ['passed', 'passed', 'passed', 'failed'])
        self.assertIn('Ergebnis 7', result['steps'][3]['error'])
        self.assertEqual((result['steps'][2]['expected'], result['steps'][1]['target']), ('Ergebnis 6', '#go'))
        self.assertTrue(result['steps'][3]['frame'])
        self.assertTrue(result['frame'])
        self.assertNotIn('frame', dev_live.scenario_snapshot('session-0001', False)['steps'][3])
        self.assertEqual(dev_live.snapshot('session-0001')['state'], 'running')


if __name__ == '__main__':
    unittest.main()
