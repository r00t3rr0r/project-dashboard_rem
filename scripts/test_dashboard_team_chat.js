const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

function harness(events = []) {
  const host = {
    innerHTML: '',
    classList: {contains: () => false},
    querySelector: () => null
  };
  const document = {
    addEventListener() {},
    getElementById(id) { return id === 'chart-task-distribution' ? host : null; },
    createElement() {
      return {
        innerHTML: '',
        appendChild(node) {
          this.innerHTML = String(node.textContent)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        }
      };
    },
    createTextNode(text) { return {textContent: text}; }
  };
  const window = {
    AuthManager: {getCurrentUser: () => null},
    DataLayer: {
      getCalendarEvents: () => events,
      getEmployees: () => [],
      getTeamChatMessages: () => []
    }
  };
  const FrozenDate = class extends Date {
    constructor(...args) {
      super(...(args.length ? args : ['2026-12-21T12:00:00']));
    }
    static now() { return new Date('2026-12-21T12:00:00').getTime(); }
  };
  const source = fs.readFileSync(path.join(__dirname, '../modules/dashboard.js'), 'utf8').replace(
    '// --- Public API ---',
    'window.testTeamChat = {renderTaskDistribution};\n  // --- Public API ---'
  );
  vm.runInNewContext(source, {window, document, console, Date: FrozenDate});
  return {api: window.testTeamChat, host};
}

test('team chat shows every event overlapping the current week in date/time order', () => {
  const h = harness([
    {title: 'Außerhalb', date: '2026-12-28', startTime: '09:00'},
    {title: 'Abstimmung', date: '2026-12-23', startTime: '11:00', endTime: '12:00', type: 'meeting'},
    {title: 'Mehrtagestermin', date: '2026-12-20', endDate: '2026-12-22', allDay: true},
    {title: '<Planung>', date: '2026-12-23', startTime: '09:00', type: 'training'},
    {title: 'Aufgabe nicht anzeigen', date: '2026-12-22', startTime: '08:00', type: 'task'}
  ]);

  h.api.renderTaskDistribution();
  assert.match(h.host.innerHTML, /Termine diese Woche/);
  assert.match(h.host.innerHTML, /Mehrtagestermin/);
  assert.match(h.host.innerHTML, /So\., 20\.12\. – Di\., 22\.12\./);
  assert.match(h.host.innerHTML, /09:00 Uhr · Schulung/);
  assert.match(h.host.innerHTML, /&lt;Planung&gt;/);
  assert.ok(h.host.innerHTML.indexOf('&lt;Planung&gt;') < h.host.innerHTML.indexOf('Abstimmung'));
  assert.doesNotMatch(h.host.innerHTML, /Aufgabe nicht anzeigen/);
  assert.doesNotMatch(h.host.innerHTML, /Außerhalb/);
});

test('team chat omits the week agenda when there are no events this week', () => {
  const h = harness([
    {title: 'Aufgabe', date: '2026-12-22', type: 'task'},
    {title: 'Kommende Woche', date: '2026-12-28'}
  ]);
  h.api.renderTaskDistribution();
  assert.doesNotMatch(h.host.innerHTML, /team-chat-week-agenda/);
});
