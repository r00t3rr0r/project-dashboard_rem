const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

function makeHarness(options) {
  const config = options || {};
  const stored = new Map();
  const sessionStore = new Map();
  const projects = config.projects || [];
  const toasts = [];
  const requests = [];
  const deletedKeys = [];

  const window = {
    location: {origin: 'http://localhost:8766', hostname: 'localhost'},
    sessionStorage: {
      getItem: key => sessionStore.get(key) ?? null,
      setItem: (key, value) => sessionStore.set(key, String(value)),
      removeItem: key => sessionStore.delete(key)
    },
    DataLayer: {
      getProjects: () => projects,
      getProjectById: id => projects.find(project => project.id === id) || null,
      updateProject: () => {},
      createNotification: () => {},
      generateId: () => 'gen-id',
      getStoredValue: (key, fallback) => stored.has(key) ? stored.get(key) : fallback,
      setStoredValue: (key, value) => stored.set(key, String(value)),
      deleteStoredValue: key => { stored.delete(key); deletedKeys.push(key); }
    },
    AuthManager: {
      getCurrentUser: () => config.currentUser || null
    },
    QuickTaskModule: {showToast: (message, isError) => toasts.push({message, isError})}
  };

  const sandbox = {
    window,
    console,
    alert: () => {},
    document: {readyState: 'loading', addEventListener() {}, getElementById: () => null},
    fetch: async (url, fetchOptions) => {
      requests.push({url, options: fetchOptions || {}});
      if (config.fetch) return config.fetch(url, fetchOptions || {});
      return {ok: false, status: 404, json: async () => ({message: 'Not Found'})};
    }
  };

  let source = fs.readFileSync(path.join(__dirname, '../modules/projects.js'), 'utf8');
  source = source.replace(
    'getGitHubApiToken:getGitHubApiToken,',
    'getGitHubApiToken:getGitHubApiToken,\n  fetchRepoCodeSearch:fetchRepoCodeSearch,\n  fetchRepoMeta:fetchRepoMeta,\n  fetchGitHubJson:fetchGitHubJson,\n  fetchCommits:fetchCommits,'
  );
  vm.runInNewContext(source, sandbox);

  return {api: window.ProjectsModule, stored, sessionStore, projects, toasts, requests, deletedKeys};
}

const CENTRAL_KEY = 'pd_github_central_token_v1';

test('code search tries the current employee token after a stale session token', async () => {
  const harness = makeHarness({
    currentUser: {github: {privateAccessToken: 'employee-token'}},
    fetch: async (_url, options) => options.headers['X-GitHub-Token'] === 'employee-token'
      ? {ok: true, json: async () => ({snippets: []})}
      : {ok: false, status: 403, json: async () => ({error: 'Kein Zugriff'})}
  });
  harness.sessionStore.set('projektDashboard.githubApiToken', 'old-session-token');
  harness.stored.set(CENTRAL_KEY, 'central-token');

  await harness.api.fetchRepoCodeSearch('{}');
  assert.deepEqual(harness.requests.map(request => request.options.headers['X-GitHub-Token']),
    ['old-session-token', 'employee-token']);
});

test('code search deduplicates tokens, falls back to anonymous and stops on other errors', async () => {
  let status = 403;
  const harness = makeHarness({
    currentUser: {github: {privateAccessToken: 'same-token'}},
    fetch: async (_url, options) => !options.headers['X-GitHub-Token'] && status === 403
      ? {ok: true, json: async () => ({snippets: []})}
      : {ok: false, status, json: async () => ({error: 'Fehler'})}
  });
  harness.stored.set(CENTRAL_KEY, 'same-token');

  await harness.api.fetchRepoCodeSearch('{}');
  assert.deepEqual(harness.requests.map(request => request.options.headers['X-GitHub-Token']),
    ['same-token', undefined]);

  status = 401;
  harness.requests.length = 0;
  await assert.rejects(harness.api.fetchRepoCodeSearch('{}'), /Fehler/);
  assert.equal(harness.requests.length, 1);
});

test('code search reaches the central token and does not retry an expired dashboard session', async () => {
  let sessionExpired = false;
  const harness = makeHarness({
    currentUser: {github: {privateAccessToken: 'employee-token'}},
    fetch: async (_url, options) => {
      if (sessionExpired) return {ok: false, status: 403, json: async () =>
        ({error: 'Anmeldung erforderlich', authRequired: true})};
      return options.headers['X-GitHub-Token'] === 'central-token'
        ? {ok: true, json: async () => ({snippets: []})}
        : {ok: false, status: 403, json: async () => ({error: 'Kein Zugriff'})};
    }
  });
  harness.sessionStore.set('projektDashboard.githubApiToken', 'old-session-token');
  harness.stored.set(CENTRAL_KEY, 'central-token');

  await harness.api.fetchRepoCodeSearch('{}');
  assert.deepEqual(harness.requests.map(request => request.options.headers['X-GitHub-Token']),
    ['old-session-token', 'employee-token', 'central-token']);
  sessionExpired = true;
  harness.requests.length = 0;
  await assert.rejects(harness.api.fetchRepoCodeSearch('{}'), /Anmeldung erforderlich/);
  assert.equal(harness.requests.length, 1);
});

