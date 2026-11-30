const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

function harness(projects, tasks) {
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
    localStorage: {getItem() { return null; }},
    DataLayer: {
      getProjects: () => projects, getTasks: () => tasks, getEvents: () => [],
      getReleases: () => [], getEmployees: () => [],
      isTaskLinkedToProject: (task, id) => task.projectId === id
    }
  };
  const source = fs.readFileSync(path.join(__dirname, '../modules/projects.js'), 'utf8')
    .replace('var projectPageWasActive=false;', 'window.renderProjectListTest=renderProjectList;\nvar projectPageWasActive=false;');
  vm.runInNewContext(source, {window, document, console, URL, Date});
  return {list, render: window.renderProjectListTest};
}

test('compact cards show project-specific status and task, with details initially collapsed', () => {
  const h = harness([
    {id: 'one', title: '<Alpha>', status: 'active', progress: 45},
    {id: 'two', title: 'Beta', status: 'planning'}
  ], [{id: 't', projectId: 'one', title: 'Aktive <Aufgabe>', status: 'in-progress'}]);
  h.render();
  assert.match(h.list.html, /&lt;Alpha&gt;[\s\S]*Aktive &lt;Aufgabe&gt;[\s\S]*45%/);
  assert.match(h.list.html, /Beta[\s\S]*Planung[\s\S]*Keine offene Aufgabe/);
  assert.equal(h.list.details.find(d => d.key === 'project-card-one').open, false);
  assert.equal(h.list.details.find(d => d.key === 'project-card-sections-one').open, true);
});

test('rerender preserves each project and nested section disclosure independently', () => {
  const h = harness([{id: 'one', title: 'Alpha'}, {id: 'two', title: 'Beta'}], []);
  h.render();
  h.list.details.find(d => d.key === 'project-card-one').open = true;
  h.list.details.find(d => d.key === 'project-card-sections-one').open = false;
  h.render();
  assert.equal(h.list.details.find(d => d.key === 'project-card-one').open, true);
  assert.equal(h.list.details.find(d => d.key === 'project-card-two').open, false);
  assert.equal(h.list.details.find(d => d.key === 'project-card-sections-one').open, false);
});
