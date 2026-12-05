const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

test('project scroll state follows the interacted card and restores that project', () => {
  const values = new Map();
  const listeners = {};
  const timers = [];
  const restoredPositions = [];
  const projectRoots = ['first', 'second'].map(id => ({
    getAttribute(name) { return name === 'data-project-id' ? id : null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    contains() { return true; }
  }));
  const projectsView = {
    addEventListener(name, callback) { listeners[name] = callback; },
    contains(root) { return projectRoots.includes(root); },
    querySelectorAll() { return projectRoots; }
  };
  const window = {
    localStorage: {
      getItem(key) { return values.get(key) || null; },
      setItem(key, value) { values.set(key, value); }
    },
    addEventListener(name, callback) { listeners[name] = callback; },
    scrollY: 240,
    scrollTo(x, y) { restoredPositions.push([x, y]); }
  };
  const document = {
    readyState: 'loading',
    addEventListener() {},
    getElementById(id) { return id === 'projects-overview' ? projectsView : null; }
  };
  const source = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8')
    .replace('  function init() {', '  window.projectScrollTest = {setup: setupProjectScrollTracking, restore: restoreProjectScrollState};\n\n  function init() {');

  vm.runInNewContext(source, {
    window, document, console,
    setTimeout(callback) { timers.push(callback); }
  });

  window.projectScrollTest.setup();
  listeners.click({
    target: {
      closest(selector) { return selector === '[data-project-id]' ? projectRoots[1] : null; }
    }
  });
  assert.equal(values.get('pd_active_project_id'), 'second');

  listeners.scroll();
  timers.shift()();
  assert.equal(values.has('pd_proj_scroll_first'), false);
  assert.deepEqual(JSON.parse(values.get('pd_proj_scroll_second')), {area: '', scrollY: 240});

  window.projectScrollTest.restore();
  timers.shift()();
  assert.deepEqual(restoredPositions, [[0, 240]]);
});