test('central token is used as fallback when no other token source exists', () => {
  const harness = makeHarness();
  harness.stored.set(CENTRAL_KEY, 'central-token');
  assert.equal(harness.api.getGitHubApiToken(), 'central-token');
});

test('token of the logged-in employee wins over the central token', () => {
  const harness = makeHarness({currentUser: {github: {privateAccessToken: 'user-token'}}});
  harness.stored.set(CENTRAL_KEY, 'central-token');
  assert.equal(harness.api.getGitHubApiToken(), 'user-token');
});

test('setCentralGitHubToken stores trimmed token and clears it on empty value', () => {
  const harness = makeHarness();
  harness.api.setCentralGitHubToken('  ghp_abc  ');
  assert.equal(harness.stored.get(CENTRAL_KEY), 'ghp_abc');
  assert.equal(harness.api.getCentralGitHubToken(), 'ghp_abc');

  harness.api.setCentralGitHubToken('');
  assert.equal(harness.stored.has(CENTRAL_KEY), false);
  assert.deepEqual(harness.deletedKeys, [CENTRAL_KEY]);
  assert.equal(harness.api.getCentralGitHubToken(), '');
});

test('repository metadata retries rejected session and employee tokens with the central token', async () => {
  const harness = makeHarness({
    currentUser: {github: {privateAccessToken: 'employee-token'}},
    fetch: async (_url, options) => options.headers['X-GitHub-Token'] === 'central-token'
      ? {ok: true, json: async () => ({default_branch: 'main'})}
      : {ok: false, status: 401, json: async () => ({error: 'Bad credentials'})}
  });
  harness.sessionStore.set('projektDashboard.githubApiToken', 'old-session-token');
  harness.stored.set(CENTRAL_KEY, 'central-token');

  const repo = await harness.api.fetchRepoMeta('acme', 'app');

  assert.equal(repo.default_branch, 'main');
  assert.deepEqual(harness.requests.map(request => request.options.headers['X-GitHub-Token']),
    ['old-session-token', 'employee-token', 'central-token']);
  assert.ok(harness.requests.every(request => request.url.includes('/api/github/repo?')));
});

test('rejected duplicate tokens are tried once before anonymous public repository access', async () => {
  const harness = makeHarness({
    currentUser: {github: {privateAccessToken: 'expired-token'}},
    fetch: async (_url, options) => options.headers['X-GitHub-Token']
      ? {ok: false, status: 401, json: async () => ({error: 'Bad credentials'})}
      : {ok: true, json: async () => ({default_branch: 'main'})}
  });
  harness.stored.set(CENTRAL_KEY, 'expired-token');

  assert.equal((await harness.api.fetchRepoMeta('acme', 'app')).default_branch, 'main');
  assert.deepEqual(harness.requests.map(request => request.options.headers['X-GitHub-Token']),
    ['expired-token', undefined]);
});

test('dashboard session expiry never falls back to another token or the direct GitHub API', async () => {
  const harness = makeHarness({
    currentUser: {github: {privateAccessToken: 'employee-token'}},
    fetch: async () => ({ok: false, status: 401, json: async () =>
      ({error: 'Anmeldung erforderlich.', authRequired: true})})
  });
  harness.stored.set(CENTRAL_KEY, 'central-token');

  await assert.rejects(harness.api.fetchRepoMeta('acme', 'private'),
    error => error.authRequired === true && /Anmeldung erforderlich/.test(error.message));
  assert.equal(harness.requests.length, 1);
});

test('exhausted GitHub authentication returns an actionable error without direct API retries', async () => {
  const harness = makeHarness({
    currentUser: {github: {privateAccessToken: 'expired-token'}},
    fetch: async () => ({ok: false, status: 401, json: async () => ({error: 'Bad credentials'})})
  });

  await assert.rejects(harness.api.fetchRepoMeta('acme', 'private'), /Token.*erneuern/);
  assert.equal(harness.requests.length, 2);
  assert.ok(harness.requests.every(request => request.url.includes('/api/github/repo?')));
});

test('direct API reads also fall back from an expired employee token to the central token', async () => {
  const harness = makeHarness({
    currentUser: {github: {privateAccessToken: 'expired-token'}},
    fetch: async (_url, options) => options.headers.Authorization === 'token central-token'
      ? {ok: true, json: async () => ({sha: 'abc'})}
      : {ok: false, status: 401, json: async () => ({message: 'Bad credentials'})}
  });
  harness.stored.set(CENTRAL_KEY, 'central-token');

  assert.equal((await harness.api.fetchGitHubJson('https://api.github.com/repos/acme/app/commits/main')).sha, 'abc');
  assert.deepEqual(harness.requests.map(request => request.options.headers.Authorization),
    ['token expired-token', 'token central-token']);
});

