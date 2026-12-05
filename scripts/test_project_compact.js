const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

function harness(projects, tasks, events = [], storage = new Map()) {
  const list = {
    html: '',
    details: [],
    get innerHTML() { return this.html; },
    set innerHTML(value) {
      this.html = value;
      this.details = Array.from(value.matchAll(/<details class="[^"]*" data-project-state-key="([^"]+)"( open)?>/g), match => ({
        key: match[1], open: !!match[2],
        getAttribute() { return this.key; }
      }));
    },
    querySelectorAll() { return this.details; }
  };
  const document = {
    readyState: 'loading',
    addEventListener() {},
    getElementById(id) { return id === 'project-list' ? list : null; },
    createTextNode(value) { return value; },
    createElement() {
      return {innerHTML: '', appendChild(text) {
        this.innerHTML = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      }};
    }
  };
  const window = {
    location: {origin: 'http://localhost'},
    localStorage: {
      getItem(key) { return storage.has(key) ? storage.get(key) : null; },
      setItem(key, value) { storage.set(key, String(value)); }
    },
    CalendarModule: {getTimelineEventMeta: () => ({color: 'var(--accent-blue)'})},
    DataLayer: {
      getProjects: () => projects, getTasks: () => tasks, getEvents: () => [],
      getCalendarEvents: () => events,
      getReleases: () => [], getEmployees: () => [],
      isTaskLinkedToProject: (task, id) => task.projectId === id
    }
  };
  const source = fs.readFileSync(path.join(__dirname, '../modules/projects.js'), 'utf8')
    .replace('var projectPageWasActive=false;', 'window.renderProjectListTest=renderProjectList;\nwindow.projectScrollTest={save:saveProjectScrollState,load:loadProjectScrollState};\nvar projectPageWasActive=false;');
  vm.runInNewContext(source, {window, document, console, URL, Date});
  return {list, render: window.renderProjectListTest, scrollState: window.projectScrollTest};
}

test('compact cards show project-specific status and task, with detail sections collapsed by default', () => {
  const h = harness([
    {id: 'one', title: '<Alpha>', status: 'active', progress: 45},
    {id: 'two', title: 'Beta', status: 'planning'}
  ], [{id: 't', projectId: 'one', title: 'Aktive <Aufgabe>', status: 'in-progress'}]);
  h.render();
  assert.match(h.list.html, /&lt;Alpha&gt;[\s\S]*Aktive &lt;Aufgabe&gt;[\s\S]*45%/);
  assert.match(h.list.html, /Beta[\s\S]*Planung[\s\S]*Keine aktive Aufgabe/);
  assert.equal(h.list.details.some(d => d.key === 'project-card-one' || d.key === 'project-card-sections-one'), false);
  assert.doesNotMatch(h.list.html, /Weitere Informationen anzeigen/);
  assert.match(h.list.html, /<details class="infohub-shell project-details-hub project-card-sections" data-hub-key="one::details" data-project-state-key="project-details-one">/);
  for (const tab of ['overview', 'flow', 'tasks', 'github', 'blocker', 'meeting']) {
    assert.match(h.list.html, new RegExp('id="details-panel-one-' + tab + '"'), tab);
  }
});

test('rerender preserves the nested disclosure of each project independently', () => {
  const h = harness([{id: 'one', title: 'Alpha'}, {id: 'two', title: 'Beta'}], []);
  h.render();
  h.list.details.find(d => d.key === 'project-last-commits-one').open = true;
  h.render();
  assert.equal(h.list.details.find(d => d.key === 'project-last-commits-one').open, true);
  assert.equal(h.list.details.find(d => d.key === 'project-last-commits-two').open, false);
});

test('project scroll sections persist independently and restore their selected tab', () => {
  const storage = new Map();
  const h = harness([{id: 'one', title: 'Alpha'}, {id: 'two', title: 'Beta'}], [], [], storage);
  h.scrollState.save('one', 'details', {scrollY: 420, activeTab: 'tasks'});
  h.render();

  const cards = h.list.html.split('<article class="project-card').slice(1);
  assert.match(cards[0], /id="details-tab-one-tasks" aria-controls="details-panel-one-tasks" aria-selected="true" data-action="infohub-tab"/);
  assert.match(cards[0], /id="details-panel-one-tasks"[^>]*data-infohub-panel="tasks"/);
  assert.match(cards[0], /id="details-tab-one-overview" aria-controls="details-panel-one-overview" aria-selected="false"/);
  assert.match(cards[1], /id="details-tab-two-overview" aria-controls="details-panel-two-overview" aria-selected="true"/);
  assert.equal(h.scrollState.load('one', 'details').scrollY, 420);
  assert.equal(h.scrollState.load('two', 'details'), null);
  assert.equal(h.scrollState.load('one', 'wissen'), null);
});

test('collapsed project exposes the title, description, task summary, contact, progress and GitHub matrix', () => {
  const project = {
    id: 'one', title: 'Alpha', status: 'active', progress: 45, description: 'Projektbeschreibung',
    github: {url: 'https://github.com/example/repo', owner: 'example', repo: 'repo'},
    githubCommits: [{sha: 'abc', date: new Date().toISOString(), message: 'Test'}]
  };
  const h = harness([project], [
    {id: 'done', projectId: 'one', title: 'Erledigte Aufgabe', status: 'done'},
    {id: 'active', projectId: 'one', title: 'Aktive Aufgabe', status: 'in-progress'},
    {id: 'next', projectId: 'one', title: 'Nächste Aufgabe', status: 'todo'}
  ]);
  h.render();
  const [visible, expanded] = h.list.html.split('<div class="project-card-expanded"');
  for (const text of ['Alpha', 'Projektbeschreibung', 'Erledigte Aufgabe', 'Aktive Aufgabe', 'Nächste Aufgabe', 'Ansprechpartner', '45%', 'GitHub Matrix', 'data-project-branches="one"']) {
    assert.ok(visible.includes(text), text);
  }
  assert.doesNotMatch(expanded, /project-card-head-summary|project-card-head-titlebar/);
  assert.match(expanded, /project-card-sections/);
});

test('each collapsed project shows its own timeline and interactive weekly calendar once', () => {
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const h = harness([{id: 'one', title: 'Alpha'}, {id: 'two', title: 'Beta'}], [], [
    {projectId: 'one', title: 'Alpha Termin', type: 'meeting', date: tomorrow}
  ]);
  h.render();
  const cards = h.list.html.split('<article class="project-card').slice(1);
  const [firstVisible, firstExpanded] = cards[0].split('<div class="project-card-expanded"');
  const [secondVisible] = cards[1].split('<div class="project-card-expanded"');
  assert.match(firstVisible, /Termine & Meilensteine[\s\S]*Alpha Termin[\s\S]*Wochenkalender/);
  assert.match(firstVisible, /<details class="project-head-timeline-week-day/);
  assert.doesNotMatch(firstExpanded, /<aside class="project-head-timeline"/);
  assert.match(secondVisible, /Keine Termine oder Meilensteine geplant/);
  assert.doesNotMatch(secondVisible, /Alpha Termin/);
});

test('project details group counts, status and effort without losing the task action', () => {
  const h = harness([{id: 'one', title: 'Alpha', status: 'active'}], [
    {id: 't1', projectId: 'one', title: 'Aktive Aufgabe', status: 'in-progress', dueDate: '2000-01-01'},
    {id: 't2', projectId: 'one', title: 'Weitere Aufgabe', status: 'blocked'}
  ]);
  h.render();
  const html = h.list.html;
  assert.match(html, /Zeitraum & Planung[\s\S]*Projektbewertung[\s\S]*Projektteam/);
  assert.match(html, /Umfang & Fristen[\s\S]*Überfällig<\/span><span class="project-meta-value">1/);
  assert.match(html, /Aufgabenstatus[\s\S]*In Arbeit<\/span><strong>1<\/strong>[\s\S]*Weitere<\/span><strong>1<\/strong>/);
  assert.match(html, /Aufwand & Zeitraum[\s\S]*Restaufwand[\s\S]*Arbeitszeit/);
  assert.match(html, /data-action="open-task" data-id="one" data-task-id="t1"/);
});

test('project page state is written once after scrolling and not rewritten when unchanged', () => {
  const writes = [];
  const timers = new Map();
  let nextTimer = 1;
  const list = {scrollTop: 0, querySelectorAll() { return []; }};
  const window = {
    location: {hash: '#page=projects', origin: 'http://localhost'},
    scrollY: 0,
    localStorage: {getItem() { return null; }, setItem(key, value) { writes.push([key, value]); }},
    setTimeout(fn) { const id = nextTimer++; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
    DataLayer: {}
  };
  const document = {
    readyState: 'loading',
    addEventListener() {},
    querySelector() { return null; },
    documentElement: {scrollTop: 0},
    getElementById(id) { return id === 'project-list' ? list : null; }
  };
  const source = fs.readFileSync(path.join(__dirname, '../modules/projects.js'), 'utf8')
    .replace('var projectPageWasActive=false;', 'window.projectPageStateTest={schedule:scheduleProjectPageStateSave,flush:flushProjectPageStateSave};\nvar projectPageWasActive=false;');
  vm.runInNewContext(source, {window, document, console, URL, Date});
  const state = window.projectPageStateTest;

  for (let top = 1; top <= 30; top++) { list.scrollTop = top; state.schedule(); }
  assert.equal(writes.length, 0);
  assert.equal(timers.size, 1);
  timers.forEach(fn => fn());
  timers.clear();
  assert.equal(writes.length, 1);
  assert.equal(JSON.parse(writes[0][1]).listScrollTop, 30);

  state.schedule();
  timers.forEach(fn => fn());
  state.flush();
  assert.equal(writes.length, 1);
});
