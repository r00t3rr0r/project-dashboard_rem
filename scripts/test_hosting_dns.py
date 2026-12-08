import json
import os
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import hosting_dns as dns
import hosting_monitor


class HostingDnsTest(unittest.TestCase):
    def test_registration_walks_to_registered_domain_without_guessing_suffix(self):
        bootstrap = {'services': [[['uk'], ['https://rdap.example/']]]}
        response = {'ldhName': 'example.co.uk', 'entities': [
            {'roles': ['registrar'], 'vcardArray': ['vcard', [['fn', {}, 'text', 'Example Registrar']]]}
        ], 'events': [{'eventAction': 'expiration', 'eventDate': '2030-01-01T00:00:00Z'}]}
        with mock.patch.object(dns, 'fetch_json', side_effect=[bootstrap, ValueError('HTTP 404'), response]) as fetch:
            result = dns.registration('www.example.co.uk')
        self.assertEqual(result['domain'], 'example.co.uk')
        self.assertEqual(result['registrar'], 'Example Registrar')
        self.assertEqual(result['events']['expiration'], '2030-01-01T00:00:00Z')
        self.assertTrue(fetch.call_args_list[1].args[0].endswith('/domain/www.example.co.uk'))
        self.assertTrue(fetch.call_args_list[2].args[0].endswith('/domain/example.co.uk'))

    def test_certificate_names_are_bounded_and_within_domain(self):
        data = [{'name_value': '*.example.com\n*.api.example.com\nwww.example.com\noutside-example.com\nfoo.example.com.evil'}]
        with mock.patch.object(dns, 'fetch_json', return_value=data):
            self.assertEqual(dns.certificate_names('example.com'), ['*.api.example.com', '*.example.com', 'www.example.com'])

    def test_collect_preserves_partial_results_and_reports_errors(self):
        def query(name, kind):
            if kind == 'TXT':
                raise ValueError('Timeout')
            if kind == 'SOA' and name == 'example.com':
                return ['soa']
            if kind == 'NS':
                return ['ada.ns.cloudflare.com.']
            if kind == 'PTR':
                return ['dns.google.']
            if kind == 'A':
                return ['8.8.8.8']
            return []
        with mock.patch.object(dns, 'dns_query', side_effect=query), \
                mock.patch.object(dns, 'registration', side_effect=ValueError('RDAP offline')):
            result = dns.collect('www.example.com', ['8.8.8.8', '127.0.0.1'])
        self.assertEqual(result['zone'], 'example.com')
        self.assertEqual(result['dnsProvider'], 'Cloudflare')
        self.assertEqual(result['reverse'], {'8.8.8.8': ['dns.google.']})
        self.assertEqual(result['records']['A'], ['8.8.8.8'])
        self.assertTrue(any('TXT: Timeout' in error for error in result['errors']))
        self.assertTrue(any('RDAP offline' in error for error in result['errors']))

    def test_private_service_address_is_rejected_before_connection(self):
        with mock.patch.object(dns.socket, 'getaddrinfo', return_value=[
            (dns.socket.AF_INET, dns.socket.SOCK_STREAM, 6, '', ('127.0.0.1', 443))
        ]), mock.patch.object(dns.socket, 'socket') as create_socket:
            with self.assertRaisesRegex(ValueError, 'öffentlichen'):
                dns.fetch_json('https://rdap.example/domain/example.com')
            create_socket.assert_not_called()

    def test_discovery_persists_per_url_and_does_not_replace_manual_values(self):
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, 'db.sqlite')
            def connect():
                return sqlite3.connect(path)
            connection = connect()
            connection.execute('CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
            projects = [{'id': 'p1', 'hosting': {'url': 'https://www.example.com/', 'registrar': 'Manuell'}}]
            connection.execute('INSERT INTO kv_store VALUES (?, ?)', ('pd_projects', json.dumps(projects)))
            hosting_monitor.init_table(connection)
            connection.execute('INSERT INTO hosting_checks(project_id, url, checked_at, result) VALUES (?, ?, ?, ?)',
                               ('p1', projects[0]['hosting']['url'], 'now',
                                json.dumps({'dns': {'host': 'www.example.com', 'addresses': ['8.8.8.8']}})))
            connection.commit()
            connection.close()
            stamp = datetime.now(timezone.utc).isoformat()
            result = {'host': 'www.example.com', 'registration': {'registrar': 'Automatisch'}, 'errors': []}
            with mock.patch.object(dns, 'collect', return_value=result) as collect:
                dns.run_discovery(connect, lambda: stamp)
                dns.run_discovery(connect, lambda: stamp)
                self.assertEqual(collect.call_count, 1)
            connection = connect()
            stored = dns.read_info(connection)['p1']
            self.assertEqual(stored['registration']['registrar'], 'Automatisch')
            self.assertEqual(stored['url'], projects[0]['hosting']['url'])
            self.assertEqual(hosting_monitor.get_projects(connection)[0]['hosting']['registrar'], 'Manuell')
            connection.close()

    def test_changed_url_during_lookup_does_not_save_outdated_result(self):
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, 'db.sqlite')
            def connect():
                return sqlite3.connect(path)
            connection = connect()
            connection.execute('CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
            connection.execute('INSERT INTO kv_store VALUES (?, ?)', ('pd_projects', json.dumps([
                {'id': 'p1', 'hosting': {'url': 'https://example.com/'}}
            ])))
            hosting_monitor.init_table(connection)
            connection.execute('INSERT INTO hosting_checks(project_id, url, checked_at, result) VALUES (?, ?, ?, ?)',
                               ('p1', 'https://example.com/', 'now',
                                json.dumps({'dns': {'host': 'example.com', 'addresses': ['8.8.8.8']}})))
            connection.commit()
            connection.close()
            def change_url(*_args):
                conn = connect()
                conn.execute('UPDATE kv_store SET value = ? WHERE key = ?', (json.dumps([
                    {'id': 'p1', 'hosting': {'url': 'https://other.example/'}}
                ]), 'pd_projects'))
                conn.commit()
                conn.close()
                return {'host': 'example.com', 'errors': []}
            with mock.patch.object(dns, 'collect', side_effect=change_url):
                dns.run_discovery(connect, lambda: '2030-01-01T00:00:00Z')
            connection = connect()
            self.assertEqual(dns.read_info(connection), {})
            connection.close()

    def test_failed_refresh_retains_original_source_timestamp(self):
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, 'db.sqlite')
            def connect():
                return sqlite3.connect(path)
            connection = connect()
            connection.execute('CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
            url = 'https://example.com/'
            connection.execute('INSERT INTO kv_store VALUES (?, ?)', ('pd_projects', json.dumps([
                {'id': 'p1', 'hosting': {'url': url}}
            ])))
            hosting_monitor.init_table(connection)
            connection.execute('INSERT INTO hosting_checks(project_id, url, checked_at, result) VALUES (?, ?, ?, ?)',
                               ('p1', url, 'now', json.dumps({'dns': {'host': 'example.com', 'addresses': []}})))
            dns.init_table(connection)
            old_time = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
            old = {'host': 'example.com', 'registration': {'domain': 'example.com'},
                   'subdomains': ['www.example.com'], 'errors': []}
            connection.execute('INSERT INTO hosting_dns_info VALUES (?, ?, ?, ?, ?)',
                               ('p1', url, 'example.com', old_time, json.dumps(old)))
            connection.commit()
            connection.close()
            failed = {'host': 'example.com', 'registration': {}, 'subdomains': [],
                      'errors': ['RDAP: offline', 'Subdomains: Registrierungsdomain nicht verfügbar.']}
            with mock.patch.object(dns, 'collect', return_value=failed):
                dns.run_discovery(connect, lambda: datetime.now(timezone.utc).isoformat())
            connection = connect()
            stored = dns.read_info(connection)['p1']
            connection.close()
            self.assertEqual(stored['registration']['domain'], 'example.com')
            self.assertEqual(stored['subdomains'], ['www.example.com'])
            self.assertEqual(stored['sourceCheckedAt']['subdomains'], old_time)
            self.assertTrue(any(old_time in error for error in stored['errors']))


if __name__ == '__main__':
    unittest.main()
