import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import repo_search  # noqa: E402


def git(cwd, *args):
    subprocess.run(['git', '-c', 'user.email=t@example.com', '-c', 'user.name=Test', *args], cwd=cwd, check=True,
                   capture_output=True)


class RepoSearchTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = self.tmp.name
        self.remote_base = 'file://' + os.path.join(base, 'remote')
        self.bare = os.path.join(base, 'remote', 'acme', 'app.git')
        self.work = os.path.join(base, 'work')
        self.cache = os.path.join(base, 'cache')
        os.makedirs(self.bare)
        git(self.bare, 'init', '--bare', '-q', '-b', 'main')
        git(base, 'clone', '-q', self.bare, self.work)
        self.write('src/db/connection.js', 'const pool = createPool({\n  host: "db",\n  password: "hunter2-secret",\n'
                   '  database: "events"\n});\nmodule.exports = pool;\n')
        self.write('src/app.js', 'const pool = require("./db/connection");\n' + '\n'.join('// filler %d' % i for i in range(30))
                   + '\napp.listen(3000);\n')
        self.write('.env', 'DATABASE_PASSWORD=real-secret\n')
        self.write('.env.example', 'API_TOKEN=abcd1234\nPORT=3000\n')
        self.write('node_modules/x/database.js', 'database')
        self.write('README.md', 'Deployment per Docker.\n')
        self.commit('init')

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, rel, text):
        path = os.path.join(self.work, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w', encoding='utf-8') as handle:
            handle.write(text)

    def commit(self, message):
        git(self.work, 'add', '-A', '-f')
        git(self.work, 'commit', '-q', '-m', message)
        git(self.work, 'push', '-q', 'origin', 'HEAD:main')

    def copy(self):
        return repo_search.ensure_repo_copy(self.cache, 'acme', 'app', '', '', remote_base=self.remote_base)

    def test_clones_once_and_updates_only_when_the_remote_head_moves(self):
        first = self.copy()
        self.assertEqual(first['action'], 'cloned')
        self.assertEqual(first['branch'], 'main')
        self.assertEqual(self.copy()['action'], 'unchanged')
        self.write('src/new.js', 'const migration = 1;\n')
        self.commit('second')
        updated = self.copy()
        self.assertEqual(updated['action'], 'updated')
        self.assertNotEqual(updated['commit'], first['commit'])
        self.assertTrue(os.path.exists(os.path.join(updated['path'], 'src', 'new.js')))
        with open(os.path.join(updated['path'], '.git', 'config'), encoding='utf-8') as handle:
            self.assertNotIn('Authorization', handle.read())

    def test_ranks_by_distinct_terms_masks_secrets_and_skips_secret_and_vendor_files(self):
        path = self.copy()['path']
        result = repo_search.search_repo(path, ['database', 'createPool', 'connection', 'password', 'x'])
        paths = [snippet['path'] for snippet in result['snippets']]
        self.assertEqual(paths[0], 'src/db/connection.js')
        self.assertNotIn('.env', paths)
        self.assertFalse(any(item.startswith('node_modules/') for item in paths))
        self.assertEqual(result['terms'], ['database', 'createPool', 'connection', 'password'])
        text = result['snippets'][0]['text']
        self.assertIn('    2|   host: "db",', text)
        self.assertIn('password: "***"', text)
        self.assertNotIn('hunter2', '\n'.join(snippet['text'] for snippet in result['snippets']))

    def test_respects_byte_budget_and_rejects_unsafe_targets(self):
        path = self.copy()['path']
        result = repo_search.search_repo(path, ['pool', 'filler', 'port'], max_bytes=1000)
        self.assertLessEqual(sum(len(item['text'].encode('utf-8')) + len(item['path']) + 40 for item in result['snippets']), 1000)
        self.assertIn('API_TOKEN=***', repo_search.mask_secrets('API_TOKEN=abcd1234'))
        self.assertEqual(repo_search.mask_secrets('token ghp_' + 'a' * 30), 'token ***')
        for owner, repo, branch in (('..', 'app', ''), ('acme', 'a/b', ''), ('acme', 'app', '--upload-pack=x'), ('acme', 'app', 'a..b')):
            with self.assertRaises(repo_search.RepoSearchError):
                repo_search.validate_target(owner, repo, branch)
        with self.assertRaises(repo_search.RepoSearchError) as missing:
            repo_search.ensure_repo_copy(self.cache, 'acme', 'missing', '', '', remote_base=self.remote_base)
        self.assertEqual(missing.exception.status, 403)


if __name__ == '__main__':
    unittest.main()