test('repository reads retry a token without repository access but preserve rate limit errors', async () => {
  let limited = false;
  const harness = makeHarness({
    currentUser: {github: {privateAccessToken: 'employee-token'}},
    fetch: async (_url, options) => {
      if (limited) return {ok:false,status:403,json:async()=>({message:'API rate limit exceeded'})};
      return options.headers.Authorization === 'token central-token'
        ? {ok:true,json:async()=>({sha:'abc'})}
        : {ok:false,status:404,json:async()=>({message:'Not Found'})};
    }
  });
  harness.stored.set(CENTRAL_KEY, 'central-token');
  assert.equal((await harness.api.fetchGitHubJson('https://api.github.com/repos/acme/app/git/trees/main')).sha, 'abc');
  assert.deepEqual(harness.requests.map(request => request.options.headers.Authorization),
    ['token employee-token', 'token central-token']);
  limited = true;
  harness.requests.length = 0;
  await assert.rejects(harness.api.fetchGitHubJson('https://api.github.com/repos/acme/app/git/trees/main'), /Rate Limit/);
  assert.equal(harness.requests.length, 1);
});

test('backend repository 404 retries credentials instead of changing backend or going directly to GitHub', async () => {
  const harness = makeHarness({
    currentUser: {github: {privateAccessToken: 'employee-token'}},
    fetch: async (_url, options) => options.headers['X-GitHub-Token'] === 'employee-token'
      ? {ok:true,json:async()=>({default_branch:'main'})}
      : {ok:false,status:404,json:async()=>({status:404,error:'Repository nicht gefunden oder kein Zugriff'})}
  });
  harness.sessionStore.set('projektDashboard.githubApiToken','old-token');
  assert.equal((await harness.api.fetchRepoMeta('acme','private')).default_branch,'main');
  assert.deepEqual(harness.requests.map(request=>request.options.headers['X-GitHub-Token']),['old-token','employee-token']);
  assert.ok(harness.requests.every(request=>request.url.includes('/api/github/repo?')));
});

test('commit reads fall back to the central token but never bypass dashboard session expiry', async () => {
  let sessionExpired = false;
  const harness = makeHarness({
    currentUser: {github: {privateAccessToken: 'expired-token'}},
    fetch: async (_url, options) => {
      if (sessionExpired) return {ok: false, status: 401, json: async () =>
        ({error: 'Anmeldung erforderlich.', authRequired: true})};
      return options.headers['X-GitHub-Token'] === 'central-token'
        ? {ok: true, json: async () => [commitItem('a1', '2026-11-24T10:00:00Z')]}
        : {ok: false, status: 401, json: async () => ({error: 'Bad credentials'})};
    }
  });
  harness.stored.set(CENTRAL_KEY, 'central-token');

  assert.equal((await harness.api.fetchCommits('acme', 'app', 1))[0].sha, 'a1');
  assert.deepEqual(harness.requests.map(request => request.options.headers['X-GitHub-Token']),
    ['expired-token', 'central-token']);

  sessionExpired = true;
  harness.requests.length = 0;
  await assert.rejects(harness.api.fetchCommits('acme', 'app', 1), /Anmeldung erforderlich/);
  assert.equal(harness.requests.length, 1);
});

function commitItem(sha, date) {
  return {
    sha,
    html_url: 'https://github.com/x/y/commit/' + sha,
    commit: {message: 'Change ' + sha, author: {name: 'Dev', date}},
    author: {login: 'r3vm4y'}
  };
}

test('syncAllRepositories fetches commits for every linked repo with the central token and tolerates failures', async () => {
  const projects = [
    {id: 'p1', title: 'Alpha', github: {owner: 'acme', repo: 'app', url: 'https://github.com/acme/app'}},
    {id: 'p2', title: 'Beta', github: {owner: 'broken', repo: 'lib', url: 'https://github.com/broken/lib'}},
    {id: 'p3', title: 'Ohne Repo', github: null}
  ];
  const harness = makeHarness({
    projects,
    fetch: async url => {
      if (url.includes('owner=acme') && url.includes('/api/github/commits')) {
        return {ok: true, json: async () => [commitItem('a1', '2026-11-24T10:00:00Z'), commitItem('a2', '2026-11-23T10:00:00Z')]};
      }
      // "broken" repo fails via backend proxy and direct GitHub API alike
      return {ok: false, status: 404, json: async () => ({message: 'Not Found'})};
    }
  });
  harness.stored.set(CENTRAL_KEY, 'central-token');

  const result = await harness.api.syncAllRepositories();

  assert.equal(result.synced, 1);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /Beta/);

  assert.equal(projects[0].githubCommits.length, 2);
  assert.equal(projects[0].githubMetrics.totalCommits, 2);
  assert.ok(projects[0].github.lastSyncAt);
  assert.equal(projects[1].githubCommits, undefined);

  const commitRequest = harness.requests.find(request => request.url.includes('owner=acme') && request.url.includes('/api/github/commits'));
  assert.ok(commitRequest, 'backend commits endpoint was called');
  assert.equal(commitRequest.options.headers['X-GitHub-Token'], 'central-token');
});
