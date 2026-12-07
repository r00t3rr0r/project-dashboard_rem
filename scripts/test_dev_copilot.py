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

    def test_verification_keeps_the_working_copy_read_only_and_allows_scratch_and_local_servers(self):
        scratch = os.path.join(self.tmp.name, 'scratch')
        os.makedirs(scratch)

        def decide(kind, mode, **fields):
            return dev_copilot.decide_permission(kind, request(**fields), self.workspace, True, mode, scratch, (8766,))[0]

        self.assertTrue(decide('write', 'implement', file_name='src/app.js'))
        self.assertFalse(decide('write', 'verify', file_name='src/app.js'))
        self.assertTrue(decide('read', 'verify', path=os.path.join(self.workspace, 'src', 'app.js')))
        self.assertTrue(decide('write', 'verify', file_name=os.path.join(scratch, 'preview.html')))
        self.assertTrue(decide('shell', 'verify', full_command_text='ls', possible_paths=[os.path.join(scratch, 'x')]))
        self.assertTrue(decide('url', 'verify', url='http://127.0.0.1:5123/'))
        self.assertTrue(decide('url', 'verify', url='http://127.0.0.1:$PORT/index.html'))
        self.assertFalse(decide('url', 'verify', url='http://127.0.0.1:$(cat x)/'))
        self.assertFalse(decide('url', 'verify', url='http://127.0.0.1:8766/api/kv'))
        self.assertFalse(decide('url', 'verify', url='https://example.com/'))
        self.assertFalse(dev_copilot.decide_permission('url', request(url='http://127.0.0.1:5123/'), self.workspace, False)[0])
        self.assertEqual(dev_copilot._relative_text('cat ' + os.path.join(scratch, 'preview.html'), self.workspace, scratch), 'cat scratch/preview.html')

    def test_browser_check_only_opens_local_pages_and_files_of_the_run(self):
        import dev_browser
        scratch = os.path.join(self.tmp.name, 'scratch')
        os.makedirs(scratch)
        with open(os.path.join(scratch, 'preview.html'), 'w') as handle:
            handle.write('<p>x</p>')
        roots = [self.workspace, scratch]
        self.assertEqual(dev_browser.local_target('http://localhost:5000/a', roots), 'http://localhost:5000/a')
        self.assertTrue(dev_browser.local_target(os.path.join(scratch, 'preview.html'), roots).startswith('file://'))
        for url in ('https://example.com/', 'http://127.0.0.1:8766/', '/etc/hosts', 'file:///etc/hosts', 'javascript:alert(1)'):
            with self.assertRaises(dev_browser.BrowserError, msg=url):
                dev_browser.local_target(url, roots, (8766,))

    def test_web_mcp_and_memory_are_rejected(self):
        for kind in ('url', 'mcp', 'memory', 'extension-launch'):
            self.assertFalse(self.decide(kind), kind)

    def test_tool_lines_show_paths_relative_to_the_working_copy(self):
        self.assertEqual(dev_copilot._tool_title('view', {'path': os.path.join(self.workspace, 'src', 'app.js')}, self.workspace), 'view: src/app.js')
        self.assertEqual(dev_copilot._tool_title('bash', {'command': 'cd ' + self.workspace + ' && npm test'}, self.workspace), 'bash: npm test')

    def test_events_describe_thoughts_and_file_actions_for_the_live_view(self):
        from copilot.session_events import SessionEventType as T
        job = dev_copilot.Job('s1', self.workspace, '', False)
        handle = dev_copilot._event_handler(job)

        def emit(kind, **data):
            handle(types.SimpleNamespace(type=kind, data=types.SimpleNamespace(**data), agent_id=None))

        emit(T.ASSISTANT_REASONING_DELTA, delta_content='**Struktur prüfen**\nIch lese ', reasoning_id='r1')
        self.assertIn('Struktur', job.snapshot(0)['reasoning'])
        emit(T.ASSISTANT_INTENT, intent='Exploring codebase')
        emit(T.TOOL_EXECUTION_START, tool_call_id='i', tool_name='report_intent', arguments={'intent': 'x'})
        emit(T.TOOL_EXECUTION_COMPLETE, tool_call_id='i', success=True, error=None, result=None, file_edits=None)
        emit(T.TOOL_EXECUTION_START, tool_call_id='a', tool_name='view', arguments={'path': os.path.join(self.workspace, 'src', 'app.js')})
        emit(T.TOOL_EXECUTION_START, tool_call_id='b', tool_name='edit',
             arguments={'path': os.path.join(self.workspace, 'src', 'app.js'), 'old_str': 'a', 'new_str': 'b'})
        emit(T.TOOL_EXECUTION_START, tool_call_id='c', tool_name='bash', arguments={'command': 'npm test'})
        emit(T.TOOL_SHELL_OUTPUT, tool_call_id='c', text='ok 1\n', sequence=1)
        self.assertEqual(job.snapshot(0)['running'], [{'id': 'c', 'output': 'ok 1\n', 'progress': ''}])
        emit(T.TOOL_EXECUTION_COMPLETE, tool_call_id='b', success=True, error=None,
             result=types.SimpleNamespace(content='done', detailed_content='diff --git a' + os.path.join(self.workspace, 'src', 'app.js') + '\n-a\n+b\n'),
             file_edits=[types.SimpleNamespace(kind=types.SimpleNamespace(value='edit'), path=os.path.join(self.workspace, 'src', 'app.js'))])
        emit(T.ASSISTANT_MESSAGE, content='Jetzt prüfe ich die Tests.', tool_requests=[object()])
        emit(T.ASSISTANT_MESSAGE, content='Erledigt.\nZUSAMMENFASSUNG: ok', tool_requests=None)
        events = job.snapshot(0)['events']
        self.assertEqual([event['kind'] for event in events], ['intent', 'reasoning', 'tool', 'tool', 'tool', 'tool-result', 'reasoning', 'message'])
        self.assertEqual(events[1]['title'], '**Struktur prüfen**')
        self.assertEqual(job.snapshot(0)['reasoning'], '')
        self.assertEqual([(event['action'], event['target']) for event in events[2:5]], [('read', 'src/app.js'), ('edit', 'src/app.js'), ('shell', 'npm test')])
        result = events[5]
        self.assertEqual((result['id'], result['action'], result['diff']), ('b', 'edit', 'diff --git a/src/app.js\n-a\n+b'))
        self.assertEqual(result['edits'], [{'kind': 'edit', 'path': 'src/app.js'}])
        self.assertEqual(job.edited, ['src/app.js'])
        self.assertEqual(job.messages, ['Erledigt.\nZUSAMMENFASSUNG: ok'])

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


