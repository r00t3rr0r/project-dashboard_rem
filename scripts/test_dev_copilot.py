import os
import sys
import tempfile
import types
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import dev_copilot  # noqa: E402


def request(**fields):
    return types.SimpleNamespace(**fields)


class PermissionPolicyTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.workspace = os.path.join(self.tmp.name, 'ws')
        os.makedirs(os.path.join(self.workspace, 'src'))

    def tearDown(self):
        self.tmp.cleanup()

    def decide(self, kind, allow_shell=False, **fields):
        return dev_copilot.decide_permission(kind, request(**fields), self.workspace, allow_shell)[0]

    def test_files_are_only_accessible_inside_the_workspace_without_git_and_secrets(self):
        self.assertTrue(self.decide('read', path=os.path.join(self.workspace, 'src', 'app.js')))
        self.assertTrue(self.decide('write', file_name='src/new.js'))
        self.assertTrue(self.decide('read', path=os.path.join(self.workspace, '.env.example')))
        self.assertFalse(self.decide('read', path=os.path.join(self.workspace, '.env')))
        self.assertFalse(self.decide('write', file_name=os.path.join(self.workspace, 'certs', 'server.key')))
        self.assertFalse(self.decide('write', file_name=os.path.join(self.workspace, '.git', 'config')))
        self.assertFalse(self.decide('read', path=os.path.join(self.workspace, '..', 'other', 'file.txt')))
        self.assertFalse(self.decide('read', path='/etc/passwd'))

    def test_shell_needs_the_server_switch_and_never_changes_git_state(self):
        command = dict(full_command_text='npm test', possible_paths=[])
        self.assertFalse(self.decide('shell', **command))
        self.assertTrue(self.decide('shell', allow_shell=True, **command))
        self.assertTrue(self.decide('shell', allow_shell=True, full_command_text='git diff --stat && git status', possible_paths=[]))
        for text in ('git commit -am x', 'npm test && git push origin HEAD', 'git -C . checkout main', 'sudo rm -rf build'):
            self.assertFalse(self.decide('shell', allow_shell=True, full_command_text=text, possible_paths=[]), text)
        self.assertFalse(self.decide('shell', allow_shell=True, full_command_text='cat /Users/x/.ssh/id_rsa',
                                     possible_paths=['/Users/x/.ssh/id_rsa']))

    def test_web_mcp_and_memory_are_rejected(self):
        for kind in ('url', 'mcp', 'memory', 'extension-launch'):
            self.assertFalse(self.decide(kind), kind)

    def test_tool_lines_show_paths_relative_to_the_working_copy(self):
        self.assertEqual(dev_copilot._tool_title('view', {'path': os.path.join(self.workspace, 'src', 'app.js')}, self.workspace), 'view: src/app.js')
        self.assertEqual(dev_copilot._tool_title('bash', {'command': 'cd ' + self.workspace + ' && npm test'}, self.workspace), 'bash: npm test')

    def test_runtime_environment_drops_secrets_and_dashboard_settings(self):
        os.environ.update(PROJECT_DASHBOARD_X='1', MY_API_KEY='k', GH_TOKEN='t', LANG_TEST_OK='1')
        try:
            env = dev_copilot.runtime_env()
        finally:
            for key in ('PROJECT_DASHBOARD_X', 'MY_API_KEY', 'GH_TOKEN', 'LANG_TEST_OK'):
                os.environ.pop(key, None)
        self.assertNotIn('PROJECT_DASHBOARD_X', env)
        self.assertNotIn('MY_API_KEY', env)
        self.assertNotIn('GH_TOKEN', env)
        self.assertEqual(env['LANG_TEST_OK'], '1')
        self.assertEqual(env['GIT_TERMINAL_PROMPT'], '0')


if __name__ == '__main__':
    unittest.main()
