const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

class Element {
  constructor() {
    this.children = [];
    this.textContent = '';
    this.classList = {toggle() {}};
    this.handlers = {};
  }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren() { this.children = []; }
  addEventListener(name, callback) { this.handlers[name] = callback; }
}

function load(fetch, synchronizeStorage = async () => ({ok: true})) {
  const elements = Object.fromEntries(['summary', '.session-list', '.session-error', '.session-sync', '.session-sync-button', '.session-sync-result'].map(key => [key, new Element()]));
  const root = {querySelector: selector => elements[selector]};
  const events = {};
  const timers = [];
  let user = {id: 'one'};
  let storageListener;
  const window = {
    AuthManager: {getCurrentUser: () => user},
    DataLayer: {
      getStorageStatus: () => ({remoteReachable: true}),
      synchronizeStorage,
      on: (name, callback) => { storageListener = callback; }
    },
    addEventListener: (name, callback) => { events[name] = callback; },
    setInterval: callback => timers.push(callback)
  };
  const document = {
    createElement: () => new Element(),
    getElementById: () => root,
    addEventListener: (name, callback) => { events[name] = callback; }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../modules/sessions.js'), 'utf8'), {
    window, document, fetch, AbortController, setTimeout, clearTimeout, console: {warn() {}}
  });
  return {
    elements, events, timers,
    init: () => events.DOMContentLoaded(),
    storage: value => storageListener(value),
    logout: () => { user = null; events.authChanged(); }
  };
}

const response = sessions => ({ok: true, json: async () => ({sessions})});
const flush = () => new Promise(resolve => setImmediate(resolve));
const session = {
  id: 'public-id', current: true, ip: '203.0.113.7', online: true, aiActive: true,
  userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/143.0 Safari/537.36 Edg/143.0',
  lastSeenAt: '2026-12-09T15:00:00Z'
};

test('nur Online-Sitzungen erscheinen, die aktuelle Sitzung zuerst und KI zusätzlich zum Online-Status', async () => {
  const other = {...session, id: 'other', current: false, aiActive: false,
    userAgent: 'Mozilla/5.0 (iPhone) Version/19.0 Mobile Safari/605.1', lastSeenAt: null};
  const ui = load(async () => response([other, {...other, id: 'inactive', online: false}, session]));
  ui.init();
  await flush();
  assert.match(ui.elements.summary.textContent, /2 online.*1 KI aktiv/);
  assert.equal(ui.elements['.session-list'].children.length, 2);
  const [current, otherItem] = ui.elements['.session-list'].children;
  assert.equal(current.className, 'session-item is-current');
  assert.equal(current.children[0].textContent, 'Edge / Windows');
  assert.equal(current.children[1].textContent, 'Aktuelle Sitzung');
  assert.equal(current.children[2].textContent, session.ip);
  assert.equal(current.children[3].children[0].className, 'session-online');
  assert.equal(current.children[3].children[0].textContent, 'Online');
  assert.equal(current.children[3].children[1].textContent, 'KI aktiv');
  assert.equal(otherItem.className, 'session-item');
  assert.equal(otherItem.children[0].textContent, 'Safari / iOS');
  assert.equal(otherItem.children[2].children[0].textContent, 'Online');
  assert.equal(otherItem.children[2].children.length, 1);
  ui.storage({conflicts: ['pd_projects'], unsavedKeys: ['pd_projects'], remoteReachable: true});
  assert.match(ui.elements['.session-sync'].textContent, /Speicherkonflikt/);
});

test('fehlende IP-, Browser- und Zeitdaten werden ohne Platzhalter ausgelassen', async () => {
  const ui = load(async () => response([{
    id: 'legacy-session', current: false, ip: null, online: true, aiActive: false,
    userAgent: '', lastSeenAt: null
  }]));
  ui.init();
  await flush();
  const [item] = ui.elements['.session-list'].children;
  assert.equal(item.children.length, 1);
  assert.equal(item.children[0].children[0].textContent, 'Online');
  assert.equal(item.title, undefined);
});

