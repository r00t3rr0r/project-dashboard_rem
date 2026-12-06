import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))

import dev_live  # noqa: E402


class RequestGuardTest(unittest.TestCase):
    def test_only_the_isolated_app_and_public_hosts_are_reachable(self):
        self.assertTrue(dev_live.request_allowed('http://127.0.0.1:4321/api/items', 4321))
        self.assertTrue(dev_live.request_allowed('http://localhost:4321/', 4321))
        self.assertFalse(dev_live.request_allowed('http://127.0.0.1:8767/api/kv', 4321))
        self.assertFalse(dev_live.request_allowed('http://169.254.169.254/latest/meta-data', 4321))
        self.assertFalse(dev_live.request_allowed('http://10.0.0.5/', 4321))
        self.assertFalse(dev_live.request_allowed('file:///etc/passwd', 4321))
        self.assertTrue(dev_live.request_allowed('data:image/png;base64,AAAA', 4321))
        with mock.patch.object(dev_live.socket, 'getaddrinfo', return_value=[(2, 1, 6, '', ('93.184.216.34', 0))]):
            self.assertTrue(dev_live.request_allowed('https://cdn.example.org/lib.js', 4321))
        with mock.patch.object(dev_live.socket, 'getaddrinfo', return_value=[(2, 1, 6, '', ('192.168.1.10', 0))]):
            self.assertFalse(dev_live.request_allowed('https://intranet.example.net/', 4321))

    def test_navigation_targets_must_belong_to_the_app(self):
        base = 'http://127.0.0.1:4321'
        self.assertEqual(dev_live.resolve_url(base, '/login?x=1'), base + '/login?x=1')
        self.assertEqual(dev_live.resolve_url(base, 'http://localhost:4321/a#b'), base + '/a#b')
        for target in ('//evil.example/', 'http://127.0.0.1:8767/', 'https://example.com/', 'javascript:alert(1)'):
            with self.assertRaises(dev_live.LiveError):
                dev_live.resolve_url(base, target)


class InputTest(unittest.TestCase):
    def test_input_events_are_validated_and_clamped(self):
        viewport = (1280, 800)
        down = dev_live.normalize_input({'type': 'down', 'x': 5000, 'y': -3, 'button': 'evil', 'clickCount': 9,
                                         'modifiers': ['Shift', 'Hyper']}, viewport)
        self.assertEqual(down, {'type': 'down', 'x': 1279, 'y': 0, 'button': 'left', 'clickCount': 3, 'modifiers': ['Shift']})
        self.assertEqual(dev_live.normalize_input({'type': 'key', 'key': 'Enter'}, viewport)['key'], 'Enter')
        self.assertIsNone(dev_live.normalize_input({'type': 'key', 'key': 'x' * 41}, viewport))
        self.assertIsNone(dev_live.normalize_input({'type': 'text', 'text': ''}, viewport))
        self.assertIsNone(dev_live.normalize_input({'type': 'eval', 'code': '1'}, viewport))
        self.assertEqual(len(dev_live.normalize_input({'type': 'text', 'text': 'a' * 5000}, viewport)['text']), 2000)

    def test_commands_require_a_running_session(self):
        with self.assertRaises(dev_live.LiveError) as caught:
            dev_live.command('missing-session', 'reload')
        self.assertEqual(caught.exception.status, 409)
        with self.assertRaises(dev_live.LiveError):
            dev_live.command('missing-session', 'shell')


class FormatTest(unittest.TestCase):
    def test_console_results_read_like_devtools(self):
        self.assertEqual(dev_live._format_remote({'type': 'string', 'value': 'hi'}), '"hi"')
        self.assertEqual(dev_live._format_remote({'type': 'undefined'}), 'undefined')
        self.assertEqual(dev_live._format_remote({'type': 'object', 'className': 'Object', 'preview': {
            'properties': [{'name': 'a', 'type': 'number', 'value': '1'}, {'name': 'b', 'type': 'string', 'value': 'x'}]}}), '{a: 1, b: "x"}')
        self.assertEqual(dev_live._format_remote({'type': 'object', 'subtype': 'array', 'description': 'Array(2)', 'preview': {
            'subtype': 'array', 'properties': [{'name': '0', 'type': 'number', 'value': '1'}, {'name': '1', 'type': 'number', 'value': '2'}]}}), 'Array(2) [1, 2]')


if __name__ == '__main__':
    unittest.main()
