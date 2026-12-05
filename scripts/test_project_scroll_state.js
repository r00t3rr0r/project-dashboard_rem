const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

function makeTab(tabId, active) {
  const attributes = {'data-tab': tabId, 'aria-selected': String(active)};
  return {
    classList: {
      active,
      toggle(name, enabled) {
        if (name === 'active') this.active = enabled;
      }
    },
    getAttribute(name) { return attributes[name] || ''; },
    setAttribute(name, value) { attributes[name] = value; }
  };
}

function makeHub(hubKey, tabIds) {
  const tabs = tabIds.map((id, index) => makeTab(id, index === 0));
  const panels = tabIds.map(id => ({
    tabId: id,
    hidden: id !== tabIds[0],
    getAttribute(name) { return name === 'data-infohub-panel' ? id : ''; }
  }));
  return {
    tabs,
    panels,
    getAttribute(name) { return name === 'data-hub-key' ? hubKey : ''; },
    querySelector(selector) {
      if (selector === '.infohub-tab.active[data-tab]') {
        return tabs.find(tab => tab.classList.active) || null;
      }
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '.infohub-tab') return tabs;
      if (selector === '[data-infohub-panel]') return panels;
      return [];
    }
  };
}

function makeProjectRoot(projectId, hubs) {
  const listeners = {};
  return {
    hubs,
    listeners,
    getAttribute(name) { return name === 'data-project-id' ? projectId : ''; },
    querySelectorAll(selector) {
      return selector === '.infohub-shell[data-hub-key]' ? hubs : [];
    },
    addEventListener(name, callback) { listeners[name] = callback; },
    contains(element) { return hubs.includes(element); }
  };
}

function harness(roots) {
  const values = new Map();
  const windowListeners = {};
  const window = {
    location: {origin: 'http://localhost'},
    scrollY: 0,
    localStorage: {
      getItem(key) { return values.get(key) || null; },
      setItem(key, value) { values.set(key, value); }
    },
    addEventListener(name, callback) { windowListeners[name] = callback; },
    scrollTo({top}) { this.scrollY = top; }
  };
  const document = {
    readyState: 'loading',
    body: {scrollHeight: 1000},
    documentElement: {scrollHeight: 1000},
    querySelectorAll(selector) {
      return selector === '[data-project-id]' ? roots : [];
    },
    addEventListener() {}
  };
  let source = fs.readFileSync(path.join(__dirname, '../modules/projects.js'), 'utf8');
  source = source.replace(
    'window[NAMESPACE]={',
    `window.testScrollState={
       setup:setupProjectScrollStateSaving,
       restore:restoreProjectScrollState,
       select:selectInfoHubTab
     };
     window[NAMESPACE]={`
  );
  vm.runInNewContext(source, {window, document, console, URL, Date, setTimeout, clearTimeout});
  return {window, values};
}

test('project scroll state saves and restores the interacted InfoHub by project and hub identity', async () => {
  const otherHub = makeHub('other', ['overview', 'tasks']);
  const otherRoot = makeProjectRoot('other', [otherHub]);
  const knowledgeHub = makeHub('project-1', ['overview', 'files']);
  const detailsHub = makeHub('project-1::details', ['overview', 'tasks']);
  const projectRoot = makeProjectRoot('project-1', [knowledgeHub, detailsHub]);
  const {window, values} = harness([otherRoot, projectRoot]);

  window.testScrollState.setup('project-1', 'aufgaben');
  const clickTarget = {
    closest(selector) {
      if (selector === '[data-action="infohub-tab"][data-tab]') return this;
      if (selector === '.infohub-shell[data-hub-key]') return detailsHub;
      return null;
    }
  };
  projectRoot.listeners.click.call(projectRoot, {target: clickTarget});
  window.testScrollState.select(detailsHub, 'project-1', 'tasks', false);
  await new Promise(resolve => setTimeout(resolve, 70));

  const key = 'projektDashboard.scrollState.project-1.aufgaben';
  assert.deepEqual(JSON.parse(values.get(key)), {
    scrollY: 0,
    activeTab: 'tasks',
    hubKey: 'project-1::details'
  });

  window.testScrollState.select(detailsHub, 'project-1', 'overview', false);
  window.testScrollState.restore('project-1', 'aufgaben', null, {maxWaitMs: 1});

  assert.equal(detailsHub.tabs[1].classList.active, true);
  assert.equal(detailsHub.tabs[1].getAttribute('aria-selected'), 'true');
  assert.equal(detailsHub.panels[1].hidden, false);
  assert.equal(detailsHub.panels[0].hidden, true);
  assert.equal(knowledgeHub.tabs[0].classList.active, true);
  assert.equal(otherHub.tabs[0].classList.active, true);
});