test('ohne Online-Sitzungen erscheint ein verständlicher Hinweis', async () => {
  const ui = load(async () => response([{...session, online: false, aiActive: false}]));
  ui.init();
  await flush();
  assert.match(ui.elements.summary.textContent, /0 online/);
  assert.equal(ui.elements['.session-list'].children.length, 1);
  assert.equal(ui.elements['.session-list'].children[0].textContent, 'Keine Online-Sitzungen');
});

test('lokale KI-Meldungen werden dedupliziert und während einer Anfrage zusammengefasst', async () => {
  const requests = [];
  let release;
  const ui = load((url, options) => {
    requests.push({url, ...JSON.parse(options.body)});
    if (requests.length === 1) return new Promise(resolve => { release = () => resolve(response([])); });
    return Promise.resolve(response([]));
  });
  ui.init();
  for (let i = 0; i < 10; i++) ui.events.localOllamaStatusChanged({detail: {activeCount: 2}});
  assert.equal(requests.length, 1);
  release();
  await flush();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].aiActive, true);
  assert.equal(requests[1].sequence, 2);
  assert.equal(requests[0].clientId, requests[1].clientId);
  ui.events.localOllamaStatusChanged({detail: {activeCount: 0}});
  await flush();
  assert.equal(requests[2].aiActive, false);
});

test('verspätete Antworten stellen nach Abmeldung keine Kontodaten wieder her', async () => {
  let release;
  const ui = load(() => new Promise(resolve => { release = resolve; }));
  ui.init();
  ui.logout();
  release(response([session]));
  await flush();
  assert.equal(ui.elements['.session-list'].children.length, 0);
});

test('Verbindungsfehler werden angezeigt und beim nächsten Heartbeat behoben', async () => {
  let fail = true;
  const ui = load(async () => {
    if (fail) throw new Error('offline');
    return response([session]);
  });
  ui.init();
  await flush();
  assert.equal(ui.elements['.session-error'].hidden, false);
  assert.match(ui.elements['.session-error'].textContent, /eventuell veraltet/);
  fail = false;
  await ui.timers[0]();
  assert.equal(ui.elements['.session-error'].hidden, true);
});

test('Synchronisationsauftrag erreicht den eigenen Tab und wird pro Auftrag nur einmal ausgeführt', async () => {
  const requests = [];
  let synchronizations = 0;
  const ui = load(async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    return {ok: true, json: async () => ({sessions: [session], ...(body.sequence > 1 ? {syncRequestId: 'request-a'} : {})})};
  }, async () => { synchronizations++; return {ok: true}; });
  ui.init();
  await flush();
  ui.elements['.session-sync-button'].handlers.click();
  await flush();
  assert.equal(requests[1].requestSync, true);
  assert.equal(synchronizations, 1);
  assert.match(ui.elements['.session-sync-result'].textContent, /Andere Sitzungen.*vor Ort/);
  await ui.timers[0]();
  await flush();
  assert.equal(synchronizations, 1);
});

test('Aufträge anderer Sitzungen werden verarbeitet und Fehler lokal angezeigt', async () => {
  let synchronizations = 0;
  const ui = load(async () => ({ok: true, json: async () => ({sessions: [], syncRequestId: 'request-b'})}),
    async () => { synchronizations++; return {ok: false, error: 'Speicherkonflikt'}; });
  ui.init();
  await flush();
  assert.equal(synchronizations, 1);
  assert.match(ui.elements['.session-sync-result'].textContent, /Speicherkonflikt/);
});

test('ein Klick während des Heartbeats wird als Auftrag nachgereicht', async () => {
  let release;
  const requests = [];
  const ui = load((url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    if (requests.length === 1) return new Promise(resolve => { release = resolve; });
    return Promise.resolve({ok: true, json: async () => ({sessions: [], syncRequestId: 'request-c'})});
  });
  ui.init();
  ui.elements['.session-sync-button'].handlers.click();
  release(response([]));
  await flush();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].requestSync, true);
});