class SpecialisedAgentsTest(unittest.TestCase):
    def test_shipped_agents_lead_each_phase_and_respect_browser_and_read_only_sessions(self):
        agents = dev_copilot.load_agents()
        definitions, leads = dev_copilot.agent_setup(agents, 'implement', 'implement', browser=False)
        self.assertEqual(leads, {'implement': 'dashboard-implementer', 'fix': 'dashboard-debugger'})
        by_name = {item['name']: item for item in definitions}
        self.assertNotIn('dashboard-browser-tester', by_name, 'needs browser_check')
        self.assertNotIn('browser_check', by_name['dashboard-reviewer']['tools'])
        self.assertEqual(by_name['dashboard-security-reviewer']['tools'], ['view', 'glob', 'grep'])
        self.assertEqual({name for name, item in by_name.items() if item['infer']},
                         {'dashboard-debugger', 'dashboard-reviewer', 'dashboard-security-reviewer'})

        definitions, leads = dev_copilot.agent_setup(agents, 'verify', 'verify', browser=True)
        self.assertEqual(leads, {'verify': 'dashboard-reviewer'})
        self.assertEqual({item['name'] for item in definitions},
                         {'dashboard-reviewer', 'dashboard-browser-tester', 'dashboard-security-reviewer'})

    def test_invalid_and_duplicate_agent_files_are_skipped(self):
        with tempfile.TemporaryDirectory() as directory:
            files = {'a.agent.md': '---\nname: dup-agent\nprimary: implement, bogus\n---\nPrompt A',
                     'b.agent.md': '---\nname: dup-agent\n---\nPrompt B',
                     'c.agent.md': '---\nname: Bad Name\n---\nPrompt',
                     'd.agent.md': '---\nname: empty-agent\n---\n',
                     'notes.md': '---\nname: not-an-agent\n---\nx'}
            for name, text in files.items():
                with open(os.path.join(directory, name), 'w', encoding='utf-8') as handle:
                    handle.write(text)
            agents = dev_copilot.load_agents(directory)
        self.assertEqual([(agent['name'], agent['primary'], agent['prompt']) for agent in agents], [('dup-agent', ['implement'], 'Prompt A')])

    def test_subagent_lifecycle_is_shown_while_their_inner_steps_stay_hidden(self):
        from copilot.session_events import SessionEventType as T
        job = dev_copilot.Job('s1', '/tmp/ws', '', False)
        handle = dev_copilot._event_handler(job)

        def emit(kind, agent_id=None, **data):
            handle(types.SimpleNamespace(type=kind, data=types.SimpleNamespace(**data), agent_id=agent_id))

        emit(T.SUBAGENT_STARTED, agent_id='sub', agent_name='dashboard-reviewer', agent_display_name='Reviewer',
             agent_description='Prüft', tool_call_id='t1')
        emit(T.TOOL_EXECUTION_START, agent_id='sub', tool_call_id='x', tool_name='view', arguments={'path': 'a.py'})
        emit(T.SUBAGENT_COMPLETED, agent_id='sub', agent_name='dashboard-reviewer', agent_display_name='Reviewer',
             tool_call_id='t1', total_tool_calls=4, total_tokens=900, model='m')
        emit(T.SUBAGENT_FAILED, agent_name='dashboard-debugger', agent_display_name='Debugger', tool_call_id='t2', error='Zeitlimit')
        events = job.snapshot(0)['events']
        self.assertEqual([(event['kind'], event['title'], event.get('ok')) for event in events],
                         [('agent', 'Subagent Reviewer übernimmt', None), ('agent', 'Subagent Reviewer fertig', True),
                          ('agent', 'Subagent Debugger fehlgeschlagen', False)])
        self.assertEqual(events[1]['detail'], '4 Werkzeugaufrufe · 900 Tokens · m')

    def test_follow_up_with_another_role_switches_the_leading_agent(self):
        import asyncio
        selected = []

        class Agent:
            async def select(self, params):
                selected.append(params.name)

        job = dev_copilot.Job('s1', '/tmp/ws', '', False, agents=dev_copilot.load_agents())
        job.session = types.SimpleNamespace(rpc=types.SimpleNamespace(agent=Agent()))
        job.agent = 'dashboard-implementer'
        asyncio.run(dev_copilot._select_agent(job))
        self.assertEqual(selected, [])
        job.role = 'fix'
        asyncio.run(dev_copilot._select_agent(job))
        self.assertEqual((selected, job.agent, job.snapshot(0)['agent']), (['dashboard-debugger'], 'dashboard-debugger', 'Debugger'))

    def test_session_falls_back_to_the_default_agent_when_the_runtime_rejects_agents(self):
        import asyncio
        attempts = []

        class Client:
            async def create_session(self, **options):
                attempts.append(sorted(options))
                if 'agents' in options:
                    raise ValueError('agents unsupported')
                return 'session'

        job = dev_copilot.Job('s1', '/tmp/ws', '', False, agents=dev_copilot.load_agents())
        session = asyncio.run(dev_copilot._create_session(Client(), job, {'working_directory': '/tmp/ws', 'agents': {'definitions': []}}))
        self.assertEqual(session, 'session')
        self.assertEqual(attempts, [['agents', 'inference', 'working_directory'], ['agents', 'working_directory'], ['working_directory']])
        self.assertEqual((job.agent_definitions, job.agent_leads), ([], {}))
        self.assertIn('Standard-Agent', job.snapshot(0)['events'][-1]['title'])


if __name__ == '__main__':
    unittest.main()
