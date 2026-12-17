/* ========================================
   Team-Kalender (Feature 11)
   ======================================== */
(function () {
  'use strict';

  var UNASSIGNED_FILTER_VALUE = '__unassigned__';
  var CALENDAR_MODE_EVENTS = 'events';
  var CALENDAR_MODE_ACTIVITY = 'activity';
  var CALENDAR_MODE_TIMELINE = 'timeline';
  var currentViewDate = new Date();
  var selectedEmployeeId = '';
  var selectedProjectId = '';
  var selectedStatus = '';
  var timelineRange = 'month';
  var timelineWeekStart = null;
  var currentCalendarMode = CALENDAR_MODE_EVENTS;
  var expandedDaySet = new Set();
  var expandAllOverflowDays = false;
  var disabledTypeSet = new Set();
  var showStartPlans = false;
  var selectedStartPlanProject = '';
  var workflowLineObserver = null;
  var workflowLineResize = null;
  var workflowHighlight = null;
  var workflowHover = null;
  var workflowFocus = null;

  var EVENT_TYPE_ORDER = ['meeting', 'videoconference', 'deadline', 'release', 'training', 'holiday', 'sick', 'home-office', 'task', 'other'];

  var RSVP_META = {
    accepted: { label: 'Zugesagt', color: 'var(--accent-green)', icon: 'check_circle' },
    tentative: { label: 'Vielleicht', color: 'var(--accent-yellow)', icon: 'help' },
    declined: { label: 'Abgesagt', color: 'var(--accent-red)', icon: 'cancel' },
    pending: { label: 'Ausstehend', color: 'var(--text-muted)', icon: 'schedule' }
  };

  function getRsvpMeta(status) {
    return RSVP_META[status] || RSVP_META.pending;
  }

  function getAuthManager() {
    return window.AuthManager || null;
  }

  function getDaysInMonth(year, month) {
    return new Date(year, month + 1, 0).getDate();
  }

  function getFirstDayOfMonth(year, month) {
    return (new Date(year, month, 1).getDay() + 6) % 7;
  }

  function getISODate(date) {
    if (!date) return '';
    var d = new Date(date);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function getDisplayDate(dateStr) {
    if (!dateStr) return '';
    var d = new Date(dateStr + 'T12:00:00');
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }

  function getDisplayTime(value) {
    if (!value) return '';
    var parsed = new Date(value);
    if (isNaN(parsed.getTime())) return '';
    return parsed.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  }

  function getMonthLabel(date) {
    var monthNames = ['Januar', 'Februar', 'Maerz', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
    return monthNames[date.getMonth()] + ' ' + date.getFullYear();
  }

  function escapeHtml(value) {
    if (value === undefined || value === null) return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function clampProgress(value) {
    if (typeof value !== 'number' || isNaN(value)) return 0;
    return Math.max(0, Math.min(100, Math.round(value)));
  }

  function getEventTypeMeta(type) {
    var map = {
      meeting: { label: 'Meeting', color: 'var(--accent-blue)', icon: 'groups' },
      videoconference: { label: 'Videokonferenz', color: 'var(--accent-blue)', icon: 'videocam' },
      deadline: { label: 'Deadline', color: 'var(--accent-red)', icon: 'flag' },
      release: { label: 'Release', color: 'var(--accent-green)', icon: 'rocket_launch' },
      holiday: { label: 'Urlaub', color: 'var(--accent-purple)', icon: 'beach_access' },
      sick: { label: 'Krankmeldung', color: 'var(--accent-red)', icon: 'sick' },
      'home-office': { label: 'Homeoffice', color: 'var(--accent-cyan, #22b8cf)', icon: 'home_work' },
      task: { label: 'Task', color: 'var(--accent-yellow)', icon: 'task_alt' },
      training: { label: 'Schulung', color: 'var(--accent-cyan, #22b8cf)', icon: 'school' },
      other: { label: 'Sonstiges', color: 'var(--text-muted)', icon: 'event_note' }
    };
    return map[type] || { label: 'Termin', color: 'var(--accent-blue)', icon: 'event' };
  }

  function getActivityTypeMeta(type) {
    var map = {
      created: { label: 'Neu', color: 'var(--accent-blue)' },
      started: { label: 'Start', color: 'var(--accent-yellow)' },
      progress: { label: 'Fortschritt', color: 'var(--accent-blue)' },
      completed: { label: 'Erledigt', color: 'var(--accent-green)' },
      'github-commit': { label: 'GitHub-Commits (rueckwirkend)', color: 'var(--accent-green)' },
      reassigned: { label: 'Zuweisung', color: 'var(--accent-purple)' },
      'status-change': { label: 'Status', color: 'var(--accent-blue)' },
      updated: { label: 'Update', color: 'var(--accent-yellow)' }
    };
    return map[type] || map.updated;
  }

  function getCalendarEvents() {
    if (window.DataLayer && window.DataLayer.getCalendarEvents) {
      return window.DataLayer.getCalendarEvents() || [];
    }
    return [];
  }

  function getVisibleStartPlanProjects() {
    var projects = window.DataLayer && window.DataLayer.getProjects ? (window.DataLayer.getProjects() || []).slice() : [];
    var auth = getAuthManager();
    if (auth && typeof auth.getMode === 'function' && auth.getMode() === 'guest') return projects;
    return auth && typeof auth.getVisibleProjects === 'function' ? auth.getVisibleProjects(projects) : projects;
  }

  function getStartPlanEvents() {
    if (!showStartPlans || !window.StartPlanLogic) return [];
    var projects = getVisibleStartPlanProjects().filter(function (project) {
      return !selectedStartPlanProject || String(project.id) === selectedStartPlanProject;
    });
    return window.StartPlanLogic.calendarItems(projects);
  }

  function openStartPlanProject(projectId) {
    if (window.ProjectsModule && typeof window.ProjectsModule.openProjectCenter === 'function') {
      window.ProjectsModule.openProjectCenter(projectId);
    }
  }

  function populateStartPlanProjectFilter() {
    var select = document.getElementById('cal-start-plan-project');
    if (!select || !window.StartPlanLogic) return;
    var projects = getVisibleStartPlanProjects().filter(function (project) {
      return window.StartPlanLogic.calendarItems([project], true).length > 0;
    });
    if (selectedStartPlanProject && !projects.some(function (project) { return String(project.id) === selectedStartPlanProject; })) selectedStartPlanProject = '';
    select.innerHTML = '<option value="">Alle Projekte</option>' + projects.map(function (project) {
      return '<option value="' + escapeHtml(project.id) + '">' + escapeHtml(project.title || project.name || 'Projekt') + '</option>';
    }).join('');
    select.value = selectedStartPlanProject;
  }

  function startPlanContextSnapshot() {
    return JSON.stringify({
      projects: getVisibleStartPlanProjects().map(function (project) {
        return {id: project.id, status: project.status, startDate: project.startDate, startedAt: project.startedAt, draft: project.executionPlanDraft};
      }),
      events: getCalendarEvents(),
      tasks: getTasks()
    });
  }

  function canEditStartPlan(project) {
    var auth = getAuthManager();
    return !!project && (!auth || typeof auth.canEditProject !== 'function' || auth.canEditProject(project));
  }

  function openStartPlanConflict(conflict, bounds) {
    if (!window.StartPlanLogic || !conflict) return;
    var projects = getVisibleStartPlanProjects(), events = getCalendarEvents(), tasks = getTasks();
    var current = window.StartPlanLogic.calendarConflicts(projects, events, tasks, bounds.start, bounds.end, 8).find(function (item) { return item.id === conflict.id; });
    if (!current) { renderCalendar(currentViewDate); return; }
    var snapshot = startPlanContextSnapshot(), proposals = [];
    var dialog = document.createElement('dialog');
    dialog.className = 'calendar-plan-solution-dialog';
    dialog.setAttribute('aria-labelledby', 'calendar-plan-solution-title');
    var sections = current.items.map(function (item) {
      var project = projects.find(function (entry) { return String(entry.id) === item.projectId; });
      var canEdit = canEditStartPlan(project);
      var choices = canEdit ? window.StartPlanLogic.calendarProposals(projects, events, tasks, item.projectId, item.planItemKey, 8) : [];
      var options = choices.map(function (proposal) {
        var index = proposals.push(proposal) - 1;
        var after = window.StartPlanLogic.items(proposal.draft);
        var changed = proposal.affected.map(function (id) {
          var entry = after.find(function (value) { return window.StartPlanLogic.key(value) === id; });
          if (!entry) return '';
          var start = window.StartPlanLogic.date(entry), end = entry.item.schedule && entry.item.schedule.rangeEnd || entry.item.endDate || start;
          return escapeHtml(entry.item.title || 'Eintrag') + ' · ' + escapeHtml(getDisplayDate(start)) + (end !== start ? ' – ' + escapeHtml(getDisplayDate(end)) : '');
        }).filter(Boolean);
        return '<article class="calendar-plan-solution"><div><strong>' + escapeHtml(getDisplayDate(proposal.date)) + '</strong><span>' + proposal.affected.length + (proposal.affected.length === 1 ? ' Eintrag' : ' Einträge') + '</span><small>' + changed.join('<br>') + '</small></div><button type="button" class="btn btn-primary" data-plan-choice="' + index + '">Übernehmen</button></article>';
      }).join('');
      return '<section class="calendar-plan-solution-section"><h3>' + escapeHtml(item.title || 'Eintrag') + '</h3><p>' + escapeHtml(item.projectTitle) + ' · ' + escapeHtml(getDisplayDate(item.date)) + '</p>' + (options || '<p class="calendar-plan-solution-empty">' + (canEdit ? 'Kein ausreichend prüfbarer Vorschlag. Fehlende Zeiten, Aufwände oder Abhängigkeiten im Projekt ergänzen.' : 'Keine Berechtigung zur Bearbeitung dieses Projekts.') + '</p>') + '<button type="button" class="btn btn-secondary" data-plan-open-project="' + escapeHtml(item.projectId) + '">Zum Projekt</button></section>';
    }).join('');
    dialog.innerHTML = '<div class="calendar-plan-solution-header"><div><span class="calendar-plan-eyebrow">STARTVORLAGE</span><h2 id="calendar-plan-solution-title">Konflikt lösen</h2><p>' + escapeHtml(getDisplayDate(current.date)) + ' · ' + escapeHtml(getEmployeeName(current.employeeId)) + '</p></div><button type="button" class="calendar-plan-close" data-plan-close aria-label="Schließen"><span class="material-symbols-rounded" aria-hidden="true">close</span></button></div><p class="calendar-plan-solution-detail">' + escapeHtml(current.detail) + '</p><p class="calendar-plan-solution-hint">Vorschläge prüfen sichtbare Projekte, bestehende Aufgaben, Termine und Abhängigkeiten mit 8 Stunden pro Arbeitstag. Nicht erfasste Belegung bleibt unbekannt.</p><div class="calendar-plan-solution-content">' + sections + '</div><div class="calendar-plan-solution-status" role="status" aria-live="polite"></div>';
    document.body.appendChild(dialog);
    dialog.addEventListener('close', function () { dialog.remove(); });
    dialog.addEventListener('click', function (event) {
      var button = event.target.closest('button');
      if (!button) return;
      if (button.hasAttribute('data-plan-close')) { dialog.close(); return; }
      if (button.hasAttribute('data-plan-open-project')) {
        var id = button.getAttribute('data-plan-open-project');
        dialog.close(); openStartPlanProject(id); return;
      }
      if (!button.hasAttribute('data-plan-choice')) return;
      var status = dialog.querySelector('.calendar-plan-solution-status');
      var choice = proposals[Number(button.getAttribute('data-plan-choice'))];
      if (!choice) return;
      if (startPlanContextSnapshot() !== snapshot) { status.textContent = 'Die Planung wurde zwischenzeitlich geändert. Bitte den Konflikt erneut öffnen.'; return; }
      var freshProjects = getVisibleStartPlanProjects(), project = freshProjects.find(function (item) { return String(item.id) === choice.projectId; });
      if (!canEditStartPlan(project)) { status.textContent = 'Die Berechtigung zur Bearbeitung fehlt.'; return; }
      var verified;
      try { verified = window.StartPlanLogic.calendarProposals(freshProjects, getCalendarEvents(), getTasks(), choice.projectId, choice.itemKey, 8).find(function (item) { return item.date === choice.date; }); }
      catch (error) { status.textContent = 'Der Vorschlag konnte nicht geprüft werden: ' + (error.message || String(error)); return; }
      if (!verified) { status.textContent = 'Dieser Vorschlag ist nicht mehr verfügbar. Bitte den Konflikt erneut öffnen.'; return; }
      var updated = JSON.parse(JSON.stringify(project));
      updated.executionPlanDraft = verified.draft;
      updated.executionPlanDraft.updatedAt = new Date().toISOString();
      button.disabled = true;
      try {
        if (!window.DataLayer.updateProject(updated)) { button.disabled = false; status.textContent = 'Die Startvorlage konnte nicht gespeichert werden.'; return; }
      } catch (error) { button.disabled = false; status.textContent = 'Die Startvorlage konnte nicht gespeichert werden: ' + (error.message || String(error)); return; }
      Array.prototype.forEach.call(dialog.querySelectorAll('[data-plan-choice]'), function (option) { option.disabled = true; });
      status.textContent = 'Änderung lokal übernommen; Serverbestätigung läuft …';
      renderCalendar(currentViewDate);
      if (typeof window.DataLayer.confirmProjectSave !== 'function') { status.textContent = 'Änderung lokal übernommen; eine Serverbestätigung ist nicht verfügbar.'; return; }
      Promise.resolve().then(function () { return window.DataLayer.confirmProjectSave(); }).then(function (result) {
        status.textContent = result && result.ok ? 'Änderung übernommen und Server-Speicherung bestätigt.' : 'Änderung lokal übernommen; Server-Speicherung nicht bestätigt' + (result && result.error ? ': ' + result.error : '.');
      }).catch(function (error) { status.textContent = 'Änderung lokal übernommen; Server-Speicherung fehlgeschlagen: ' + (error.message || String(error)); });
    });
    dialog.showModal();
  }

  function renderStartPlanConflicts(bounds, allEvents) {
    var panel = document.getElementById('calendar-start-plan-conflicts');
    if (!panel) return;
    if (!showStartPlans || isWorkflowMode() || !window.StartPlanLogic) { panel.classList.add('hidden'); return; }
    var conflicts = window.StartPlanLogic.calendarConflicts(getVisibleStartPlanProjects(), allEvents, getTasks(), bounds.start, bounds.end, 8).filter(function (conflict) {
      return (!selectedEmployeeId || selectedEmployeeId === conflict.employeeId) && (!selectedStartPlanProject || conflict.items.some(function (item) { return item.projectId === selectedStartPlanProject; }));
    });
    var monthDrafts = filterEventsByEmployee(getStartPlanEvents()).filter(function (item) { return eventOverlaps(item, bounds.start, bounds.end); });
    var projects = getVisibleStartPlanProjects().filter(function (project) { return !selectedStartPlanProject || String(project.id) === selectedStartPlanProject; });
    var undated = filterEventsByEmployee(window.StartPlanLogic.calendarItems(projects, true)).filter(function (item) { return !item.date; }).length;
    var missingPeople = monthDrafts.filter(function (item) { return !getEventParticipants(item).length; }).length;
    var missingEffort = monthDrafts.filter(function (item) { return item.planKind === 'task' && !(item.effortHours > 0); }).length;
    var missingTime = monthDrafts.filter(function (item) { return item.planKind !== 'task' && !item.allDay && (!item.startTime || !item.endTime); }).length;
    var limitations = [];
    if (undated) limitations.push(undated + ' ohne Datum (nicht im Kalender)');
    if (missingPeople) limitations.push(missingPeople + ' ohne Mitarbeiter');
    if (missingEffort) limitations.push(missingEffort + ' ohne Aufwand');
    if (missingTime) limitations.push(missingTime + ' ohne vollständige Uhrzeit');
    panel.classList.remove('hidden');
    var labels = {absence: 'Abwesenheit', capacity: 'Kapazität', overlap: 'Überschneidung', uncertain: 'Zeit unklar'};
    panel.innerHTML = '<div class="calendar-plan-conflict-head"><div><span class="calendar-plan-eyebrow">STARTVORLAGEN PRÜFEN</span><h2>Planungskonflikte <span>' + conflicts.length + '</span></h2></div><small>Sichtbare Projekte · 8 h/Tag geschätzt</small></div>' + (limitations.length ? '<p class="calendar-plan-limitations">Nicht vollständig prüfbar: ' + escapeHtml(limitations.join(' · ')) + '.</p>' : '') + (conflicts.length ? '<div class="calendar-plan-conflict-list">' + conflicts.map(function (conflict, index) {
      var titles = conflict.items.map(function (item) { return item.projectTitle + ': ' + (item.title || 'Eintrag'); });
      return '<article class="calendar-plan-conflict' + (conflict.kind === 'uncertain' ? ' is-uncertain' : '') + '"><div><span class="calendar-plan-conflict-type">' + escapeHtml(labels[conflict.kind] || 'Konflikt') + '</span><strong>' + escapeHtml(getDisplayDate(conflict.date)) + ' · ' + escapeHtml(getEmployeeName(conflict.employeeId)) + '</strong><p>' + escapeHtml(titles.join(' / ')) + '</p><small>' + escapeHtml(conflict.detail) + '</small></div><button type="button" class="btn btn-secondary" data-plan-conflict="' + index + '">Vorschläge prüfen</button></article>';
    }).join('') + '</div>' : '<p class="calendar-plan-no-conflicts">Keine erkannten Konflikte. Unzugewiesene Aufgaben und nicht erfasste Zeiten können nicht geprüft werden.</p>');
    Array.prototype.forEach.call(panel.querySelectorAll('[data-plan-conflict]'), function (button) {
      button.addEventListener('click', function () { openStartPlanConflict(conflicts[Number(button.getAttribute('data-plan-conflict'))], bounds); });
    });
  }

  function getTasks() {
    if (window.DataLayer && window.DataLayer.getTasks) {
      return window.DataLayer.getTasks() || [];
    }
    return [];
  }

  function getCalendarTask(event) {
    if (!event || event.source !== 'task' || !event.taskId) return null;
    return getTasks().find(function (task) { return task && String(task.id) === String(event.taskId); }) || null;
  }

  function canDeleteCalendarTask(task) {
    var auth = getAuthManager();
    return !!task && (!auth || typeof auth.canEditTask !== 'function' || auth.canEditTask(task));
  }

  function deleteCalendarTask(event) {
    var task = getCalendarTask(event);
    if (!task) {
      alert('Die zugehoerige Aufgabe wurde nicht gefunden.');
      return false;
    }
    if (!canDeleteCalendarTask(task)) {
      alert('Diese Aufgabe darf nicht geloescht werden.');
      return false;
    }
    if (!window.confirm('Aufgabe "' + (task.title || 'Aufgabe') + '" wirklich löschen? Die Aufgabe und alle zugehörigen Kalendereinträge werden entfernt.')) return false;
    try {
      if (!window.DataLayer || typeof window.DataLayer.deleteTask !== 'function' || !window.DataLayer.deleteTask(task.id)) {
        alert('Die Aufgabe konnte nicht geloescht werden.');
        return false;
      }
      renderCalendar(currentViewDate);
      return true;
    } catch (err) {
      console.error('[Calendar] Aufgabe konnte nicht geloescht werden:', err);
      alert('Die Aufgabe konnte nicht geloescht werden.');
      return false;
    }
  }

  function sortEvents(a, b) {
    var aDate = String(a.date || a.startDate || '').trim();
    var bDate = String(b.date || b.startDate || '').trim();
    var aTime = String(a.startTime || '').trim();
    var bTime = String(b.startTime || '').trim();
    if (aDate !== bDate) return aDate.localeCompare(bDate);
    if (aTime !== bTime) return aTime.localeCompare(bTime);
    return String(a.title || '').localeCompare(String(b.title || ''));
  }

  function getEventParticipants(event) {
    var attendeeIds = [];
    if (Array.isArray(event.attendeeIds)) attendeeIds = event.attendeeIds.slice();
    else if (Array.isArray(event.attendees)) attendeeIds = event.attendees.slice();
    if (!attendeeIds.length && event.attendeeId) attendeeIds = [event.attendeeId];

    var seen = Object.create(null);
    return attendeeIds
      .map(function (id) { return String(id || '').trim(); })
      .filter(function (id) {
        if (!id || seen[id]) return false;
        seen[id] = true;
        return true;
      });
  }

  /* ---------- RSVP / Terminbestaetigung ---------- */

  function getEventResponses(event) {
    var raw = event && event.responses && typeof event.responses === 'object' ? event.responses : {};
    var result = Object.create(null);
    getEventParticipants(event).forEach(function (id) {
      var entry = raw[id];
      var status = entry && ['accepted', 'declined', 'tentative'].indexOf(entry.status) !== -1 ? entry.status : 'pending';
      result[id] = {
        status: status,
        respondedAt: entry && entry.respondedAt ? entry.respondedAt : ''
      };
    });
    return result;
  }

  function getRsvpSummary(event) {
    var responses = getEventResponses(event);
    var summary = { accepted: 0, declined: 0, tentative: 0, pending: 0, total: 0 };
    Object.keys(responses).forEach(function (id) {
      summary[responses[id].status] += 1;
      summary.total += 1;
    });
    return summary;
  }

  function getCurrentUser() {
    var auth = getAuthManager();
    return auth && typeof auth.getCurrentUser === 'function' ? auth.getCurrentUser() : null;
  }

  function canManageEventRsvp(event) {
    var auth = getAuthManager();
    if (!auth) return false;
    var mode = typeof auth.getMode === 'function' ? auth.getMode() : '';
    if (mode === 'admin' || mode === 'management' || mode === 'setup') return true;
    var user = getCurrentUser();
    return !!(user && String(event && event.createdByEmployeeId || '') === String(user.id));
  }

  function pushNotification(type, message) {
    try {
      if (window.DataLayer && window.DataLayer.createNotification) {
        window.DataLayer.createNotification({ type: type, message: message, createdAt: new Date().toISOString(), read: false });
      }
    } catch (err) { /* Benachrichtigung ist optional */ }
  }

  function respondToEvent(eventId, status) {
    var user = getCurrentUser();
    if (!user) {
      alert('Bitte anmelden, um auf Termineinladungen zu antworten.');
      return false;
    }
    var event = getCalendarEvents().find(function (evt) { return evt.id === eventId; });
    if (!event || isEmployeeStatus(event)) return false;
    if (getEventParticipants(event).indexOf(String(user.id)) === -1) return false;

    if (!event.responses || typeof event.responses !== 'object') event.responses = {};
    event.responses[String(user.id)] = {
      status: status,
      respondedAt: new Date().toISOString()
    };
    window.DataLayer.updateCalendarEvent(event);

    var meta = getRsvpMeta(status);
    pushNotification('calendar', (user.name || 'Mitarbeiter') + ' hat fuer "' + (event.title || 'Termin') + '" geantwortet: ' + meta.label);
    renderCalendar(currentViewDate);
    return true;
  }

  function sendRsvpReminder(eventId) {
    var event = getCalendarEvents().find(function (evt) { return evt.id === eventId; });
    if (!event) return;
    var responses = getEventResponses(event);
    var pendingNames = Object.keys(responses)
      .filter(function (id) { return responses[id].status === 'pending'; })
      .map(getEmployeeName);
    if (!pendingNames.length) {
      alert('Alle Teilnehmer haben bereits geantwortet.');
      return;
    }
    pushNotification('calendar', 'Erinnerung: Bitte Termin "' + (event.title || 'Termin') + '" am ' + getDisplayDate(event.date || event.startDate) + ' bestaetigen (' + pendingNames.join(', ') + ').');
    alert('Erinnerung fuer ' + pendingNames.length + ' ausstehende Antwort(en) wurde erstellt.');
  }

  function getEmployees() {
    if (window.DataLayer && window.DataLayer.getEmployees) {
      return window.DataLayer.getEmployees() || [];
    }
    return [];
  }

  function getEmployeeName(id) {
    if (!id) return '';
    var employees = getEmployees();
    var match = employees.find(function (emp) { return String(emp.id) === String(id); });
    return match ? (match.name || match.title || String(id)) : String(id);
  }

  function getEmployeeWorkplace(id) {
    if (!id) return '';
    var employees = getEmployees();
    var match = employees.find(function (emp) { return String(emp.id) === String(id); });
    return match ? String(match.workplace || '').trim() : '';
  }

  function getProjectLabel(id, missingLabel) {
    if (!id) return '';
    var projects = window.DataLayer && window.DataLayer.getProjects ? window.DataLayer.getProjects() : [];
    var match = projects.find(function (project) { return String(project.id) === String(id); });
    return match ? (match.title || match.name || (missingLabel ? 'Projekt ohne Namen' : String(id))) : (missingLabel || String(id));
  }

  function getDateKeyFromValue(value) {
    if (!value) return '';
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) return getISODate(value);
    return getISODate(value);
  }

  function getSortableTimestamp(value) {
    var parsed = Date.parse(value || '');
    return isNaN(parsed) ? -1 : parsed;
  }

  function isDateInMonth(dateKey, viewDate) {
    return !!dateKey && dateKey.indexOf(viewDate.getFullYear() + '-' + String(viewDate.getMonth() + 1).padStart(2, '0')) === 0;
  }

  function isEmployeeStatus(event) {
    return !!event && (event.type === 'sick' || event.type === 'home-office' || (event.type === 'holiday' && event.employeeStatus === true));
  }

  function eventOverlaps(event, start, end) {
    var eventStart = String(event.date || event.startDate || '');
    var eventEnd = String(event.endDate || eventStart);
    return !!eventStart && eventStart <= end && eventEnd >= start;
  }

  function monthBounds(date) {
    return {
      start: getISODate(new Date(date.getFullYear(), date.getMonth(), 1)),
      end: getISODate(new Date(date.getFullYear(), date.getMonth() + 1, 0))
    };
  }

  function eventDateLabel(event) {
    var start = event.date || event.startDate;
    return getDisplayDate(start) + (event.endDate && event.endDate !== start ? ' – ' + getDisplayDate(event.endDate) : '');
  }

  function eventMatchesEmployeeFilter(event, employeeId) {
    if (!employeeId) return true;
    if (event.source === 'github-commit') {
      var commitEmployeeId = String(event.commitEmployeeId || '');
      return employeeId === UNASSIGNED_FILTER_VALUE ? !commitEmployeeId : commitEmployeeId === String(employeeId);
    }
    if (employeeId === UNASSIGNED_FILTER_VALUE) {
      return getEventParticipants(event).length === 0;
    }
    return getEventParticipants(event).indexOf(String(employeeId)) !== -1;
  }

  function taskMatchesEmployeeFilter(task, employeeId) {
    if (!employeeId) return true;
    var assigneeIds = Array.isArray(task && task.assigneeIds) ? task.assigneeIds.slice() : [];
    if (task && task.assigneeId) assigneeIds.push(task.assigneeId);
    assigneeIds = assigneeIds.map(function (id) { return String(id || '').trim(); }).filter(Boolean);
    if (employeeId === UNASSIGNED_FILTER_VALUE) return !assigneeIds.length;
    return assigneeIds.indexOf(String(employeeId)) !== -1;
  }

  function getSelectedEmployeeName() {
    if (!selectedEmployeeId) return '';
    if (selectedEmployeeId === UNASSIGNED_FILTER_VALUE) return 'Ohne Mitarbeiter';
    return getEmployeeName(selectedEmployeeId);
  }

  function taskPassesWorkflowFilters(task) {
    if (!task) return true;
    if (selectedProjectId && String(task.projectId || '') !== selectedProjectId &&
        !(Array.isArray(task.projectIds) && task.projectIds.some(function (id) { return String(id) === selectedProjectId; }))) return false;
    if (selectedStatus && String(task.status || 'todo') !== selectedStatus) return false;
    return true;
  }

  function populateWorkflowFilterOptions() {
    var projectSelect = document.getElementById('cal-project-filter');
    var statusSelect = document.getElementById('cal-status-filter');
    if (projectSelect) {
      var projects = window.DataLayer && window.DataLayer.getProjects ? window.DataLayer.getProjects() || [] : [];
      projectSelect.innerHTML = '<option value="">Alle Projekte</option>' + projects.map(function (project) {
        return '<option value="' + escapeHtml(project.id) + '">' + escapeHtml(project.title || project.name || project.id) + '</option>';
      }).join('');
      if (!projects.some(function (project) { return String(project.id) === selectedProjectId; })) selectedProjectId = '';
      projectSelect.value = selectedProjectId;
    }
    if (statusSelect) statusSelect.value = selectedStatus;
    var rangeWrap = document.getElementById('cal-timeline-range-wrap');
    if (rangeWrap) rangeWrap.classList.toggle('hidden', currentCalendarMode !== CALENDAR_MODE_TIMELINE);
    [projectSelect, statusSelect].forEach(function (el) {
      var wrap = el && el.closest ? el.closest('.calendar-workflow-filter') : null;
      if (wrap) wrap.classList.toggle('hidden', !isWorkflowMode());
    });
  }

  function isWorkflowMode() {
    return currentCalendarMode === CALENDAR_MODE_ACTIVITY || currentCalendarMode === CALENDAR_MODE_TIMELINE;
  }

  function normalizeMode(value) {
    return value === CALENDAR_MODE_ACTIVITY || value === CALENDAR_MODE_TIMELINE ? value : CALENDAR_MODE_EVENTS;
  }

  function getTaskStatusLabel(status) {
    var labels = {
      backlog: 'Backlog',
      todo: 'Offen',
      'in-progress': 'In Bearbeitung',
      review: 'Review',
      done: 'Erledigt'
    };
    return labels[status] || (status || 'Unbekannt');
  }

  function filterEventsByEmployee(events) {
    if (!selectedEmployeeId) return events;
    return events.filter(function (evt) {
      return eventMatchesEmployeeFilter(evt, selectedEmployeeId);
    });
  }

  function normalizeEventType(type) {
    return EVENT_TYPE_ORDER.indexOf(type) !== -1 ? type : 'other';
  }

  function filterEventsByType(events) {
    if (!disabledTypeSet.size) return events;
    return events.filter(function (evt) {
      return !disabledTypeSet.has(normalizeEventType(evt.type || 'meeting'));
    });
  }

  function filterAppointmentEvents(events) {
    return events.filter(function (event) { return event.source !== 'github-commit'; });
  }

  function renderTypeLegend(monthEvents) {
    var legendEl = document.getElementById('calendar-type-legend');
    if (!legendEl) return;
    legendEl.innerHTML = '';

    if (isWorkflowMode()) {
      legendEl.classList.add('hidden');
      return;
    }
    legendEl.classList.remove('hidden');

    var counts = Object.create(null);
    monthEvents.forEach(function (evt) {
      var type = normalizeEventType(evt.type || 'meeting');
      counts[type] = (counts[type] || 0) + 1;
    });

    EVENT_TYPE_ORDER.forEach(function (type) {
      var meta = getEventTypeMeta(type);
      var isActive = !disabledTypeSet.has(type);
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'calendar-legend-chip' + (isActive ? ' active' : '');
      chip.style.setProperty('--legend-color', meta.color);
      chip.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      chip.title = isActive ? meta.label + ' ausblenden' : meta.label + ' einblenden';
      chip.innerHTML = '' +
        '<span class="material-symbols-rounded" aria-hidden="true">' + meta.icon + '</span>' +
        '<span>' + escapeHtml(meta.label) + '</span>' +
        '<span class="calendar-legend-count">' + (counts[type] || 0) + '</span>';
      chip.addEventListener('click', function () {
        if (disabledTypeSet.has(type)) disabledTypeSet.delete(type);
        else disabledTypeSet.add(type);
        renderCalendar(currentViewDate);
      });
      legendEl.appendChild(chip);
    });

    if (disabledTypeSet.size) {
      var reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'calendar-legend-reset';
      reset.textContent = 'Alle Typen anzeigen';
      reset.addEventListener('click', function () {
        disabledTypeSet.clear();
        renderCalendar(currentViewDate);
      });
      legendEl.appendChild(reset);
    }
  }

  // Dringlichkeit offener Einladungen: 0 (>= 7 Tage entfernt) bis 1 (jetzt/überfällig).
  // Steuert Tempo/Ausschlag der Aufmerksamkeits-Animationen via CSS-Variable.
  function applyInviteUrgency(panel, events) {
    if (!panel) return;
    var hasPending = !!(events && events.length);
    panel.classList.toggle('has-pending', hasPending);
    if (!hasPending) {
      panel.style.removeProperty('--invite-urgency');
      panel.classList.remove('invite-urgency-high');
      return;
    }
    var now = Date.now();
    var minHours = Infinity;
    events.forEach(function (evt) {
      var dateKey = String(evt.date || evt.startDate || '');
      if (!dateKey) return;
      var start = new Date(dateKey + 'T' + (evt.startTime ? evt.startTime : '00:00') + ':00');
      if (isNaN(start.getTime())) return;
      var hours = (start.getTime() - now) / 3600000;
      if (hours < minHours) minHours = hours;
    });
    if (!isFinite(minHours)) minHours = 168;
    var urgency = Math.max(0, Math.min(1, 1 - minHours / 168));
    panel.style.setProperty('--invite-urgency', urgency.toFixed(3));
    panel.classList.toggle('invite-urgency-high', minHours <= 24);
  }

  function buildCalendarInviteRow(evt, status) {
    var dateKey = String(evt.date || evt.startDate || '');
    var when = getDisplayDate(dateKey) + (evt.startTime ? ', ' + evt.startTime + ' Uhr' : '');
    var typeMeta = getEventTypeMeta(normalizeEventType(evt.type || 'meeting'));
    var responses = getEventResponses(evt);
    var participants = getEventParticipants(evt);
    var html = '<div class="calendar-invite-row" style="--invite-color:' + typeMeta.color + '">' +
      '<button type="button" class="calendar-invite-info" data-invite-open="' + escapeHtml(evt.id) + '" aria-label="Termin öffnen: ' + escapeHtml(evt.title || 'Termin') + '">' +
      '<span class="calendar-invite-type" style="color:' + typeMeta.color + '"><span class="material-symbols-rounded" aria-hidden="true">' + typeMeta.icon + '</span>' + escapeHtml(typeMeta.label) + '</span>' +
      '<strong>' + escapeHtml(evt.title || 'Termin') + '</strong>' +
      '<span class="calendar-invite-date">' + escapeHtml(when + (evt.location ? ' · ' + evt.location : '')) + '</span></button>' +
      '<ul class="calendar-invite-participant-list" aria-label="Teilnehmer">' +
      participants.map(function (id) {
        var response = responses[id];
        var meta = getRsvpMeta(response.status);
        return '<li class="calendar-invite-participant-row">' +
          '<span class="calendar-participant-name">' + escapeHtml(getEmployeeName(id)) + '</span>' +
          '<span class="calendar-rsvp-badge calendar-rsvp-badge-' + response.status + '">' +
          '<span class="material-symbols-rounded" aria-hidden="true">' + meta.icon + '</span>' + escapeHtml(meta.label) +
          '</span></li>';
      }).join('') +
      '</ul><div class="calendar-invite-actions">';
    [['accepted', 'Zusagen'], ['tentative', 'Vielleicht'], ['declined', 'Absagen']].forEach(function (pair) {
      var rsvp = getRsvpMeta(pair[0]);
      html += '<button type="button" class="calendar-rsvp-btn calendar-rsvp-' + pair[0] + (status === pair[0] ? ' selected' : '') +
        '" data-invite-respond="' + pair[0] + '" data-invite-id="' + escapeHtml(evt.id) + '" title="' + pair[1] + '">' +
        '<span class="material-symbols-rounded" aria-hidden="true">' + rsvp.icon + '</span><span>' + pair[1] + '</span></button>';
    });
    return html + '</div></div>';
  }

  function renderPendingInvites() {
    var panel = document.getElementById('calendar-pending-invites');
    if (!panel) return;
    panel.innerHTML = '';

    var user = getCurrentUser();
    if (!user || isWorkflowMode()) {
      panel.classList.add('hidden');
      applyInviteUrgency(panel, []);
      return;
    }

    var todayKey = getISODate(new Date());
    var pendingEvents = [];
    getCalendarEvents().forEach(function (evt) {
      if (isEmployeeStatus(evt)) return false;
      var dateKey = String(evt.date || evt.startDate || '');
      if (!dateKey || dateKey < todayKey) return;
      if (getEventParticipants(evt).indexOf(String(user.id)) === -1) return;
      var response = getEventResponses(evt)[String(user.id)];
      var status = response && ['accepted', 'tentative', 'declined'].indexOf(response.status) !== -1
        ? response.status
        : 'pending';
      if (status === 'pending') pendingEvents.push({ evt: evt, status: status });
    });
    pendingEvents.sort(function (a, b) { return sortEvents(a.evt, b.evt); });

    if (!pendingEvents.length) {
      panel.classList.add('hidden');
      applyInviteUrgency(panel, []);
      return;
    }
    panel.classList.remove('hidden');
    applyInviteUrgency(panel, pendingEvents.map(function (item) { return item.evt; }));

    var html = '';
    if (pendingEvents.length) {
      html += '<div class="calendar-invites-heading"><span class="material-symbols-rounded" aria-hidden="true">mark_email_unread</span>' +
        '<strong>Offene Termineinladungen</strong><span class="calendar-invites-count">' + pendingEvents.length + '</span></div>' +
        '<div class="calendar-invites-list">' +
        pendingEvents.slice(0, 5).map(function (item) { return buildCalendarInviteRow(item.evt, item.status); }).join('') +
        (pendingEvents.length > 5 ? '<div class="calendar-invites-more">+' + (pendingEvents.length - 5) + ' weitere Einladung(en) in der Terminliste</div>' : '') +
        '</div>';
    }
    panel.innerHTML = html;
  }

  function getTaskHistoryEntries(task) {
    if (!task) return [];

    var history = Array.isArray(task.history) ? task.history.slice() : [];
    if (!history.length) {
      var createdAt = task.createdAt || '';
      var updatedAt = task.updatedAt || createdAt;
      if (createdAt) {
        history.push({
          type: 'created',
          at: createdAt,
          status: task.status || 'todo',
          progress: clampProgress(task.progress),
          assigneeId: task.assigneeId || ''
        });
      }
      if (updatedAt && updatedAt !== createdAt) {
        history.push({
          type: task.status === 'done' ? 'completed' : 'updated',
          at: updatedAt,
          status: task.status || 'todo',
          progress: clampProgress(task.progress),
          assigneeId: task.assigneeId || ''
        });
      }
    }

    var commitImport = task.githubCommitImport;
    var dailyDate = commitImport && commitImport.dailyTaskDate;
    var commits = commitImport && Array.isArray(commitImport.commits) ? commitImport.commits : [];
    if ((dailyDate || (commitImport && (commitImport.taskBranch || commitImport.multiDayCommits))) && commits.length) {
      var lastByDay = Object.create(null), assigneesByDay = Object.create(null);
      commits.forEach(function (commit) {
        if (!commit || !commit.calendarDate || (dailyDate && commit.calendarDate !== dailyDate) || !isFinite(Date.parse(commit.date))) return;
        var previous = lastByDay[commit.calendarDate];
        if (!previous || Date.parse(commit.date) > Date.parse(previous.date)) lastByDay[commit.calendarDate] = commit;
        if (!assigneesByDay[commit.calendarDate]) assigneesByDay[commit.calendarDate] = [];
        if (commit.employeeId && assigneesByDay[commit.calendarDate].indexOf(commit.employeeId) === -1) assigneesByDay[commit.calendarDate].push(commit.employeeId);
      });
      if (Object.keys(lastByDay).length) {
        history = history.filter(function (entry) { return entry.type !== 'created'; });
        Object.keys(lastByDay).forEach(function (date) {
          var lastCommit = lastByDay[date];
          history.push({
            type: 'github-commit', at: lastCommit.date, calendarDate: date,
            calendarTime: lastCommit.calendarTime, status: dailyDate ? 'done' : task.status, progress: dailyDate ? 100 : task.progress,
            assigneeId: task.assigneeId || '', assigneeIds: dailyDate ? null : assigneesByDay[date]
          });
        });
      }
    }

    return history
      .map(function (entry, index) {
        return {
          id: entry.id || (String(task.id || 'task') + '-hist-' + index),
          type: entry.type || 'updated',
          at: entry.at || '',
          calendarDate: entry.calendarDate || '',
          calendarTime: entry.calendarTime || '',
          status: entry.status || task.status || 'todo',
          progress: clampProgress(typeof entry.progress === 'number' ? entry.progress : task.progress),
          assigneeId: typeof entry.assigneeId === 'string' ? entry.assigneeId : (task.assigneeId || ''),
          assigneeIds: Array.isArray(entry.assigneeIds) ? entry.assigneeIds.slice() : null
        };
      })
      .filter(function (entry) {
        return !!getDateKeyFromValue(entry.at);
      })
      .sort(function (a, b) {
        return String(a.at || '').localeCompare(String(b.at || ''));
      });
  }

  function buildTaskActivityEntries() {
    var latestByTaskDay = Object.create(null);
    var sequence = 0;

    getTasks().forEach(function (task) {
      if (!taskPassesWorkflowFilters(task)) return;
      var previousProgress = 0;
      var dayStartProgressByDate = Object.create(null);
      var historyEntries = getTaskHistoryEntries(task);

      historyEntries.forEach(function (entry, index) {
        var dateKey = entry.calendarDate || getDateKeyFromValue(entry.at);
        if (!dateKey) return;
        var entryProgress = clampProgress(entry.progress);
        if (dayStartProgressByDate[dateKey] === undefined) {
          dayStartProgressByDate[dateKey] = previousProgress;
        }
        var dayProgressGain = entry.type === 'github-commit' ? 0 : Math.max(0, entryProgress - dayStartProgressByDate[dateKey]);
        var dayGainSharePercent = entryProgress > 0
          ? Math.min(100, Math.round((dayProgressGain / entryProgress) * 100))
          : 0;

        var activity = {
          id: String(task.id || 'task') + '-activity-' + index + '-' + dateKey,
          taskId: task.id,
          taskTitle: task.title || 'Aufgabe',
          date: dateKey,
          type: entry.type || 'updated',
          status: entry.status || task.status || 'todo',
          progress: entryProgress,
          dayStartProgress: entry.type === 'github-commit' ? entryProgress : dayStartProgressByDate[dateKey],
          dayProgressGain: dayProgressGain,
          dayGainSharePercent: dayGainSharePercent,
          assigneeId: entry.assigneeId,
          assigneeIds: Array.isArray(entry.assigneeIds) ? entry.assigneeIds.slice()
            : (entry.type === 'github-commit' && Array.isArray(task.assigneeIds) && task.assigneeIds.length
              ? task.assigneeIds.slice() : (entry.assigneeId ? [entry.assigneeId] : [])),
          projectId: task.projectId || null,
          updatedAt: entry.at || '',
          calendarTime: entry.calendarTime || '',
          _timestamp: getSortableTimestamp(entry.at),
          _sequence: sequence++
        };

        if (taskMatchesEmployeeFilter(activity, selectedEmployeeId)) {
          var taskKey = String(task.id || (task.title || 'Aufgabe'));
          var groupKey = dateKey + '::' + taskKey;
          var existing = latestByTaskDay[groupKey];
          if (!existing || activity._timestamp > existing._timestamp || (activity._timestamp === existing._timestamp && activity._sequence > existing._sequence)) {
            latestByTaskDay[groupKey] = activity;
          }
        }

        previousProgress = entryProgress;
      });

      (Array.isArray(task.completionEvents) ? task.completionEvents : []).forEach(function (event) {
        if (!event || event.kind !== 'task') return;
        var dateKey = getDateKeyFromValue(event.at);
        if (!dateKey || getSortableTimestamp(event.at) < 0) return;
        var ids = Array.isArray(event.assigneeIds) ? event.assigneeIds.map(String).filter(Boolean) : [];
        if (!ids.length) ids = (Array.isArray(task.assigneeIds) ? task.assigneeIds : []).concat(task.assigneeId || []).map(String).filter(Boolean);
        var groupKey = dateKey + '::' + String(task.id || (task.title || 'Aufgabe'));
        var existing = latestByTaskDay[groupKey];
        var historicalEntry = historyEntries.find(function (entry) {
          return entry.status === 'done' && getSortableTimestamp(entry.at) === getSortableTimestamp(event.at);
        });
        var recordedProgress = historicalEntry ? historicalEntry.progress : null;
        var activity = {
          id: String(task.id || 'task') + '-completion-' + String(event.id || event.at),
          taskId: task.id, taskTitle: task.title || 'Aufgabe', date: dateKey, type: 'completed',
          completionRecord: true,
          status: 'done', progress: recordedProgress, dayStartProgress: recordedProgress, dayProgressGain: 0, dayGainSharePercent: 0,
          assigneeId: ids[0] || '', assigneeIds: ids, projectId: task.projectId || null,
          updatedAt: event.at, calendarTime: '', _timestamp: getSortableTimestamp(event.at), _sequence: sequence++
        };
        if (!taskMatchesEmployeeFilter(activity, selectedEmployeeId)) return;
        if (existing && (existing.type === 'completed' || existing.type === 'github-commit') &&
            ids.every(function (id) { return existing.assigneeIds.indexOf(id) !== -1; })) return;
        var completionKey = groupKey + '::completion';
        var prior = latestByTaskDay[completionKey];
        if (prior) {
          ids.forEach(function (id) { if (prior.assigneeIds.indexOf(id) === -1) prior.assigneeIds.push(id); });
          if (activity._timestamp > prior._timestamp) {
            prior.updatedAt = activity.updatedAt;
            prior._timestamp = activity._timestamp;
            prior.progress = activity.progress;
            prior.dayStartProgress = activity.dayStartProgress;
          }
        } else {
          latestByTaskDay[completionKey] = activity;
        }
      });
    });

    var entries = Object.keys(latestByTaskDay).map(function (key) {
      return latestByTaskDay[key];
    });

    entries.sort(function (a, b) {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      if (a._timestamp !== b._timestamp) return a._timestamp - b._timestamp;
      if (a.updatedAt !== b.updatedAt) return String(a.updatedAt || '').localeCompare(String(b.updatedAt || ''));
      return String(a.taskTitle || '').localeCompare(String(b.taskTitle || ''));
    });

    entries.forEach(function (entry) {
      delete entry._timestamp;
      delete entry._sequence;
    });

    return entries;
  }

  function populateEmployeeFilterOptions() {
    var select = document.getElementById('cal-employee-filter');
    if (!select) return;

    var before = selectedEmployeeId || select.value || '';
    var employees = getEmployees();
    var options = ['<option value="">Alle Mitarbeiter</option>', '<option value="' + UNASSIGNED_FILTER_VALUE + '">Ohne Mitarbeiter</option>'];

    employees.forEach(function (emp) {
      options.push('<option value="' + escapeHtml(emp.id) + '">' + escapeHtml(emp.name || emp.title || emp.id) + '</option>');
    });

    select.innerHTML = options.join('');
    if (before === UNASSIGNED_FILTER_VALUE) {
      select.value = UNASSIGNED_FILTER_VALUE;
    } else if (before && employees.some(function (emp) { return String(emp.id) === String(before); })) {
      select.value = String(before);
    }

    selectedEmployeeId = select.value || '';
  }

  function updateChipTooltip(chip, titleNode, fullTitle) {
    if (!chip || !titleNode || !fullTitle) return;
    var isOverflowing = titleNode.scrollWidth > titleNode.clientWidth;
    if (isOverflowing) {
      chip.dataset.tooltip = fullTitle;
      chip.setAttribute('title', fullTitle);
    } else {
      chip.removeAttribute('data-tooltip');
      chip.removeAttribute('title');
    }
  }

  function createDayEventChip(evt) {
    var chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'calendar-event-chip';
    if (evt.source === 'start-plan') chip.classList.add('calendar-event-chip-draft');
    chip.dataset.id = evt.id;
    chip.dataset.type = normalizeEventType(evt.type || 'meeting');

    var meta = getEventTypeMeta(chip.dataset.type);

    var headEl = document.createElement('span');
    headEl.className = 'calendar-event-chip-head';

    var iconEl = document.createElement('span');
    iconEl.className = 'material-symbols-rounded calendar-event-chip-icon';
    iconEl.setAttribute('aria-hidden', 'true');
    iconEl.textContent = meta.icon;
    iconEl.style.color = meta.color;

    var titleEl = document.createElement('strong');
    titleEl.className = 'calendar-event-chip-title';
    titleEl.textContent = evt.title || 'Termin';

    headEl.appendChild(iconEl);
    headEl.appendChild(titleEl);

    var metaEl = document.createElement('span');
    metaEl.className = 'calendar-event-chip-meta';
    var statusNames = isEmployeeStatus(evt) ? getEventParticipants(evt).map(getEmployeeName).join(', ') : '';
    metaEl.textContent = evt.source === 'start-plan' ? 'Startvorlage · ' + evt.projectTitle : statusNames || (evt.allDay ? 'Ganztag' : ((evt.startTime ? evt.startTime : '') + (evt.endTime ? (' - ' + evt.endTime) : '')));

    chip.appendChild(headEl);
    chip.appendChild(metaEl);

    var summary = getRsvpSummary(evt);
    if (summary.total > 0 && !isEmployeeStatus(evt) && evt.source !== 'start-plan') {
      var rsvpEl = document.createElement('span');
      rsvpEl.className = 'calendar-event-chip-rsvp';
      if (summary.accepted === summary.total) rsvpEl.classList.add('all-accepted');
      else if (summary.declined === summary.total) rsvpEl.classList.add('all-declined');
      rsvpEl.innerHTML = '<span class="material-symbols-rounded" aria-hidden="true">how_to_reg</span>' +
        escapeHtml(summary.accepted + '/' + summary.total + ' bestaetigt');
      chip.appendChild(rsvpEl);
    }

    chip.addEventListener('click', function (e) {
      e.stopPropagation();
      if (evt.source === 'start-plan') openStartPlanProject(evt.projectId);
      else openEventDetailsModal(evt.id);
    });

    requestAnimationFrame(function () {
      updateChipTooltip(chip, titleEl, evt.title || 'Termin');
    });

    return chip;
  }

  function getCommitEventDates() {
    var commitDates = Object.create(null);
    getTasks().forEach(function (task) {
      var commits = task.githubCommitImport && task.githubCommitImport.commits;
      if (!Array.isArray(commits)) return;
      commits.forEach(function (commit) {
        if (commit && commit.sha) commitDates['task-' + task.id + '-github-commit-' + commit.sha] = Date.parse(commit.date);
      });
    });
    return commitDates;
  }

  function groupCommitEvents(events, commitDates) {
    var groups = Object.create(null);
    var items = [];
    commitDates = commitDates || getCommitEventDates();
    events.forEach(function (event) {
      if (event.source !== 'github-commit') {
        items.push(event);
        return;
      }
      var key = String(event.projectId || '');
      if (!groups[key]) {
        groups[key] = { commitGroup: true, projectId: event.projectId || null, events: [] };
        items.push(groups[key]);
      }
      groups[key].events.push(event);
    });

    Object.keys(groups).forEach(function (key) {
      groups[key].events.sort(function (a, b) {
        var dateA = String(a.date || a.startDate || '') + 'T' + String(a.startTime || '');
        var dateB = String(b.date || b.startDate || '') + 'T' + String(b.startTime || '');
        if (dateA !== dateB) return dateB.localeCompare(dateA);
        var timeA = commitDates[a.id], timeB = commitDates[b.id];
        if (isFinite(timeA) && isFinite(timeB) && timeA !== timeB) return timeB - timeA;
        if (isFinite(timeA) !== isFinite(timeB)) return isFinite(timeA) ? -1 : 1;
        return String(a.id || '').localeCompare(String(b.id || ''));
      });
    });
    return items;
  }

  function createProjectBadge(projectId) {
    var badge = document.createElement('span');
    badge.className = 'calendar-activity-project';
    var label = getProjectLabel(projectId, 'Unbekanntes Projekt') || 'Ohne Projekt';
    var text = projectId ? 'Projekt: ' + label : label;
    badge.title = text;
    var icon = document.createElement('span');
    icon.className = 'material-symbols-rounded';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = 'folder';
    var name = document.createElement('span');
    name.textContent = text;
    badge.appendChild(icon);
    badge.appendChild(name);
    return badge;
  }

  function createCommitGroup(group, compact, activityMode) {
    var container = document.createElement('section');
    container.className = 'calendar-commit-group' + (compact ? ' calendar-commit-group--compact' : '');
    container.addEventListener('click', function (event) { event.stopPropagation(); });
    container.addEventListener('dblclick', function (event) { event.stopPropagation(); });

    var heading = document.createElement('div');
    heading.className = 'calendar-commit-group-heading';
    heading.appendChild(createProjectBadge(group.projectId));
    var count = document.createElement('span');
    count.className = 'calendar-commit-group-count';
    count.textContent = group.events.length + (group.events.length === 1 ? ' Commit' : ' Commits');
    heading.appendChild(count);
    container.appendChild(heading);

    function appendCommit(parent, event) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'calendar-commit-item';
      var title = document.createElement('span');
      title.className = 'calendar-commit-item-title';
      title.textContent = String(event.title || 'GitHub-Commit').replace(/^GitHub-Commit:\s*/, '');
      button.appendChild(title);
      var meta = document.createElement('span');
      meta.className = 'calendar-commit-item-meta';
      var parts = [];
      if (!compact) parts.push(getDisplayDate(event.date || event.startDate));
      if (event.startTime) parts.push(event.startTime);
      var employee = event.commitEmployeeId ? getEmployeeName(event.commitEmployeeId) : 'Nicht zugewiesen';
      if (!compact) parts.push(employee);
      meta.textContent = parts.filter(Boolean).join(' · ');
      button.title = [title.textContent, getDisplayDate(event.date || event.startDate), event.startTime, employee].filter(Boolean).join(' · ');
      button.setAttribute('aria-label', button.title);
      button.appendChild(meta);
      if (activityMode) {
        if (event.taskId) button.dataset.taskId = String(event.taskId);
        if (event.taskId) button.dataset.flowDate = String(event.date || event.startDate || '');
        button.flowInfo = {
          title: title.textContent, type: 'Commit', date: String(event.date || event.startDate || ''),
          time: event.startTime || '', employee: employee, progress: null, eventId: event.id
        };
        bindWorkflowHighlight(button, event.taskId, group.projectId);
      }
      button.addEventListener('click', function (e) {
        e.stopPropagation();
        openEventDetailsModal(event.id);
      });
      parent.appendChild(button);
    }

    group.events.slice(0, 3).forEach(function (event) { appendCommit(container, event); });
    if (group.events.length > 3) {
      var details = document.createElement('details');
      details.className = 'calendar-commit-more';
      var summary = document.createElement('summary');
      summary.textContent = compact ? '+' + (group.events.length - 3) + ' weitere' : (group.events.length - 3) + ' weitere Commits anzeigen';
      details.appendChild(summary);
      group.events.slice(3).forEach(function (event) { appendCommit(details, event); });
      container.appendChild(details);
    }
    if (activityMode && !compact) {
      var note = document.createElement('div');
      note.className = 'calendar-activity-progress-row calendar-activity-progress-row-sub';
      note.textContent = 'Rueckwirkende Dokumentation; keine Arbeitsdauer erfasst.';
      container.appendChild(note);
    }
    return container;
  }

  function createDayActivityChip(activity, spans, dateKey) {
    var chip = document.createElement('div');
    var meta = getActivityTypeMeta(activity.type);
    var assigneeIds = Array.isArray(activity.assigneeIds) && activity.assigneeIds.length ? activity.assigneeIds : (activity.assigneeId ? [activity.assigneeId] : []);
    var assigneeName = assigneeIds.length ? assigneeIds.map(getEmployeeName).join(', ') : 'Nicht zugewiesen';
    var projectLabel = getProjectLabel(activity.projectId, 'Unbekanntes Projekt') || 'Ohne Projekt';
    var workplace = assigneeIds.length === 1 ? getEmployeeWorkplace(assigneeIds[0]) : '';
    var metaParts = [meta.label, getTaskStatusLabel(activity.status), assigneeName];
    if (workplace) metaParts.push(workplace);
    if (activity.calendarTime || activity.updatedAt) metaParts.push(activity.calendarTime || getDisplayTime(activity.updatedAt));
    var hasProgress = typeof activity.progress === 'number' && isFinite(activity.progress);
    if (hasProgress) metaParts.push(activity.progress + '%');
    var totalProgress = clampProgress(activity.progress);
    var dayStart = clampProgress(activity.dayStartProgress);
    var dayGain = Math.max(0, totalProgress - dayStart);

    chip.className = 'calendar-event-chip calendar-activity-chip';
    chip.dataset.type = activity.type || 'updated';

    var titleEl = document.createElement('strong');
    titleEl.className = 'calendar-event-chip-title';
    titleEl.textContent = activity.taskTitle || 'Aufgabe';

    var projectText = activity.projectId ? 'Projekt: ' + projectLabel : projectLabel;
    var projectEl = createProjectBadge(activity.projectId);
    var task = getTasks().find(function (item) { return String(item.id) === String(activity.taskId); });

    var metaEl = document.createElement('span');
    metaEl.className = 'calendar-event-chip-meta';
    metaEl.textContent = metaParts.join(' • ');
    metaEl.style.color = meta.color;

    var gainEl = document.createElement('span');
    gainEl.className = 'calendar-event-chip-gain';
    gainEl.innerHTML = !hasProgress ? '<span>Fortschritt nicht dokumentiert</span>' : activity.type === 'github-commit'
      ? '<span>Rueckwirkende Dokumentation</span>'
      : activity.completionRecord ? '<span>Gesamt ' + escapeHtml(String(totalProgress)) + '%</span>'
      : '<span>Gesamt ' + escapeHtml(String(totalProgress)) + '%</span><span class="calendar-progress-today">Plus +' + escapeHtml(String(dayGain)) + '%</span>';

    var growthBar = document.createElement('span');
    growthBar.className = 'calendar-activity-growth-bar calendar-activity-growth-bar-mini';

    var totalFill = document.createElement('span');
    totalFill.className = 'calendar-activity-growth-total';
    totalFill.style.width = totalProgress + '%';

    growthBar.appendChild(totalFill);

    chip.appendChild(projectEl);
    chip.appendChild(titleEl);
    chip.appendChild(metaEl);
    chip.appendChild(gainEl);
    if (hasProgress) chip.appendChild(growthBar);

    chip.dataset.taskId = String(activity.taskId || '');
    chip.dataset.flowDate = dateKey || activity.date;
    chip.flowInfo = {
      title: activity.taskTitle || 'Aufgabe', type: meta.label,
      date: chip.dataset.flowDate, time: activity.calendarTime || getDisplayTime(activity.updatedAt),
      employee: assigneeName, status: getTaskStatusLabel(activity.status),
      progress: hasProgress && activity.type !== 'github-commit' ? totalProgress : null
    };
    chip.style.setProperty('--flow-color', getGraphProjectColor(activity.projectId));
    chip.tabIndex = 0;
    chip.setAttribute('role', 'button');
    var span = spans && spans[String(activity.taskId || '')];
    if (span && span.dates.length > 1) {
      var pos = span.dates.indexOf(dateKey || activity.date);
      var isFirst = (dateKey || activity.date) === span.first;
      var isLast = (dateKey || activity.date) === span.last;
      chip.classList.add('calendar-span-chip', isFirst ? 'span-start' : (isLast ? 'span-end' : 'span-mid'));
      chip.appendChild(createSpanIndicator(span, dateKey || activity.date, isFirst, isLast));
    }
    chip.addEventListener('click', function (e) { e.stopPropagation(); openTaskFlowModal(activity.taskId, activity.date); });
    chip.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTaskFlowModal(activity.taskId, activity.date); }
    });
    bindWorkflowHighlight(chip, activity.taskId, activity.projectId);

    var extras = [];
    if (task) {
      if (task.blocked || task.dependencyBlocked) extras.push('Blockiert' + (task.blockedReason || task.dependencyBlockReason ? ': ' + (task.blockedReason || task.dependencyBlockReason) : ''));
      if (task.priority === 'high' || task.priority === 'blocker') extras.push(task.priority === 'blocker' ? 'Prioritaet: Blocker' : 'Prioritaet: Hoch');
      if (Array.isArray(task.subtasks) && task.subtasks.length) {
        extras.push(task.subtasks.filter(function (st) { return st && (st.done || st.completed); }).length + '/' + task.subtasks.length + ' Teilaufgaben');
      }
      var otherProjects = Array.isArray(task.projectIds) ? task.projectIds.filter(function (id) { return String(id) !== String(activity.projectId || ''); }) : [];
      if (otherProjects.length) extras.push('Weitere Projekte: ' + otherProjects.map(function (id) { return getProjectLabel(id, 'Unbekanntes Projekt'); }).join(', '));
    }
    if (extras.length) {
      var extraEl = document.createElement('span');
      extraEl.className = 'calendar-flow-card-extra';
      extraEl.textContent = extras.join(' · ');
      chip.appendChild(extraEl);
    }
    var tooltip = projectText + ' | ' + (activity.taskTitle || 'Aufgabe') + ' | ' + metaParts.join(' | ') +
      (!hasProgress ? ' | Fortschritt nicht dokumentiert' : (activity.type === 'github-commit' ? ' | Rueckwirkende Dokumentation' : ' | Gesamt ' + totalProgress + '%' + (activity.completionRecord ? '' : ' | Plus +' + dayGain + '%'))) +
      (extras.length ? ' | ' + extras.join(' | ') : '');
    chip.title = tooltip;
    chip.setAttribute('aria-label', tooltip + ' | Aufgabenverlauf oeffnen');

    return chip;
  }

  function updateOverflowToggleButton(overflownDaysCount) {
    var toggleBtn = document.getElementById('cal-toggle-overflow-days');
    if (!toggleBtn) return;

    if (!overflownDaysCount) {
      toggleBtn.disabled = true;
      toggleBtn.setAttribute('aria-expanded', 'false');
      toggleBtn.textContent = 'Keine Tage mit >3 Eintraegen';
      return;
    }

    toggleBtn.disabled = false;
    toggleBtn.setAttribute('aria-expanded', expandAllOverflowDays ? 'true' : 'false');
    toggleBtn.textContent = expandAllOverflowDays ? 'Alle Tage zuklappen' : 'Alle Tage aufklappen';
  }

  function toggleDayExpansion(dateKey, shouldExpand) {
    if (!dateKey) return;
    if (shouldExpand) expandedDaySet.add(dateKey);
    else expandedDaySet.delete(dateKey);
  }

  function createOverflowMoreButton(dateKey, hiddenCount) {
    var more = document.createElement('button');
    more.type = 'button';
    more.className = 'calendar-event-more';
    more.textContent = '+' + hiddenCount + ' mehr anzeigen';
    more.addEventListener('click', function (e) {
      e.stopPropagation();
      toggleDayExpansion(dateKey, true);
      renderCalendar(currentViewDate);
    });
    return more;
  }

  function createExpandToggleButton(dateKey, isExpanded) {
    var toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'calendar-day-expand-toggle';
    toggleBtn.textContent = isExpanded ? '▴' : '▾';
    toggleBtn.setAttribute('aria-label', isExpanded ? 'Tageskachel zuklappen' : 'Tageskachel aufklappen');
    toggleBtn.setAttribute('title', isExpanded ? 'Tageskachel zuklappen' : 'Tageskachel aufklappen');
    toggleBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      toggleDayExpansion(dateKey, !isExpanded);
      renderCalendar(currentViewDate);
    });
    return toggleBtn;
  }

  function updateCalendarControlState() {
    var exportBtn = document.getElementById('cal-export-ics');
    var addBtn = document.getElementById('cal-add-event');
    var viewModeSelect = document.getElementById('cal-view-mode');
    var isActivityMode = isWorkflowMode();
    var auth = getAuthManager();
    var canCreate = !auth || typeof auth.canCreateCalendarEvent !== 'function' || auth.canCreateCalendarEvent();

    if (viewModeSelect) viewModeSelect.value = currentCalendarMode;
    var planToggle = document.getElementById('cal-show-start-plans');
    var planWrap = document.getElementById('cal-start-plan-project-wrap');
    if (planToggle) { planToggle.disabled = isActivityMode; planToggle.checked = showStartPlans; }
    if (planWrap) planWrap.classList.toggle('hidden', isActivityMode || !showStartPlans);
    if (showStartPlans && !isActivityMode) populateStartPlanProjectFilter();
    var planConflicts = document.getElementById('calendar-start-plan-conflicts');
    if (planConflicts && (isActivityMode || !showStartPlans)) planConflicts.classList.add('hidden');

    if (exportBtn) {
      exportBtn.disabled = isActivityMode;
      exportBtn.title = isActivityMode ? 'iCal Export ist nur in der Terminansicht verfuegbar.' : 'Kalender als iCal exportieren';
    }

    if (addBtn) {
      addBtn.disabled = isActivityMode || !canCreate;
      addBtn.title = !canCreate
        ? 'Gastnutzer koennen keine Termine anlegen.'
        : (isActivityMode ? 'Im Arbeitsfluss koennen keine Termine angelegt werden.' : 'Neuen Termin anlegen');
    }
  }

  function buildEventDetailsHtml(evt) {
    var auth = getAuthManager();
    var isTaskEvent = evt.source === 'task';
    var task = isTaskEvent ? getCalendarTask(evt) : null;
    var canEdit = !isTaskEvent && evt.source !== 'github-commit' && (!auth || typeof auth.canEditCalendarEvent !== 'function' || auth.canEditCalendarEvent(evt));
    var meta = getEventTypeMeta(normalizeEventType(evt.type || 'meeting'));
    var projectLabel = getProjectLabel(evt.projectId);
    var responses = getEventResponses(evt);
    var summary = getRsvpSummary(evt);
    var user = getCurrentUser();
    var userIsParticipant = !!(user && getEventParticipants(evt).indexOf(String(user.id)) !== -1);
    var userResponse = userIsParticipant ? responses[String(user.id)] : null;
    var organizerName = evt.createdByEmployeeId ? getEmployeeName(evt.createdByEmployeeId) : '';

    var rows = [];
    rows.push('<div class="calendar-detail-item"><span class="calendar-detail-label">Datum</span><span class="calendar-detail-value">' + escapeHtml(eventDateLabel(evt)) + '</span></div>');
    rows.push('<div class="calendar-detail-item"><span class="calendar-detail-label">Zeit</span><span class="calendar-detail-value">' + escapeHtml(evt.allDay ? 'Ganztag' : ((evt.startTime || '') + (evt.endTime ? (' - ' + evt.endTime) : '') || 'Ganztag')) + '</span></div>');
    rows.push('<div class="calendar-detail-item"><span class="calendar-detail-label">Typ</span><span class="calendar-detail-value">' + escapeHtml(meta.label) + '</span></div>');
    rows.push('<div class="calendar-detail-item"><span class="calendar-detail-label">Ort</span><span class="calendar-detail-value">' + escapeHtml(evt.location || 'Nicht angegeben') + '</span></div>');
    rows.push('<div class="calendar-detail-item"><span class="calendar-detail-label">Projekt</span><span class="calendar-detail-value">' + escapeHtml(projectLabel || 'Kein Projekt') + '</span></div>');
    if (evt.source === 'github-commit') {
      rows.push('<div class="calendar-detail-item"><span class="calendar-detail-label">Mitarbeiter</span><span class="calendar-detail-value">' + escapeHtml(evt.commitEmployeeId ? getEmployeeName(evt.commitEmployeeId) : 'Nicht zugewiesen') + '</span></div>');
    }
    rows.push('<div class="calendar-detail-item"><span class="calendar-detail-label">Organisator</span><span class="calendar-detail-value">' + escapeHtml(organizerName || 'Nicht angegeben') + '</span></div>');

    var participantIds = getEventParticipants(evt);
    var participantsBlock;
    if (isEmployeeStatus(evt)) {
      participantsBlock = '<div class="calendar-detail-participants"><h3>Mitarbeiter</h3><p>' + escapeHtml(participantIds.map(getEmployeeName).join(', ') || 'Nicht zugewiesen') + '</p></div>';
    } else if (participantIds.length) {
      var participantItems = participantIds.map(function (id) {
        var response = responses[id];
        var rsvpMeta = getRsvpMeta(response.status);
        var respondedHint = response.respondedAt ? ' title="Geantwortet am ' + escapeHtml(getDisplayDate(getISODate(response.respondedAt)) + ' ' + getDisplayTime(response.respondedAt)) + '"' : '';
        return '<li class="calendar-participant-row">' +
          '<span class="calendar-participant-name">' + escapeHtml(getEmployeeName(id)) + '</span>' +
          '<span class="calendar-rsvp-badge calendar-rsvp-badge-' + response.status + '"' + respondedHint + '>' +
          '<span class="material-symbols-rounded" aria-hidden="true">' + rsvpMeta.icon + '</span>' + escapeHtml(rsvpMeta.label) +
          '</span>' +
          '</li>';
      }).join('');

      var summaryBar = '' +
        '<div class="calendar-rsvp-summary" role="status">' +
        '<div class="calendar-rsvp-summary-bar" aria-hidden="true">' +
        (summary.total ? '<span class="calendar-rsvp-fill-accepted" style="width:' + Math.round((summary.accepted / summary.total) * 100) + '%"></span>' +
          '<span class="calendar-rsvp-fill-tentative" style="width:' + Math.round((summary.tentative / summary.total) * 100) + '%"></span>' +
          '<span class="calendar-rsvp-fill-declined" style="width:' + Math.round((summary.declined / summary.total) * 100) + '%"></span>' : '') +
        '</div>' +
        '<div class="calendar-rsvp-summary-counts">' +
        '<span class="calendar-rsvp-count-accepted">' + summary.accepted + ' Zusagen</span>' +
        '<span class="calendar-rsvp-count-tentative">' + summary.tentative + ' Vielleicht</span>' +
        '<span class="calendar-rsvp-count-declined">' + summary.declined + ' Absagen</span>' +
        '<span class="calendar-rsvp-count-pending">' + summary.pending + ' Ausstehend</span>' +
        '</div>' +
        '</div>';

      participantsBlock = '' +
        '<div class="calendar-detail-participants">' +
        '<h3>Teilnehmer (' + participantIds.length + ')</h3>' +
        summaryBar +
        '<ul class="calendar-participant-list">' + participantItems + '</ul>' +
        '</div>';
    } else {
      participantsBlock = '<div class="calendar-detail-participants calendar-detail-description-muted"><h3>Teilnehmer</h3><p>Keine Mitarbeiter zugewiesen.</p></div>';
    }

    var rsvpActionsBlock = '';
    if (userIsParticipant && !isEmployeeStatus(evt)) {
      var currentStatus = userResponse ? userResponse.status : 'pending';
      rsvpActionsBlock = '' +
        '<div class="calendar-detail-rsvp-actions">' +
        '<h3>Meine Teilnahme</h3>' +
        '<div class="calendar-rsvp-actions">' +
        '<button type="button" class="calendar-rsvp-btn calendar-rsvp-accepted' + (currentStatus === 'accepted' ? ' selected' : '') + '" data-rsvp="accepted"><span class="material-symbols-rounded" aria-hidden="true">check_circle</span><span>Zusagen</span></button>' +
        '<button type="button" class="calendar-rsvp-btn calendar-rsvp-tentative' + (currentStatus === 'tentative' ? ' selected' : '') + '" data-rsvp="tentative"><span class="material-symbols-rounded" aria-hidden="true">help</span><span>Vielleicht</span></button>' +
        '<button type="button" class="calendar-rsvp-btn calendar-rsvp-declined' + (currentStatus === 'declined' ? ' selected' : '') + '" data-rsvp="declined"><span class="material-symbols-rounded" aria-hidden="true">cancel</span><span>Absagen</span></button>' +
        '</div>' +
        '</div>';
    }

    var reminderButton = (!isEmployeeStatus(evt) && participantIds.length && summary.pending > 0 && canManageEventRsvp(evt))
      ? '<button type="button" class="btn btn-secondary" id="calendar-modal-remind"><span class="material-symbols-rounded" aria-hidden="true">notifications_active</span><span>Erinnerung senden</span></button>'
      : '';

    var videoconfBlock = '';
    if (evt.type === 'videoconference' && window.VideoConf) {
      var vcUser = getCurrentUser();
      var vcIsCreator = !!(vcUser && evt.createdByEmployeeId && String(vcUser.id) === String(evt.createdByEmployeeId));
      videoconfBlock = window.VideoConf.buildTopicsHtml(evt) + window.VideoConf.buildLinksHtml(evt, vcIsCreator);
    }

    var descriptionBlock = evt.description
      ? '<div class="calendar-detail-description"><h3>Beschreibung</h3><p>' + escapeHtml(evt.description) + '</p></div>'
      : '<div class="calendar-detail-description calendar-detail-description-muted"><h3>Beschreibung</h3><p>Keine Beschreibung hinterlegt.</p></div>';

    return '' +
      '<div class="calendar-detail-shell">' +
      '<div class="calendar-detail-hero" style="--detail-accent:' + meta.color + '">' +
      '<span class="calendar-event-tag" style="border-color:' + meta.color + ';color:' + meta.color + '"><span class="material-symbols-rounded" aria-hidden="true">' + meta.icon + '</span>' + escapeHtml(meta.label) + '</span>' +
      '<h2>' + escapeHtml(evt.title || 'Termin') + '</h2>' +
      '</div>' +
      '<div class="calendar-detail-grid">' + rows.join('') + '</div>' +
      videoconfBlock +
      participantsBlock +
      rsvpActionsBlock +
      descriptionBlock +
      (isTaskEvent ? '<p class="text-muted">Dieser Eintrag wird aus der Aufgabenplanung erzeugt. Beim Löschen wird die gesamte Aufgabe entfernt.</p>' : '') +
      (isTaskEvent && !task ? '<p class="text-muted">Die zugehörige Aufgabe wurde nicht gefunden.</p>' : '') +
      (isTaskEvent && task && !canDeleteCalendarTask(task) ? '<p class="text-muted">Keine Berechtigung zum Löschen dieser Aufgabe.</p>' : '') +
      '<div class="modal-actions">' +
      reminderButton +
      '<button type="button" class="btn btn-secondary" id="calendar-modal-close">Schliessen</button>' +
      (isTaskEvent ? '<button type="button" class="btn btn-danger" id="calendar-modal-delete-task"' + (canDeleteCalendarTask(task) ? '' : ' disabled') + '>Aufgabe löschen</button>' : '') +
      (canEdit ? '<button type="button" class="btn btn-primary" id="calendar-modal-edit">Bearbeiten</button>' : '') +
      '</div>' +
      '</div>';
  }

  function buildEventEditorHtml(event, defaultDate) {
    var auth = getAuthManager();
    var projects = window.DataLayer && window.DataLayer.getProjects ? window.DataLayer.getProjects() : [];
    if (auth && typeof auth.getVisibleProjects === 'function') projects = auth.getVisibleProjects(projects);
    var employees = getEmployees();
    var attendeeIds = event ? getEventParticipants(event) : [];
    var editing = !!(event && event.id);

    var projectOptions = projects.map(function (project) {
      var selected = event && String(event.projectId) === String(project.id) ? ' selected' : '';
      return '<option value="' + escapeHtml(project.id) + '"' + selected + '>' + escapeHtml(project.title || project.name || project.id) + '</option>';
    }).join('');

    var attendeeCheckboxes = employees.map(function (emp) {
      var id = String(emp.id);
      var checked = attendeeIds.indexOf(id) !== -1 ? ' checked' : '';
      var name = emp.name || emp.title || id;
      return '<label class="calendar-attendee-option">' +
        '<input type="checkbox" name="evt-attendee" value="' + escapeHtml(id) + '"' + checked + '>' +
        '<span class="calendar-attendee-avatar" aria-hidden="true">' + escapeHtml(String(name).trim().charAt(0).toUpperCase() || '?') + '</span>' +
        '<span class="calendar-attendee-name">' + escapeHtml(name) + '</span>' +
        '</label>';
    }).join('');

    var typeOptions = EVENT_TYPE_ORDER.map(function (type) {
      var meta = getEventTypeMeta(type);
      var isSelected = event ? normalizeEventType(event.type || 'meeting') === type : type === 'meeting';
      return '<option value="' + type + '"' + (isSelected ? ' selected' : '') + '>' + escapeHtml(meta.label) + '</option>';
    }).join('');

    return '' +
      '<h2>' + (editing ? 'Termin bearbeiten' : 'Neuer Termin') + '</h2>' +
      '<div class="calendar-modal-form">' +
      '<input type="hidden" id="evt-id" value="' + escapeHtml((event && event.id) || '') + '">' +
      '<input type="hidden" id="evt-created-at" value="' + escapeHtml((event && event.createdAt) || '') + '">' +
      '<div class="calendar-modal-grid">' +
      '<div class="form-group"><label for="evt-title">Titel *</label><input type="text" id="evt-title" value="' + escapeHtml((event && event.title) || '') + '" required></div>' +
      '<div class="form-group"><label for="evt-date">Beginn *</label><input type="date" id="evt-date" required value="' + escapeHtml((event && (event.date || event.startDate)) || defaultDate || '') + '"></div>' +
      '</div>' +
      '<div class="form-group"><label for="evt-end-date">Enddatum (einschliesslich, optional)</label><input type="date" id="evt-end-date" value="' + escapeHtml((event && event.endDate) || '') + '"><small class="text-muted">Mehrtägige Einträge sind ganztägig.</small></div>' +
      '<div class="calendar-modal-grid">' +
      '<div class="form-group"><label for="evt-start-time">Start</label><input type="time" id="evt-start-time" value="' + escapeHtml((event && event.startTime) || '') + '"></div>' +
      '<div class="form-group"><label for="evt-end-time">Ende</label><input type="time" id="evt-end-time" value="' + escapeHtml((event && event.endTime) || '') + '"></div>' +
      '</div>' +
      '<div class="calendar-modal-grid">' +
      '<div class="form-group"><label for="evt-type">Typ</label>' +
      '<select id="evt-type">' + typeOptions + '</select></div>' +
      '<div class="form-group" id="evt-project-group"><label for="evt-project">Projekt</label><select id="evt-project"><option value="">-- Kein Projekt --</option>' + projectOptions + '</select></div>' +
      '</div>' +
      '<div class="form-group" id="evt-location-group"><label for="evt-location">Ort</label><input type="text" id="evt-location" value="' + escapeHtml((event && event.location) || '') + '"></div>' +
      '<div class="form-group">' +
      '<label id="evt-attendee-label">Teilnehmer</label>' +
      '<div class="calendar-attendee-toolbar">' +
      '<button type="button" class="btn btn-secondary btn-compact" id="evt-attendees-project-team" title="Teammitglieder des gewaehlten Projekts auswaehlen"><span class="material-symbols-rounded" aria-hidden="true">diversity_3</span><span>Projektteam</span></button>' +
      '<button type="button" class="btn btn-secondary btn-compact" id="evt-attendees-all">Alle auswaehlen</button>' +
      '<button type="button" class="btn btn-secondary btn-compact" id="evt-attendees-none">Auswahl leeren</button>' +
      '<span class="calendar-attendee-selected-count" id="evt-attendee-count"></span>' +
      '</div>' +
      '<div class="calendar-attendee-list" id="evt-attendee-list">' + (attendeeCheckboxes || '<p class="text-muted">Keine Mitarbeiter angelegt.</p>') + '</div>' +
      '<small class="text-muted" id="evt-attendee-hint">Neue Teilnehmer erhalten den Status "Ausstehend" und koennen den Termin zu- oder absagen.</small>' +
      '</div>' +
      '<div id="evt-videoconf-wrap" class="hidden">' + (window.VideoConf ? window.VideoConf.buildEditorHtml(event) : '') + '</div>' +
      '<div class="form-group" id="evt-description-group"><label for="evt-description">Beschreibung</label><textarea id="evt-description" rows="3">' + escapeHtml((event && event.description) || '') + '</textarea></div>' +
      '<p class="text-muted hidden" id="evt-sick-notice">Krankmeldungen sind im gemeinsamen Kalender und dessen Daten für alle angemeldeten Nutzer sichtbar. Keine Diagnosen oder medizinischen Details eintragen.</p>' +
      '<div class="form-group"><label><input type="checkbox" id="evt-all-day"' + ((event && event.allDay) ? ' checked' : '') + '> Ganztagstermin</label></div>' +
      '<div class="modal-actions">' +
      (editing ? '<button type="button" class="btn btn-danger" id="calendar-delete-btn">Loeschen</button>' : '') +
      '<button type="button" class="btn btn-secondary" id="calendar-cancel-btn">Abbrechen</button>' +
      '<button type="button" class="btn btn-primary" id="calendar-save-btn">Speichern</button>' +
      '</div>' +
      '</div>';
  }

  function openEventDetailsModal(eventId) {
    var overlay = document.getElementById('modal-overlay');
    var content = document.getElementById('modal-content');
    if (!overlay || !content) return;

    var event = getCalendarEvents().find(function (evt) { return evt.id === eventId; });
    if (!event) return;

    content.innerHTML = buildEventDetailsHtml(event);
    overlay.classList.remove('hidden');
    setSharedModalClosePolicy({ preventAccidentalClose: false, owner: 'calendar-details' });

    var closeBtn = document.getElementById('calendar-modal-close');
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    if (window.VideoConf) window.VideoConf.bindCopyButtons(content);

    var editBtn = document.getElementById('calendar-modal-edit');
    if (editBtn) {
      editBtn.addEventListener('click', function () {
        openEventEditorModal(event.id);
      });
    }

    var deleteTaskBtn = document.getElementById('calendar-modal-delete-task');
    if (deleteTaskBtn) {
      deleteTaskBtn.addEventListener('click', function () {
        if (deleteCalendarTask(event)) closeModal();
      });
    }

    var remindBtn = document.getElementById('calendar-modal-remind');
    if (remindBtn) {
      remindBtn.addEventListener('click', function () {
        sendRsvpReminder(event.id);
      });
    }

    Array.prototype.forEach.call(content.querySelectorAll('.calendar-rsvp-actions .calendar-rsvp-btn'), function (btn) {
      btn.addEventListener('click', function () {
        var status = btn.getAttribute('data-rsvp');
        if (!status) return;
        if (respondToEvent(event.id, status)) {
          openEventDetailsModal(event.id);
        }
      });
    });
  }

  function openEventEditorModal(eventId, defaultDate, modalOptions) {
    var overlay = document.getElementById('modal-overlay');
    var content = document.getElementById('modal-content');
    if (!overlay || !content) return;

    var auth = getAuthManager();
    var event = eventId ? getCalendarEvents().find(function (evt) { return evt.id === eventId; }) : null;
    if (event && event.source === 'task') {
      alert('Dieser Eintrag wird aus der Aufgabenplanung erzeugt. Bitte die Aufgabe bearbeiten oder loeschen.');
      return;
    }
    if (event && event.source === 'github-commit') {
      alert('GitHub-Commit-Eintraege werden aus der Aufgabe erzeugt und koennen hier nicht bearbeitet werden.');
      return;
    }
    if (!event && auth && typeof auth.canCreateCalendarEvent === 'function' && !auth.canCreateCalendarEvent()) {
      alert('Gastnutzer koennen keine Termine anlegen.');
      return;
    }
    if (event && auth && typeof auth.canEditCalendarEvent === 'function' && !auth.canEditCalendarEvent(event)) {
      alert('Dieser Termin kann nur gelesen werden.');
      return;
    }
    content.innerHTML = buildEventEditorHtml(event, defaultDate);
    overlay.classList.remove('hidden');
    setSharedModalClosePolicy(modalOptions || { preventAccidentalClose: false, owner: 'calendar-editor' });

    var saveBtn = document.getElementById('calendar-save-btn');
    if (saveBtn) saveBtn.addEventListener('click', window.saveCalendarEvent);

    var cancelBtn = document.getElementById('calendar-cancel-btn');
    if (cancelBtn) cancelBtn.addEventListener('click', closeModal);

    var deleteBtn = document.getElementById('calendar-delete-btn');
    if (deleteBtn) deleteBtn.addEventListener('click', window.deleteCalendarEvent);

    setupAttendeePicker();
    setupEventEditor(event);

    var titleField = document.getElementById('evt-title');
    if (titleField && titleField.focus) titleField.focus();
  }

  function setupEventEditor(event) {
    var typeEl = document.getElementById('evt-type');
    var allDayEl = document.getElementById('evt-all-day');
    var titleEl = document.getElementById('evt-title');
    var label = document.getElementById('evt-attendee-label');
    var hint = document.getElementById('evt-attendee-hint');
    var notice = document.getElementById('evt-sick-notice');
    var descriptionGroup = document.getElementById('evt-description-group');
    var locationGroup = document.getElementById('evt-location-group');
    var projectGroup = document.getElementById('evt-project-group');
    var projectTeamButton = document.getElementById('evt-attendees-project-team');
    var videoconfWrap = document.getElementById('evt-videoconf-wrap');
    var startTime = document.getElementById('evt-start-time');
    var endTime = document.getElementById('evt-end-time');

    function updateTimeFields() {
      startTime.disabled = allDayEl.checked;
      endTime.disabled = allDayEl.checked;
    }

    function updateType() {
      var type = typeEl.value;
      var status = type === 'sick' || type === 'home-office' || (type === 'holiday' && (!event || event.type !== 'holiday' || event.employeeStatus === true));
      var sick = type === 'sick';
      label.textContent = status ? 'Betroffene Mitarbeiter *' : 'Teilnehmer';
      hint.textContent = status ? 'Mitarbeiter werden ohne Einladung oder Teilnahmebestaetigung eingetragen.' : 'Neue Teilnehmer erhalten den Status "Ausstehend" und koennen den Termin zu- oder absagen.';
      notice.classList.toggle('hidden', !sick);
      descriptionGroup.classList.toggle('hidden', sick);
      locationGroup.classList.toggle('hidden', sick);
      projectGroup.classList.toggle('hidden', sick);
      projectTeamButton.classList.toggle('hidden', sick);
      if (videoconfWrap) videoconfWrap.classList.toggle('hidden', type !== 'videoconference');
      titleEl.readOnly = sick;
      if (sick) titleEl.value = 'Krankmeldung';
    }

    typeEl.addEventListener('change', function () {
      if (typeEl.value === 'sick' || typeEl.value === 'holiday' || typeEl.value === 'home-office') {
        allDayEl.checked = true;
        if (!titleEl.value || titleEl.value === 'Krankmeldung') titleEl.value = getEventTypeMeta(typeEl.value).label;
        if (!event && !getAttendeeCheckboxes().some(function (cb) { return cb.checked; })) {
          var currentUser = getCurrentUser();
          var defaultId = selectedEmployeeId && selectedEmployeeId !== UNASSIGNED_FILTER_VALUE ? selectedEmployeeId : (currentUser && String(currentUser.id));
          getAttendeeCheckboxes().forEach(function (cb) { if (cb.value === defaultId) cb.checked = true; });
          updateAttendeeSelectedCount();
        }
      } else if (titleEl.value === 'Krankmeldung') {
        titleEl.value = '';
      }
      updateType();
      updateTimeFields();
    });
    allDayEl.addEventListener('change', updateTimeFields);
    updateType();
    updateTimeFields();
  }

  function getAttendeeCheckboxes() {
    var list = document.getElementById('evt-attendee-list');
    if (!list) return [];
    return Array.prototype.slice.call(list.querySelectorAll('input[name="evt-attendee"]'));
  }

  function updateAttendeeSelectedCount() {
    var countEl = document.getElementById('evt-attendee-count');
    if (!countEl) return;
    var selected = getAttendeeCheckboxes().filter(function (cb) { return cb.checked; }).length;
    countEl.textContent = selected ? selected + ' ausgewaehlt' : 'Keine Auswahl';
  }

  function setupAttendeePicker() {
    var checkboxes = getAttendeeCheckboxes();
    checkboxes.forEach(function (cb) {
      cb.addEventListener('change', updateAttendeeSelectedCount);
    });
    updateAttendeeSelectedCount();

    var allBtn = document.getElementById('evt-attendees-all');
    if (allBtn) {
      allBtn.addEventListener('click', function () {
        getAttendeeCheckboxes().forEach(function (cb) { cb.checked = true; });
        updateAttendeeSelectedCount();
      });
    }

    var noneBtn = document.getElementById('evt-attendees-none');
    if (noneBtn) {
      noneBtn.addEventListener('click', function () {
        getAttendeeCheckboxes().forEach(function (cb) { cb.checked = false; });
        updateAttendeeSelectedCount();
      });
    }

    var teamBtn = document.getElementById('evt-attendees-project-team');
    if (teamBtn) {
      teamBtn.addEventListener('click', function () {
        var projectEl = document.getElementById('evt-project');
        var projectId = projectEl ? projectEl.value : '';
        if (!projectId) {
          alert('Bitte zuerst ein Projekt auswaehlen, um dessen Team zu uebernehmen.');
          return;
        }
        var project = window.DataLayer && window.DataLayer.getProjectById ? window.DataLayer.getProjectById(projectId) : null;
        var teamIds = project && Array.isArray(project.teamMembers)
          ? project.teamMembers.map(function (member) { return String(member && member.employeeId || ''); }).filter(Boolean)
          : [];
        if (!teamIds.length) {
          alert('Das gewaehlte Projekt hat keine Teammitglieder.');
          return;
        }
        getAttendeeCheckboxes().forEach(function (cb) {
          if (teamIds.indexOf(String(cb.value)) !== -1) cb.checked = true;
        });
        updateAttendeeSelectedCount();
      });
    }
  }

  function setSharedModalClosePolicy(options) {
    var overlay = document.getElementById('modal-overlay');
    var content = document.getElementById('modal-content');
    if (!overlay || !content) return;

    var owner = options && options.owner ? String(options.owner) : 'calendar';
    var prevent = !!(options && options.preventAccidentalClose);

    content.setAttribute('data-modal-owner', owner);
    if (prevent) {
      content.setAttribute('data-prevent-overlay-close', 'true');
      content.setAttribute('data-prevent-escape-close', 'true');
      return;
    }

    content.removeAttribute('data-prevent-overlay-close');
    content.removeAttribute('data-prevent-escape-close');
  }

  function canCloseSharedModal(reason) {
    var overlay = document.getElementById('modal-overlay');
    var content = document.getElementById('modal-content');
    if (!overlay || !content) return true;
    if (overlay.classList.contains('hidden')) return false;

    var preventOverlay = content.getAttribute('data-prevent-overlay-close') === 'true';
    var preventEscape = content.getAttribute('data-prevent-escape-close') === 'true';

    if (reason === 'overlay' && preventOverlay) return false;
    if (reason === 'escape' && preventEscape) return false;
    return true;
  }

  function attachEventDayInteractions(cell, dateStr) {
    cell.addEventListener('dragover', function (e) {
      e.preventDefault();
    });

    cell.addEventListener('drop', function (e) {
      e.preventDefault();
      var eventId = e.dataTransfer.getData('text/plain');
      if (!eventId) return;

      var eventToMove = getCalendarEvents().find(function (ev) {
        return ev.id === eventId;
      });

      if (eventToMove) {
        var auth = getAuthManager();
        if (auth && typeof auth.canEditCalendarEvent === 'function' && !auth.canEditCalendarEvent(eventToMove)) return;
        if (eventToMove.endDate) {
          var oldStart = new Date((eventToMove.date || eventToMove.startDate) + 'T12:00:00');
          var oldEnd = new Date(eventToMove.endDate + 'T12:00:00');
          var movedEnd = new Date(dateStr + 'T12:00:00');
          movedEnd.setDate(movedEnd.getDate() + Math.round((Date.UTC(oldEnd.getFullYear(), oldEnd.getMonth(), oldEnd.getDate()) - Date.UTC(oldStart.getFullYear(), oldStart.getMonth(), oldStart.getDate())) / 86400000));
          eventToMove.endDate = getISODate(movedEnd);
        }
        eventToMove.date = dateStr;
        eventToMove.startDate = dateStr;
        window.DataLayer.updateCalendarEvent(eventToMove);
        renderCalendar(currentViewDate);
      }
    });

    cell.addEventListener('dblclick', function () {
      var auth = getAuthManager();
      if (auth && typeof auth.canCreateCalendarEvent === 'function' && !auth.canCreateCalendarEvent()) return;
      openEventEditorModal(null, dateStr);
    });
  }

  function computeTaskSpans(workflowDays) {
    var byTask = Object.create(null);
    Object.keys(workflowDays).forEach(function (date) {
      var day = workflowDays[date];
      day.activities.concat(day.commits).forEach(function (entry) {
        var id = String(entry.taskId || '');
        if (!id) return;
        if (!byTask[id]) byTask[id] = Object.create(null);
        byTask[id][date] = true;
      });
    });
    var spans = Object.create(null);
    Object.keys(byTask).forEach(function (id) {
      var dates = Object.keys(byTask[id]).sort();
      var title = '';
      var task = getTasks().find(function (t) { return String(t.id) === id; });
      if (task) title = task.title || '';
      spans[id] = { taskId: id, title: title, dates: dates, first: dates[0], last: dates[dates.length - 1] };
    });
    return spans;
  }

  function createSpanIndicator(span, dateKey, isFirst, isLast) {
    var el = document.createElement('span');
    el.className = 'calendar-span-indicator';
    var index = span.dates.indexOf(dateKey) + 1;
    el.textContent = (isFirst ? '' : '\u2190 ') + 'Aktivitaet ' + index + '/' + span.dates.length + (isLast ? '' : ' \u2192');
    return el;
  }

  function createSpanContinuation(span, dateKey) {
    var bar = document.createElement('div');
    bar.className = 'calendar-span-continuation';
    bar.dataset.taskId = span.taskId;
    bar.tabIndex = 0;
    bar.setAttribute('role', 'button');
    bar.title = (span.title || 'Aufgabe') + ' \u2013 laeuft weiter (' + getDisplayDate(span.first) + ' \u2192 ' + getDisplayDate(span.last) + ')';
    bar.textContent = '\u2190 ' + (span.title || 'Aufgabe') + ' \u2192';
    bar.addEventListener('click', function (e) { e.stopPropagation(); openTaskFlowModal(span.taskId, dateKey); });
    bar.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTaskFlowModal(span.taskId, dateKey); }
    });
    bar.addEventListener('mouseenter', function () { highlightTaskSpan(span.taskId, true); });
    bar.addEventListener('mouseleave', function () { highlightTaskSpan(span.taskId, false); });
    return bar;
  }

  function highlightTaskSpan(taskId, on) {
    var grid = document.getElementById('calendar-grid');
    if (!grid || !taskId) return;
    Array.prototype.forEach.call(grid.querySelectorAll('[data-task-id]'), function (node) {
      node.classList.toggle('span-highlight', on && node.dataset.taskId === String(taskId));
    });
  }

  function workflowRelatedTaskIds(taskId) {
    var related = Object.create(null);
    if (!taskId) return related;
    related[String(taskId)] = true;
    getTasks().forEach(function (task) {
      var id = String(task.id || '');
      var deps = Array.isArray(task.dependencyTaskIds) ? task.dependencyTaskIds.map(String) : [];
      if (id === String(taskId)) deps.forEach(function (dep) { related[dep] = true; });
      if (deps.indexOf(String(taskId)) !== -1) related[id] = true;
    });
    return related;
  }

  function workflowEndpointText(info) {
    if (!info) return '';
    return [getDisplayDate(info.date), info.time, info.type,
      info.progress === null || info.progress === undefined ? '' : info.progress + '%'].filter(Boolean).join(' · ');
  }

  function buildInsightTimeline(task, events) {
    var entries = [];
    var history = Array.isArray(task.history) ? task.history : [];
    var commitKeys = Object.create(null);
    function push(entry) {
      if (!entry.date || !getDisplayDate(entry.date)) return;
      entries.push(entry);
    }
    if (task.createdAt && !history.some(function (item) { return item && item.type === 'created'; })) {
      push({ date: getDateKeyFromValue(task.createdAt), time: getDisplayTime(task.createdAt), type: 'created', label: 'Erstellt', sort: task.createdAt });
    }
    if (!history.length && task.updatedAt && task.updatedAt !== task.createdAt) {
      push({ date: getDateKeyFromValue(task.updatedAt), time: getDisplayTime(task.updatedAt), type: 'updated', label: 'Aktualisiert', sort: task.updatedAt });
    }
    history.forEach(function (item) {
      if (!item || !item.at) return;
      var ids = Array.isArray(item.assigneeIds) ? item.assigneeIds : (item.assigneeId ? [item.assigneeId] : []);
      push({
        date: item.calendarDate || getDateKeyFromValue(item.at),
        time: item.calendarTime || getDisplayTime(item.at),
        type: item.type || 'updated', label: getActivityTypeMeta(item.type).label,
        status: item.status ? getTaskStatusLabel(item.status) : '',
        progress: typeof item.progress === 'number' && isFinite(item.progress) ? clampProgress(item.progress) : null,
        employee: ids.length ? ids.map(getEmployeeName).join(', ') : '',
        sort: item.at
      });
    });
    (Array.isArray(task.completionEvents) ? task.completionEvents : []).forEach(function (event) {
      if (!event || event.kind !== 'task' || !event.at) return;
      if (history.some(function (item) {
        return item && (item.type === 'completed' || item.status === 'done') &&
          isFinite(Date.parse(item.at)) && Date.parse(item.at) === Date.parse(event.at);
      })) return;
      var ids = Array.isArray(event.assigneeIds) ? event.assigneeIds : [];
      push({ date: getDateKeyFromValue(event.at), time: getDisplayTime(event.at), type: 'completed',
        label: 'Abschluss erfasst', employee: ids.map(getEmployeeName).join(', '), sort: event.at });
    });
    var commits = task.githubCommitImport && Array.isArray(task.githubCommitImport.commits) ? task.githubCommitImport.commits : [];
    commits.forEach(function (commit) {
      if (!commit) return;
      if (commit.sha) commitKeys[String(commit.sha)] = true;
      push({ date: commit.calendarDate || getDateKeyFromValue(commit.date), time: commit.calendarTime || getDisplayTime(commit.date),
        type: 'commit', label: commit.title || commit.message || 'Commit', employee: commit.employeeId ? getEmployeeName(commit.employeeId) : (commit.author || ''),
        sha: String(commit.sha || '').slice(0, 7), sort: commit.date || '' });
    });
    (events || []).forEach(function (event) {
      if (!event || event.source !== 'github-commit' || String(event.taskId || '') !== String(task.id)) return;
      var prefix = 'task-' + task.id + '-github-commit-';
      var eventId = String(event.id || '');
      var sha = eventId.indexOf(prefix) === 0 ? eventId.slice(prefix.length) : '';
      if (sha && commitKeys[sha]) return;
      if (sha) commitKeys[sha] = true;
      push({ date: String(event.date || event.startDate || ''), time: event.startTime || '', type: 'commit',
        label: String(event.title || 'Commit').replace(/^GitHub-Commit:\s*/, ''),
        employee: event.commitEmployeeId ? getEmployeeName(event.commitEmployeeId) : '',
        sha: sha.slice(0, 7), sort: '' });
    });
    entries.sort(function (a, b) {
      return a.date.localeCompare(b.date) || String(a.time || '').localeCompare(String(b.time || '')) ||
        String(a.sort || '').localeCompare(String(b.sort || ''));
    });
    return entries;
  }

  function renderInsightTimeline(task, focusDate) {
    var entries = buildInsightTimeline(task, getCalendarEvents());
    var grouped = Object.create(null);
    entries.forEach(function (entry) {
      if (!grouped[entry.date]) grouped[entry.date] = [];
      grouped[entry.date].push(entry);
    });
    var dates = Object.keys(grouped).sort();
    var cards = dates.map(function (date) {
      var items = grouped[date].map(function (entry) {
        var meta = [entry.time, entry.status, entry.progress === null || entry.progress === undefined ? '' : entry.progress + '%', entry.employee, entry.sha].filter(Boolean);
        return '<li><span class="calendar-insight-timeline-kind">' + escapeHtml(entry.label) + '</span>' +
          (meta.length ? '<span class="calendar-insight-timeline-meta">' + escapeHtml(meta.join(' · ')) + '</span>' : '') + '</li>';
      }).join('');
      return '<li class="calendar-insight-day' + (date === focusDate ? ' is-selected' : '') + '">' +
        '<strong>' + escapeHtml(getDisplayDate(date)) + (date === focusDate ? ' · Auswahl' : '') + '</strong><ul>' + items + '</ul></li>';
    }).join('');
    var current = [getTaskStatusLabel(task.status), typeof task.progress === 'number' && isFinite(task.progress) ? clampProgress(task.progress) + '%' : '']
      .filter(Boolean).join(' · ');
    return '<div class="calendar-insight-timeline-heading"><strong>Aufgabenverlauf</strong><span>' +
      (dates.length ? dates.length + (dates.length === 1 ? ' Aktivitaetstag' : ' Aktivitaetstage') : 'Keine Historie vorhanden') +
      ' · Gespeicherte Eintraege, unabhaengig vom Monatsfilter</span></div>' +
      '<ol class="calendar-insight-timeline" tabindex="0" aria-label="Gespeicherter Aufgabenverlauf, waagerecht scrollbar">' + cards +
      '<li class="calendar-insight-day is-current"><strong>Aktueller Stand</strong><span>' + escapeHtml(current || 'Nicht dokumentiert') + '</span></li></ol>' +
      '<small>Historie nur soweit gespeichert; fehlende Ereignisse lassen sich nicht rekonstruieren. Aktueller Stand ist kein historischer Eintrag.</small>';
  }

  function updateWorkflowHighlight() {
    var grid = document.getElementById('calendar-grid');
    if (!grid) return;
    workflowHighlight = workflowHover || workflowFocus;
    var selection = workflowHighlight;
    var related = selection && selection.taskId ? workflowRelatedTaskIds(selection.taskId) : Object.create(null);
    grid.classList.toggle('has-flow-focus', !!selection);
    Array.prototype.forEach.call(grid.querySelectorAll('.calendar-activity-chip, .calendar-commit-item'), function (entry) {
      var match = selection && (selection.taskId ? !!related[entry.dataset.taskId] :
        selection.eventId ? entry.dataset.eventId === selection.eventId : entry.dataset.projectId === selection.projectId);
      entry.classList.toggle('flow-unrelated', !!selection && !match);
      entry.classList.toggle('span-highlight', !!selection && !!selection.taskId && entry.dataset.taskId === selection.taskId);
      entry.classList.toggle('flow-dependent', !!selection && !!selection.taskId && !!match && entry.dataset.taskId !== selection.taskId);
    });
    Array.prototype.forEach.call(grid.querySelectorAll('.calendar-flow-project'), function (group) {
      var match = selection && (selection.taskId
        ? Array.prototype.some.call(group.querySelectorAll('[data-task-id]'), function (entry) { return !!related[entry.dataset.taskId]; })
        : selection.eventId ? Array.prototype.some.call(group.querySelectorAll('[data-event-id]'), function (entry) { return entry.dataset.eventId === selection.eventId; })
          : group.dataset.projectId === selection.projectId);
      group.classList.toggle('flow-unrelated-group', !!selection && !match);
      group.classList.toggle('project-highlight', !!selection && !selection.taskId && !selection.eventId && !!match);
    });
    var details = [];
    Array.prototype.forEach.call(grid.querySelectorAll('.calendar-flow-line, .calendar-flow-line-label'), function (line) {
      var match = selection && (selection.taskId
        ? line.dataset.fromTask === selection.taskId || line.dataset.toTask === selection.taskId
        : !selection.eventId && line.dataset.projectId === selection.projectId);
      line.classList.toggle('is-highlighted', !!match);
      if (match && line.flowDescription) details.push(line.flowDescription);
    });
    var panel = document.getElementById('calendar-flow-insight');
    if (!panel) return;
    if (!selection) {
      return;
    }
    panel.innerHTML = '';
    var heading = document.createElement('strong');
    heading.textContent = selection.info
      ? selection.info.title + ' · ' + workflowEndpointText(selection.info)
      : 'Projekt: ' + (getProjectLabel(selection.projectId, 'Unbekanntes Projekt') || 'Ohne Projekt');
    panel.appendChild(heading);
    var summary = document.createElement('span');
    summary.textContent = selection.info
      ? [selection.info.status, selection.info.employee].filter(Boolean).join(' · ')
      : 'Zugehoerige sichtbare Eintraege und Verbindungen sind hervorgehoben.';
    panel.appendChild(summary);
    if (selection.taskId && selection.info) {
      var selectedTask = getTasks().find(function (task) { return String(task.id) === selection.taskId; });
      var minutesByDate = selectedTask && selectedTask.timeTracking && selectedTask.timeTracking.minutesByDate;
      var minutes = minutesByDate && minutesByDate[selection.info.date];
      if (typeof minutes === 'number' && isFinite(minutes) && minutes >= 0) {
        var tracked = document.createElement('span');
        tracked.className = 'calendar-flow-insight-connection';
        tracked.textContent = 'Gespeicherte Arbeitszeit der Aufgabe an diesem Tag: ' + minutes + ' Min. (alle Mitarbeiter; ohne laufenden Timer)';
        panel.appendChild(tracked);
      }
      if (selectedTask) {
        var timeline = document.createElement('div');
        timeline.className = 'calendar-flow-insight-timeline-wrap';
        timeline.innerHTML = renderInsightTimeline(selectedTask, selection.info.date);
        panel.appendChild(timeline);
      }
    } else if (selection.eventId && selection.info) {
      var eventInfo = document.createElement('span');
      eventInfo.className = 'calendar-flow-insight-connection';
      eventInfo.textContent = 'Dokumentiertes Ereignis · ' + workflowEndpointText(selection.info) + (selection.info.employee ? ' · ' + selection.info.employee : '');
      panel.appendChild(eventInfo);
      var eventNote = document.createElement('small');
      eventNote.textContent = 'Keine Aufgabe verknuepft; ein zusammenhaengender Aufgabenverlauf ist fuer dieses Ereignis nicht verfuegbar.';
      panel.appendChild(eventNote);
    }
    details.forEach(function (detail) {
      var item = document.createElement('span');
      item.className = 'calendar-flow-insight-connection';
      item.textContent = detail;
      panel.appendChild(item);
    });
    var note = document.createElement('small');
    note.textContent = 'Verbindungen zeigen sichtbare Eintraege derselben Kalenderwoche; Zeitabstaende sind keine erfasste Arbeitszeit.';
    panel.appendChild(note);
  }

  function bindWorkflowHighlight(node, taskId, projectId) {
    var selection = { taskId: taskId ? String(taskId) : '', eventId: !taskId && node.flowInfo ? String(node.flowInfo.eventId || '') : '', info: node.flowInfo };
    node.dataset.projectId = String(projectId || '');
    if (selection.eventId) node.dataset.eventId = selection.eventId;
    node.addEventListener('mouseenter', function () { workflowHover = selection; updateWorkflowHighlight(); });
    node.addEventListener('mouseleave', function () { if (workflowHover === selection) workflowHover = null; updateWorkflowHighlight(); });
    node.addEventListener('focus', function () { workflowFocus = selection; updateWorkflowHighlight(); });
    node.addEventListener('blur', function () { if (workflowFocus === selection) workflowFocus = null; updateWorkflowHighlight(); });
  }

  function createWorkflowProjectGroup(projectId, items, spans, dateKey) {
    var group = document.createElement('details');
    group.className = 'calendar-flow-project';
    group.open = true;
    group.style.setProperty('--flow-color', getGraphProjectColor(projectId));
    var header = document.createElement('summary');
    header.className = 'calendar-flow-project-heading';
    header.title = 'Projektgruppe ein- oder ausklappen';
    var name = document.createElement('span');
    name.textContent = getProjectLabel(projectId, 'Unbekanntes Projekt') || 'Ohne Projekt';
    header.appendChild(name);
    var count = document.createElement('span');
    count.textContent = String(items.length);
    header.appendChild(count);
    group.appendChild(header);
    var contents = document.createElement('div');
    contents.className = 'calendar-flow-project-items';
    items.forEach(function (item) {
      contents.appendChild(item.commitGroup ? createCommitGroup(item, true, true) : createDayActivityChip(item, spans, dateKey));
    });
    group.appendChild(contents);
    group.addEventListener('toggle', scheduleWorkflowLines);
    group.dataset.projectId = String(projectId || '');
    var projectSelection = { projectId: String(projectId || '') };
    header.addEventListener('mouseenter', function () { workflowHover = projectSelection; updateWorkflowHighlight(); });
    header.addEventListener('mouseleave', function () { if (workflowHover === projectSelection) workflowHover = null; updateWorkflowHighlight(); });
    header.addEventListener('focus', function () { workflowFocus = projectSelection; updateWorkflowHighlight(); });
    header.addEventListener('blur', function () { if (workflowFocus === projectSelection) workflowFocus = null; updateWorkflowHighlight(); });
    return group;
  }

  function scheduleWorkflowLines() {
    requestAnimationFrame(drawWorkflowLines);
  }

  function drawWorkflowLines() {
    var grid = document.getElementById('calendar-grid');
    if (!grid || !grid.classList.contains('calendar-grid-workflow')) return;
    var svg = grid.querySelector('.calendar-flow-lines');
    if (!svg) return;
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    var rect = grid.getBoundingClientRect();
    if (!rect.width) return;
    svg.setAttribute('width', rect.width);
    svg.setAttribute('height', rect.height);
    svg.setAttribute('viewBox', '0 0 ' + rect.width + ' ' + rect.height);
    var defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    defs.innerHTML = '<marker id="calendar-flow-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0 L7 3.5 L0 7 z" fill="context-stroke"></path></marker>';
    svg.appendChild(defs);
    var nodes = Object.create(null);
    Array.prototype.forEach.call(grid.querySelectorAll('[data-flow-date][data-task-id]'), function (node) {
      if (node.closest('details:not([open])')) return;
      var box = node.getBoundingClientRect();
      if (!box.width || !box.height) return;
      var id = node.dataset.taskId;
      var key = node.dataset.flowDate;
      if (!nodes[id]) nodes[id] = Object.create(null);
      if (!nodes[id][key] || node.classList.contains('calendar-activity-chip')) {
        var cell = node.closest('.calendar-day');
        nodes[id][key] = { rect: box, date: key, week: cell && cell.dataset.flowWeek, projectId: node.dataset.projectId || '', info: node.flowInfo };
      }
    });
    var tasksById = Object.create(null);
    getTasks().forEach(function (task) { if (task && task.id) tasksById[String(task.id)] = task; });
    function line(from, to, fromId, toId, dependency) {
      if (from.week !== to.week) return;
      var a = from.rect, b = to.rect;
      var x1 = a.right - rect.left, y1 = a.top + a.height / 2 - rect.top;
      var x2 = b.left - rect.left, y2 = b.top + b.height / 2 - rect.top;
      if (x2 <= x1) return;
      var bend = Math.max(12, (x2 - x1) * 0.45);
      var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M' + x1 + ' ' + y1 + ' C' + (x1 + bend) + ' ' + y1 + ' ' + (x2 - bend) + ' ' + y2 + ' ' + x2 + ' ' + y2);
      path.setAttribute('class', 'calendar-flow-line' + (dependency ? ' is-dependency' : ''));
      if (dependency) path.setAttribute('marker-end', 'url(#calendar-flow-arrow)');
      path.style.setProperty('--flow-color', getGraphProjectColor(to.projectId));
      path.dataset.fromTask = fromId;
      path.dataset.toTask = toId;
      path.dataset.projectId = to.projectId;
      var fromTask = tasksById[fromId], toTask = tasksById[toId];
      var fromTitle = (fromTask && fromTask.title) || (from.info && from.info.title) || 'Aufgabe';
      var toTitle = (toTask && toTask.title) || (to.info && to.info.title) || 'Aufgabe';
      var days = Math.round((Date.parse(to.date + 'T00:00:00Z') - Date.parse(from.date + 'T00:00:00Z')) / 86400000);
      var interval = isFinite(days) ? days + (days === 1 ? ' Kalendertag' : ' Kalendertage') : '';
      var fromText = workflowEndpointText(from.info) || getDisplayDate(from.date);
      var toText = workflowEndpointText(to.info) || getDisplayDate(to.date);
      path.flowDescription = dependency
        ? 'Abhaengigkeit (aktuell hinterlegt): ' + toTitle + ' haengt von ' + fromTitle + ' ab · ' + fromText + ' → ' + toText + (interval ? ' · ' + interval + ' zwischen Eintraegen' : '')
        : 'Verlauf ' + fromTitle + ': ' + fromText + ' → ' + toText + (interval ? ' · ' + interval + ' zwischen Eintraegen' : '');
      if (workflowHighlight && (workflowHighlight.taskId === fromId || workflowHighlight.taskId === toId ||
          (workflowHighlight.projectId !== undefined && workflowHighlight.projectId === to.projectId))) {
        path.classList.add('is-highlighted');
      }
      svg.appendChild(path);
      var label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      label.setAttribute('class', 'calendar-flow-line-label');
      label.setAttribute('x', String((x1 + x2) / 2));
      label.setAttribute('y', String((y1 + y2) / 2 - 7));
      label.setAttribute('text-anchor', 'middle');
      label.dataset.fromTask = fromId;
      label.dataset.toTask = toId;
      label.dataset.projectId = to.projectId;
      label.textContent = dependency ? (x2 - x1 < 80 ? 'Abh.' : 'Abhaengigkeit') :
        (from.info && to.info && from.info.progress !== null && from.info.progress !== undefined && to.info.progress !== null && to.info.progress !== undefined
          ? (x2 - x1 < 80 ? from.info.progress + '→' + to.info.progress + '%' : from.info.progress + '% → ' + to.info.progress + '%')
          : interval);
      svg.appendChild(label);
    }
    Object.keys(nodes).forEach(function (id) {
      var dates = Object.keys(nodes[id]).sort();
      for (var i = 1; i < dates.length; i++) line(nodes[id][dates[i - 1]], nodes[id][dates[i]], id, id, false);
    });
    getTasks().forEach(function (task) {
      var id = String(task.id || '');
      if (!nodes[id] || !Array.isArray(task.dependencyTaskIds)) return;
      task.dependencyTaskIds.forEach(function (dependencyId) {
        var dep = String(dependencyId);
        if (!nodes[dep]) return;
        var dates = Object.keys(nodes[id]).sort();
        var depDates = Object.keys(nodes[dep]).sort();
        var target = nodes[id][dates[0]];
        var sourceDate = depDates.filter(function (date) { return date <= target.date && nodes[dep][date].week === target.week; }).pop();
        if (sourceDate) line(nodes[dep][sourceDate], target, dep, id, true);
      });
    });
    if (workflowHighlight) updateWorkflowHighlight();
  }

  function setupWorkflowLines(grid) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'calendar-flow-lines');
    svg.setAttribute('aria-hidden', 'true');
    grid.appendChild(svg);
    if (typeof ResizeObserver !== 'undefined') {
      workflowLineObserver = new ResizeObserver(scheduleWorkflowLines);
      workflowLineObserver.observe(grid);
      Array.prototype.forEach.call(grid.querySelectorAll('.calendar-day'), function (day) { workflowLineObserver.observe(day); });
    }
    if (typeof window.addEventListener === 'function') {
      workflowLineResize = scheduleWorkflowLines;
      window.addEventListener('resize', workflowLineResize);
    }
    scheduleWorkflowLines();
  }

  function openTaskFlowModal(taskId, focusDate) {
    var overlay = document.getElementById('modal-overlay');
    var content = document.getElementById('modal-content');
    if (!overlay || !content) return;
    var task = getTasks().find(function (t) { return String(t.id) === String(taskId); });
    if (!task) return;

    var activities = buildTaskActivityEntries().filter(function (a) { return String(a.taskId) === String(task.id); });
    var commits = task.githubCommitImport && Array.isArray(task.githubCommitImport.commits) ? task.githubCommitImport.commits : [];
    var dayMap = Object.create(null);
    function dayEntry(date) {
      if (!dayMap[date]) dayMap[date] = { activities: [], commits: [] };
      return dayMap[date];
    }
    activities.forEach(function (a) { dayEntry(a.date).activities.push(a); });
    commits.forEach(function (c) {
      var date = c && (c.calendarDate || getDateKeyFromValue(c.date));
      if (date) dayEntry(date).commits.push(c);
    });
    var dates = Object.keys(dayMap).sort();

    var assigneeIds = Array.isArray(task.assigneeIds) && task.assigneeIds.length ? task.assigneeIds : (task.assigneeId ? [task.assigneeId] : []);
    var subtasks = Array.isArray(task.subtasks) ? task.subtasks : [];
    var doneCount = subtasks.filter(function (st) { return st && (st.done || st.completed); }).length;
    var progress = clampProgress(task.progress);

    var timeline = dates.length ? dates.map(function (date, i) {
      var day = dayMap[date];
      var items = day.activities.map(function (a) {
        var m = getActivityTypeMeta(a.type);
        return '<li><span class="calendar-flow-tag" style="color:' + m.color + '">' + escapeHtml(m.label) + '</span> ' + (typeof a.progress === 'number' ? escapeHtml(String(a.progress)) + '%' : 'Fortschritt nicht dokumentiert') + (a.calendarTime || a.updatedAt ? ' <em>' + escapeHtml(a.calendarTime || getDisplayTime(a.updatedAt)) + '</em>' : '') + '</li>';
      }).concat(day.commits.map(function (c) {
        var sha = String(c.sha || '').slice(0, 7);
        var label = escapeHtml(c.title || c.message || 'Commit');
        var link = c.url && /^https?:\/\//i.test(c.url) ? '<a href="' + escapeHtml(c.url) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>' : label;
        return '<li><span class="material-symbols-rounded" aria-hidden="true">commit</span> ' + link + (sha ? ' <code>' + escapeHtml(sha) + '</code>' : '') + (c.author ? ' <em>' + escapeHtml(c.author) + '</em>' : '') + '</li>';
      }));
      return '<li class="calendar-flow-day' + (date === focusDate ? ' is-focus' : '') + '">' +
        '<div class="calendar-flow-day-head"><span class="calendar-flow-dot"></span><strong>' + escapeHtml(getDisplayDate(date)) + '</strong>' + (i < dates.length - 1 ? '<span class="calendar-flow-arrow" aria-hidden="true">\u2193</span>' : '') + '</div>' +
        '<ul class="calendar-flow-items">' + items.join('') + '</ul></li>';
    }).join('') : '<li class="calendar-flow-empty">Keine Aktivitaeten erfasst.</li>';

    var subtaskHtml = subtasks.length ? '<ul class="calendar-flow-subtasks">' + subtasks.map(function (st) {
      var done = !!(st && (st.done || st.completed));
      var title = typeof st === 'string' ? st : (st && st.title) || 'Teilaufgabe';
      return '<li class="' + (done ? 'is-done' : '') + '"><span class="material-symbols-rounded" aria-hidden="true">' + (done ? 'check_circle' : 'radio_button_unchecked') + '</span>' + escapeHtml(title) + '</li>';
    }).join('') + '</ul>' : '<p class="calendar-detail-description-muted">Keine Teilaufgaben.</p>';

    content.innerHTML = '' +
      '<div class="calendar-detail-shell calendar-flow-modal">' +
      '<div class="calendar-detail-hero"><h2>' + escapeHtml(task.title || 'Aufgabe') + '</h2>' +
      '<p class="calendar-flow-sub">' + escapeHtml(getProjectLabel(task.projectId, 'Unbekanntes Projekt') || 'Ohne Projekt') + ' \u2022 ' + escapeHtml(getTaskStatusLabel(task.status)) + ' \u2022 ' +
      escapeHtml(assigneeIds.length ? assigneeIds.map(getEmployeeName).join(', ') : 'Nicht zugewiesen') + '</p>' +
      '<div class="calendar-activity-growth-bar"><span class="calendar-activity-growth-total" style="width:' + progress + '%"></span></div>' +
      '<small>' + progress + '% abgeschlossen</small></div>' +
      '<h3>Teilaufgaben (' + doneCount + '/' + subtasks.length + ')</h3>' + subtaskHtml +
      '<h3>Verlauf &amp; Commits' + (dates.length > 1 ? ' \u2013 ' + dates.length + ' Tage' : '') + '</h3>' +
      '<ol class="calendar-flow-timeline">' + timeline + '</ol>' +
      '<div class="modal-actions"><button type="button" class="btn btn-secondary" id="calendar-modal-close">Schliessen</button></div>' +
      '</div>';
    overlay.classList.remove('hidden');
    setSharedModalClosePolicy({ preventAccidentalClose: false, owner: 'calendar-task-flow' });
    var closeBtn = document.getElementById('calendar-modal-close');
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
  }

  function buildWorkflowDays(activities, events, commitDates) {
    var days = Object.create(null);
    var allTaskDays = Object.create(null);
    var visibleTaskDays = Object.create(null);

    function dayFor(date) {
      if (!days[date]) days[date] = { activities: [], commits: [], items: [] };
      return days[date];
    }

    events.forEach(function (event) {
      if (event.source !== 'github-commit') return;
      var date = String(event.date || event.startDate || '');
      if (!date) return;
      var taskKey = String(event.taskId || '') + '\n' + date;
      if (event.taskId) allTaskDays[taskKey] = true;
      if (!eventMatchesEmployeeFilter(event, selectedEmployeeId)) return;
      if (event.taskId && !taskPassesWorkflowFilters(getTasks().find(function (t) { return String(t.id) === String(event.taskId); }))) return;
      if (event.taskId) visibleTaskDays[taskKey] = true;
      dayFor(date).commits.push(event);
    });

    activities.forEach(function (activity) {
      var taskKey = String(activity.taskId || '') + '\n' + activity.date;
      var represented = activity.type === 'github-commit' && allTaskDays[taskKey];
      if (represented && !visibleTaskDays[taskKey]) return;
      var day = dayFor(activity.date);
      day.activities.push(activity);
      var task = activity.taskId && getTasks().find(function (t) { return String(t.id) === String(activity.taskId); });
      if (!represented || (task && task.githubCommitImport && (task.githubCommitImport.taskBranch || task.githubCommitImport.multiDayCommits))) day.items.push(activity);
    });

    Object.keys(days).forEach(function (date) {
      var day = days[date];
      day.items = day.items.concat(groupCommitEvents(day.commits, commitDates));
      day.items.sort(function (a, b) {
        function time(item) {
          return item.commitGroup ? String(item.events[0].startTime || '') :
            String(item.calendarTime || getDisplayTime(item.updatedAt) || '');
        }
        return time(b).localeCompare(time(a));
      });
    });
    return days;
  }

  function getWeekStart(date) {
    var d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d;
  }

  function getISOWeek(date) {
    var d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    var dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    var yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  }

  function getTimelineDayKeys(year, month) {
    var keys = [];
    var count = timelineRange === 'week' ? 7 : getDaysInMonth(year, month);
    var base = timelineRange === 'week' ? timelineWeekStart : new Date(year, month, 1);
    for (var i = 0; i < count; i++) {
      keys.push(getISODate(new Date(base.getFullYear(), base.getMonth(), base.getDate() + i)));
    }
    return keys;
  }

  function buildTimelineView(year, month, workflowDays, spans) {
    var dayKeys = getTimelineDayKeys(year, month);
    var monthDays = dayKeys.length;
    var isWeek = timelineRange === 'week';
    var monthStart = dayKeys[0];
    var monthEnd = dayKeys[monthDays - 1];
    var columnOf = function (key) { return dayKeys.indexOf(key) + 1; };
    var todayKey = getISODate(new Date());
    var tasksById = Object.create(null);
    getTasks().forEach(function (t) { tasksById[String(t.id)] = t; });

    var rows = Object.keys(spans).map(function (id) { return spans[id]; }).filter(function (sp) {
      return sp.last >= monthStart && sp.first <= monthEnd;
    }).sort(function (a, b) { return a.first.localeCompare(b.first) || String(a.title).localeCompare(String(b.title)); });

    var root = document.createElement('div');
    root.className = 'calendar-gantt' + (isWeek ? ' is-week' : '');
    if (!rows.length) {
      root.innerHTML = '<p class="calendar-gantt-empty">Keine Aufgabenaktivitaet in diesem Monat.</p>';
      return root;
    }

    var board = document.createElement('div');
    board.className = 'calendar-gantt-board';
    board.style.setProperty('--gantt-days', monthDays);

    var head = document.createElement('div');
    head.className = 'calendar-gantt-row calendar-gantt-head';
    head.innerHTML = '<div class="calendar-gantt-label">Aufgabe</div>';
    var track = document.createElement('div');
    track.className = 'calendar-gantt-track';
    var weekdayNames = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
    for (var d = 1; d <= monthDays; d++) {
      var key = dayKeys[d - 1];
      var wd = new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10))).getDay();
      var cellEl = document.createElement('span');
      cellEl.className = 'calendar-gantt-day' + (wd === 0 || wd === 6 ? ' is-weekend' : '') + (key === todayKey ? ' is-today' : '');
      cellEl.textContent = isWeek ? weekdayNames[wd] + ' ' + key.slice(8, 10) + '.' + key.slice(5, 7) + '.' : Number(key.slice(8, 10));
      track.appendChild(cellEl);
    }
    head.appendChild(track);
    board.appendChild(head);

    rows.forEach(function (sp) {
      var task = tasksById[sp.taskId] || {};
      var row = document.createElement('div');
      row.className = 'calendar-gantt-row';
      row.dataset.taskId = sp.taskId;

      var label = document.createElement('button');
      label.type = 'button';
      label.className = 'calendar-gantt-label';
      label.title = (sp.title || 'Aufgabe') + ' \u2013 ' + getTaskStatusLabel(task.status);
      var projectName = getProjectLabel(task.projectId, '') || '';
      label.innerHTML = '<strong>' + escapeHtml(sp.title || 'Aufgabe') + '</strong><small>' + escapeHtml(projectName) + '</small>';
      label.addEventListener('click', function () { openTaskFlowModal(sp.taskId, sp.first); });
      row.appendChild(label);

      var lane = document.createElement('div');
      lane.className = 'calendar-gantt-track';
      var startKey = sp.first < monthStart ? monthStart : sp.first;
      var endKey = sp.last > monthEnd ? monthEnd : sp.last;
      var startDay = columnOf(startKey);
      var endDay = columnOf(endKey);
      var progress = clampProgress(task.progress);
      var bar = document.createElement('div');
      bar.className = 'calendar-gantt-bar status-' + String(task.status || 'todo') +
        (sp.first < monthStart ? ' continues-left' : '') + (sp.last > monthEnd ? ' continues-right' : '') +
        (sp.first === sp.last ? ' single-day' : '');
      bar.dataset.taskId = sp.taskId;
      bar.style.gridColumn = startDay + ' / ' + (endDay + 1);
      bar.tabIndex = 0;
      bar.setAttribute('role', 'button');
      bar.title = (sp.title || 'Aufgabe') + ' | ' + getDisplayDate(sp.first) + ' \u2192 ' + getDisplayDate(sp.last) + ' | ' + progress + '%';
      bar.innerHTML = '<span class="calendar-gantt-fill" style="width:' + progress + '%"></span>' +
        '<span class="calendar-gantt-bar-text">' + (sp.first < monthStart ? '\u25C0 ' : '') + progress + '%' + (sp.last > monthEnd ? ' \u25B6' : '') + '</span>';
      bar.addEventListener('click', function () { openTaskFlowModal(sp.taskId, sp.first); });
      bar.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTaskFlowModal(sp.taskId, sp.first); }
      });
      lane.appendChild(bar);

      sp.dates.forEach(function (date) {
        if (date < monthStart || date > monthEnd) return;
        var day = workflowDays[date];
        var commitCount = day ? day.commits.filter(function (c) { return String(c.taskId || '') === sp.taskId; }).length : 0;
        if (!commitCount) return;
        var dot = document.createElement('span');
        dot.className = 'calendar-gantt-commit';
        dot.style.gridColumn = String(columnOf(date));
        dot.title = commitCount + ' Commit(s) am ' + getDisplayDate(date);
        dot.textContent = commitCount;
        lane.appendChild(dot);
      });
      row.appendChild(lane);
      board.appendChild(row);
    });

    var svgNs = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('class', 'calendar-gantt-deps');
    svg.setAttribute('aria-hidden', 'true');
    board.appendChild(svg);
    root.appendChild(board);

    var legend = document.createElement('div');
    legend.className = 'calendar-gantt-legend';
    legend.textContent = 'Balken = Zeitraum der Aktivitaet, Fuellung = Fortschritt, Zahl = Commits, Pfeil = Abhaengigkeit';
    root.appendChild(legend);

    var drawDeps = function () {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      var boardRect = board.getBoundingClientRect();
      if (!boardRect.width) return;
      svg.setAttribute('width', boardRect.width);
      svg.setAttribute('height', boardRect.height);
      var defs = document.createElementNS(svgNs, 'defs');
      defs.innerHTML = '<marker id="gantt-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="currentColor"></path></marker>';
      svg.appendChild(defs);
      rows.forEach(function (sp) {
        var task = tasksById[sp.taskId] || {};
        var deps = Array.isArray(task.dependencyTaskIds) ? task.dependencyTaskIds : [];
        var toBar = board.querySelector('.calendar-gantt-bar[data-task-id="' + sp.taskId + '"]');
        if (!toBar) return;
        deps.forEach(function (depId) {
          var fromBar = board.querySelector('.calendar-gantt-bar[data-task-id="' + String(depId) + '"]');
          if (!fromBar) return;
          var a = fromBar.getBoundingClientRect();
          var b = toBar.getBoundingClientRect();
          var x1 = a.right - boardRect.left, y1 = a.top + a.height / 2 - boardRect.top;
          var x2 = b.left - boardRect.left, y2 = b.top + b.height / 2 - boardRect.top;
          var mid = Math.max(x1 + 8, x2 - 8);
          var path = document.createElementNS(svgNs, 'path');
          path.setAttribute('d', 'M' + x1 + ',' + y1 + ' H' + mid + ' V' + y2 + ' H' + (x2 - 1));
          path.setAttribute('marker-end', 'url(#gantt-arrow)');
          svg.appendChild(path);
        });
      });
    };
    requestAnimationFrame(drawDeps);
    if (typeof window.addEventListener === 'function') {
      var onResize = function () {
        if (!board.isConnected) { window.removeEventListener('resize', onResize); return; }
        drawDeps();
      };
      window.addEventListener('resize', onResize);
    }
    return root;
  }

  function renderCalendar(date) {
    try {
      if (!date) date = currentViewDate || new Date();
      currentViewDate = new Date(date.getFullYear(), date.getMonth(), 1);

      populateEmployeeFilterOptions();
      populateWorkflowFilterOptions();
      updateCalendarControlState();

      var year = currentViewDate.getFullYear();
      var month = currentViewDate.getMonth();
      var isTimelineMode = currentCalendarMode === CALENDAR_MODE_TIMELINE;
      var isActivityMode = isWorkflowMode();

      var monthEl = document.getElementById('cal-current-month');
      if (monthEl) monthEl.textContent = getMonthLabel(currentViewDate);
      if (isTimelineMode && timelineRange === 'week') {
        if (!timelineWeekStart) timelineWeekStart = getWeekStart(date);
        var weekEnd = new Date(timelineWeekStart.getFullYear(), timelineWeekStart.getMonth(), timelineWeekStart.getDate() + 6);
        if (monthEl) monthEl.textContent = 'KW ' + getISOWeek(timelineWeekStart) + ' \u00b7 ' + getDisplayDate(getISODate(timelineWeekStart)) + ' \u2013 ' + getDisplayDate(getISODate(weekEnd));
      }

      var grid = document.getElementById('calendar-grid');
      if (!grid) return;
      if (workflowLineObserver) { workflowLineObserver.disconnect(); workflowLineObserver = null; }
      if (workflowLineResize) { window.removeEventListener('resize', workflowLineResize); workflowLineResize = null; }
      workflowHighlight = null;
      workflowHover = null;
      workflowFocus = null;
      grid.innerHTML = '';
      grid.classList.toggle('calendar-grid-timeline', isTimelineMode);
      grid.classList.toggle('calendar-grid-workflow', isActivityMode && !isTimelineMode);
      var flowLegend = document.getElementById('calendar-flow-legend');
      if (flowLegend) flowLegend.classList.toggle('hidden', !isActivityMode || isTimelineMode);
      var flowInsight = document.getElementById('calendar-flow-insight');
      if (flowInsight) {
        flowInsight.classList.toggle('hidden', !isActivityMode || isTimelineMode);
        flowInsight.textContent = 'Eintrag oder Projekt fokussieren, um Verlauf und Abhaengigkeiten zu erkunden.';
      }

      if (isTimelineMode) {
        var tlActivities = buildTaskActivityEntries();
        var tlDays = buildWorkflowDays(tlActivities, getCalendarEvents(), getCommitEventDates());
        if (timelineRange === 'week' && !timelineWeekStart) timelineWeekStart = getWeekStart(date);
        grid.appendChild(buildTimelineView(year, month, tlDays, computeTaskSpans(tlDays)));
        renderTypeLegend([]);
        renderPendingInvites();
        updateOverflowToggleButton(0);
        renderActivityList(currentViewDate, tlActivities, tlDays);
        return;
      }

      var headers = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
      headers.forEach(function (dayName) {
        var headerCell = document.createElement('div');
        headerCell.className = 'calendar-day-header';
        headerCell.textContent = dayName;
        grid.appendChild(headerCell);
      });

      var allEvents = getCalendarEvents();
      var appointmentEvents = filterAppointmentEvents(allEvents).concat(!isActivityMode ? getStartPlanEvents() : []);
      var visibleEvents = filterEventsByType(filterEventsByEmployee(appointmentEvents.slice().sort(sortEvents)));
      var bounds = monthBounds(currentViewDate);
      renderStartPlanConflicts(bounds, allEvents);
      var legendEvents = filterEventsByEmployee(appointmentEvents).filter(function (evt) {
        return eventOverlaps(evt, bounds.start, bounds.end);
      });
      renderTypeLegend(legendEvents);
      renderPendingInvites();
      var activityEntries = buildTaskActivityEntries();
      var commitDates = isActivityMode ? getCommitEventDates() : null;
      var workflowDays = isActivityMode ? buildWorkflowDays(activityEntries, allEvents, commitDates) : null;
      var workflowSpans = isActivityMode ? computeTaskSpans(workflowDays) : null;
      var overflowDaysCount = 0;

      var startOffset = getFirstDayOfMonth(year, month);
      var i;
      for (i = 0; i < startOffset; i++) {
        var empty = document.createElement('div');
        empty.className = 'calendar-day';
        empty.style.opacity = '0.3';
        grid.appendChild(empty);
      }

      var daysInMonth = getDaysInMonth(year, month);
      var today = new Date();

      for (var day = 1; day <= daysInMonth; day++) {
        var dateStr = year + '-' + String(month + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
        var dayItems = isActivityMode ? (workflowDays[dateStr] ? workflowDays[dateStr].items : []) : visibleEvents.filter(function (item) {
          return eventOverlaps(item, dateStr, dateStr);
        });
        if (isActivityMode) {
          dayItems = dayItems.slice().sort(function (a, b) {
            var aName = getProjectLabel(a.projectId, 'Unbekanntes Projekt') || 'Ohne Projekt';
            var bName = getProjectLabel(b.projectId, 'Unbekanntes Projekt') || 'Ohne Projekt';
            return aName.localeCompare(bName, 'de') || String(a.projectId || '').localeCompare(String(b.projectId || ''));
          });
        }

        var hasOverflow = dayItems.length > 3;
        var cellDateStr = dateStr;
        if (hasOverflow) overflowDaysCount += 1;
        var isExpanded = hasOverflow && (expandAllOverflowDays || expandedDaySet.has(dateStr));

        var cell = document.createElement('div');
        cell.className = 'calendar-day';
        if (isActivityMode) cell.dataset.flowWeek = String(Math.floor((startOffset + day - 1) / 7));
        if (today.getFullYear() === year && today.getMonth() === month && today.getDate() === day) {
          cell.classList.add('today');
        }
        if (hasOverflow) {
          cell.classList.add('has-overflow');
          if (isExpanded) cell.classList.add('expanded');
        }

        var dayNumber = document.createElement('div');
        dayNumber.className = 'calendar-day-number';
        dayNumber.textContent = day;
        cell.appendChild(dayNumber);

        var eventList = document.createElement('div');
        eventList.className = 'calendar-event-list';

        var itemsToRender = isExpanded ? dayItems : dayItems.slice(0, 3);
        if (isActivityMode) {
          var projectGroups = [];
          itemsToRender.forEach(function (item) {
            var key = String(item.projectId || '');
            var group = projectGroups.find(function (entry) { return entry.key === key; });
            if (!group) { group = { key: key, items: [] }; projectGroups.push(group); }
            group.items.push(item);
          });
          projectGroups.forEach(function (group) {
            eventList.appendChild(createWorkflowProjectGroup(group.key, group.items, workflowSpans, cellDateStr));
          });
        } else {
          itemsToRender.forEach(function (item) { eventList.appendChild(item.commitGroup ? createCommitGroup(item, true, false) : createDayEventChip(item)); });
        }

        if (hasOverflow && !isExpanded) {
          eventList.appendChild(createOverflowMoreButton(dateStr, dayItems.length - 3));
        }

        if (hasOverflow) {
          eventList.appendChild(createExpandToggleButton(dateStr, isExpanded));
        }

        cell.appendChild(eventList);
        if (!isActivityMode) attachEventDayInteractions(cell, dateStr);
        grid.appendChild(cell);
      }

      updateOverflowToggleButton(overflowDaysCount);

      if (isActivityMode) {
        setupWorkflowLines(grid);
        renderActivityList(currentViewDate, activityEntries, workflowDays);
      }
      else renderEventList(currentViewDate, visibleEvents);
    } catch (err) {
      console.error('[Calendar] Error:', err);
    }
  }

  function renderEventList(viewDate, events) {
    var listEl = document.getElementById('calendar-events-list');
    if (!listEl) return;
    listEl.innerHTML = '';

    var bounds = monthBounds(viewDate);
    var monthEvents = events.filter(function (evt) { return eventOverlaps(evt, bounds.start, bounds.end); });

    var heading = document.createElement('div');
    heading.className = 'calendar-events-list-heading';
    heading.textContent = 'Termine im ' + getMonthLabel(viewDate) + (getSelectedEmployeeName() ? ' - ' + getSelectedEmployeeName() : '');
    listEl.appendChild(heading);

    if (!monthEvents.length) {
      var empty = document.createElement('div');
      empty.className = 'calendar-empty-state';
      empty.textContent = selectedEmployeeId
        ? (selectedEmployeeId === UNASSIGNED_FILTER_VALUE
          ? 'Es gibt in diesem Monat keine Termine ohne Mitarbeiterzuweisung.'
          : 'Fuer den ausgewaehlten Mitarbeiter sind in diesem Monat keine Termine vorhanden.')
        : 'Fuer diesen Monat sind noch keine Termine hinterlegt.';
      listEl.appendChild(empty);
      return;
    }

    monthEvents.sort(sortEvents).forEach(function (evt) {
      var card = document.createElement('article');
      card.className = 'calendar-event-card';
      if (evt.source === 'start-plan') card.classList.add('calendar-event-card-draft');

      var meta = getEventTypeMeta(normalizeEventType(evt.type || 'meeting'));
      var participants = getEventParticipants(evt).map(getEmployeeName);
      var projectLabel = getProjectLabel(evt.projectId);
      var summary = getRsvpSummary(evt);
      var details = [];

      if (evt.location) details.push('<div><strong>Ort:</strong> ' + escapeHtml(evt.location) + '</div>');
      if (projectLabel) details.push('<div><strong>Projekt:</strong> ' + escapeHtml(projectLabel) + '</div>');
      if (participants.length) details.push('<div><strong>Mitarbeiter:</strong> ' + escapeHtml(participants.join(', ')) + '</div>');
      if (evt.description) details.push('<div><strong>Hinweis:</strong> ' + escapeHtml(evt.description) + '</div>');
      if (evt.source === 'start-plan') details.unshift('<div><strong>Startvorlage</strong> · Noch nicht übernommen</div>');

      var rsvpBlock = summary.total > 0 && !isEmployeeStatus(evt) && evt.source !== 'start-plan'
        ? '<div class="calendar-event-card-rsvp">' +
          '<span class="calendar-rsvp-pill calendar-rsvp-pill-accepted" title="Zusagen"><span class="material-symbols-rounded" aria-hidden="true">check_circle</span>' + summary.accepted + '</span>' +
          '<span class="calendar-rsvp-pill calendar-rsvp-pill-tentative" title="Vielleicht"><span class="material-symbols-rounded" aria-hidden="true">help</span>' + summary.tentative + '</span>' +
          '<span class="calendar-rsvp-pill calendar-rsvp-pill-declined" title="Absagen"><span class="material-symbols-rounded" aria-hidden="true">cancel</span>' + summary.declined + '</span>' +
          '<span class="calendar-rsvp-pill calendar-rsvp-pill-pending" title="Ausstehend"><span class="material-symbols-rounded" aria-hidden="true">schedule</span>' + summary.pending + '</span>' +
          '</div>'
        : '';

      card.innerHTML = '' +
        '<div class="calendar-event-card-head">' +
        '<span class="calendar-event-tag" style="border-color:' + meta.color + ';color:' + meta.color + '"><span class="material-symbols-rounded" aria-hidden="true">' + meta.icon + '</span>' + escapeHtml(meta.label) + '</span>' +
        '<span class="calendar-event-date">' + escapeHtml(eventDateLabel(evt)) + '</span>' +
        '</div>' +
        '<h3>' + escapeHtml(evt.title || 'Termin') + '</h3>' +
        '<div class="calendar-event-meta">' + escapeHtml(evt.allDay ? 'Ganztag' : ((evt.startTime ? evt.startTime : '') + (evt.endTime ? (' - ' + evt.endTime) : ''))) + '</div>' +
        rsvpBlock +
        '<div class="calendar-event-details">' + details.join('') + '</div>';

      card.addEventListener('click', function () {
        if (evt.source === 'start-plan') openStartPlanProject(evt.projectId);
        else openEventDetailsModal(evt.id);
      });

      if (evt.source === 'start-plan') {
        var openProjectBtn = document.createElement('button');
        openProjectBtn.type = 'button';
        openProjectBtn.className = 'btn btn-secondary calendar-plan-open-project';
        openProjectBtn.textContent = 'Projekt öffnen';
        openProjectBtn.addEventListener('click', function (event) {
          event.stopPropagation();
          openStartPlanProject(evt.projectId);
        });
        card.appendChild(openProjectBtn);
      }

      if (evt.source === 'task') {
        var task = getCalendarTask(evt);
        var deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'btn btn-danger calendar-task-delete';
        deleteBtn.textContent = 'Aufgabe löschen';
        deleteBtn.disabled = !canDeleteCalendarTask(task);
        deleteBtn.title = !task ? 'Zugehoerige Aufgabe nicht gefunden' : (deleteBtn.disabled ? 'Keine Berechtigung zum Löschen dieser Aufgabe' : 'Aufgabe und zugehörige Kalendereinträge löschen');
        deleteBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          deleteCalendarTask(evt);
        });
        card.appendChild(deleteBtn);
      }

      listEl.appendChild(card);
    });
  }

  function buildActivitySummaryHtml(activities) {
    var uniqueTaskIds = Object.create(null);
    var uniqueEmployeeIds = Object.create(null);
    var completedCount = 0;
    var progressTotal = 0;
    var progressCount = 0;

    activities.forEach(function (activity) {
      if (activity.taskId) uniqueTaskIds[activity.taskId] = true;
      (activity.assigneeIds || (activity.assigneeId ? [activity.assigneeId] : [])).forEach(function (id) { uniqueEmployeeIds[id] = true; });
      if (activity.type === 'completed') completedCount += 1;
      if (typeof activity.progress === 'number' && isFinite(activity.progress)) {
        progressTotal += clampProgress(activity.progress);
        progressCount++;
      }
    });

    var avgProgress = progressCount ? Math.round(progressTotal / progressCount) + '%' : '–';

    return '' +
      '<article class="calendar-activity-summary">' +
      '<div class="calendar-activity-summary-item"><span>Eintraege</span><strong>' + activities.length + '</strong></div>' +
      '<div class="calendar-activity-summary-item"><span>Aufgaben</span><strong>' + Object.keys(uniqueTaskIds).length + '</strong></div>' +
      '<div class="calendar-activity-summary-item"><span>Mitarbeiter</span><strong>' + Object.keys(uniqueEmployeeIds).length + '</strong></div>' +
      '<div class="calendar-activity-summary-item"><span>Erledigt</span><strong>' + completedCount + '</strong></div>' +
      '<div class="calendar-activity-summary-item"><span>Ø Fortschritt</span><strong>' + avgProgress + '</strong></div>' +
      '</article>';
  }

  function renderActivityList(viewDate, activities, workflowDays) {
    var listEl = document.getElementById('calendar-events-list');
    if (!listEl) return;
    listEl.innerHTML = '';

    workflowDays = workflowDays || buildWorkflowDays(activities, getCalendarEvents(), getCommitEventDates());
    var monthDates = Object.keys(workflowDays).filter(function (date) { return isDateInMonth(date, viewDate); }).sort().reverse();
    var monthActivities = [];
    monthDates.forEach(function (date) { monthActivities = monthActivities.concat(workflowDays[date].activities); });

    var heading = document.createElement('div');
    heading.className = 'calendar-events-list-heading';
    heading.textContent = 'Arbeitsfluss im ' + getMonthLabel(viewDate) + (getSelectedEmployeeName() ? ' - ' + getSelectedEmployeeName() : '');
    listEl.appendChild(heading);

    if (!monthDates.length) {
      var empty = document.createElement('div');
      empty.className = 'calendar-empty-state';
      empty.textContent = selectedEmployeeId
        ? (selectedEmployeeId === UNASSIGNED_FILTER_VALUE
          ? 'Es gibt in diesem Monat keine Aktivitaeten fuer nicht zugewiesene Aufgaben.'
          : 'Fuer den ausgewaehlten Mitarbeiter wurden in diesem Monat keine Task-Aktivitaeten erfasst.')
        : 'Fuer diesen Monat wurden noch keine Task-Aktivitaeten erfasst.';
      listEl.appendChild(empty);
      return;
    }

    listEl.insertAdjacentHTML('beforeend', buildActivitySummaryHtml(monthActivities));

    renderWorkflowGraph(listEl, monthDates, workflowDays);
  }

  var GRAPH_LANE_COLORS = ['var(--accent-blue)', 'var(--accent-green)', 'var(--accent-purple)', 'var(--accent-yellow)', 'var(--accent-cyan, #22b8cf)', 'var(--accent-red)'];

  // Farben aus der Team-Kalender-Legende (Reihenfolge wie dort); Zuordnung pro ID stabil, damit Namen ueber alle Zeilen gleich gefaerbt sind
  var GRAPH_ENTITY_COLORS = ['var(--accent-blue)', 'var(--accent-red)', 'var(--accent-green)', 'var(--accent-purple)', 'var(--accent-cyan, #22b8cf)', 'var(--accent-yellow)'];
  var GRAPH_TYPE_ORDER = ['created', 'started', 'progress', 'status-change', 'reassigned', 'updated', 'completed'];
  var graphHiddenKeys = new Set();
  var graphLegendCollapsed = false;

  // Mitarbeiter: Eintrag bleibt sichtbar, solange mindestens ein beteiligter Mitarbeiter eingeblendet ist
  function isGraphRowHidden(row) {
    var employeeKeys = [];
    var hidden = row.filters.some(function (key) {
      if (key.indexOf('employee:') === 0) { employeeKeys.push(key); return false; }
      return graphHiddenKeys.has(key);
    });
    return hidden || (employeeKeys.length > 0 && employeeKeys.every(function (key) { return graphHiddenKeys.has(key); }));
  }

  function graphEntityColor(key) {
    var str = String(key || '');
    var hash = 0;
    for (var i = 0; i < str.length; i++) hash = (hash * 31 + str.charCodeAt(i)) | 0;
    return GRAPH_ENTITY_COLORS[Math.abs(hash) % GRAPH_ENTITY_COLORS.length];
  }

  // Jedes Projekt erhaelt nach seiner Position in der Projektliste eine feste Legendenfarbe
  function getGraphProjectColor(projectId) {
    if (!projectId) return 'var(--text-muted)';
    var projects = window.DataLayer && window.DataLayer.getProjects ? window.DataLayer.getProjects() || [] : [];
    var index = projects.findIndex(function (p) { return p && String(p.id) === String(projectId); });
    return index >= 0 ? GRAPH_ENTITY_COLORS[index % GRAPH_ENTITY_COLORS.length] : graphEntityColor('proj-' + projectId);
  }

  function getGraphTaskLabels(task) {
    var values = task && Array.isArray(task.labels) ? task.labels : [];
    if (!values.length) return [];
    var all = window.DataLayer && window.DataLayer.getLabels ? window.DataLayer.getLabels() || [] : [];
    return values.map(function (value) {
      var label = (Array.isArray(all) ? all : []).find(function (l) { return l && (String(l.id) === String(value) || l.name === value); });
      var name = String((label && label.name) || value || '').trim();
      if (!name) return null;
      var color = label && /^#[0-9a-f]{6}$/i.test(label.color || '') ? label.color : graphEntityColor('label-' + name);
      return { name: name, color: color };
    }).filter(Boolean);
  }

  function renderGraphMeta(parts) {
    return parts.map(function (part) {
      if (part.color) {
        return '<span class="calendar-gitgraph-entity is-' + part.kind + '" style="--entity-color:' + part.color + '" title="' + escapeHtml(part.title) + '">' + escapeHtml(part.text) + '</span>';
      }
      return '<span class="calendar-gitgraph-meta-text">' + escapeHtml(part.text) + '</span>';
    }).join('');
  }

  function graphMetaParts(time, employeeIds, projectId, status) {
    var parts = [];
    if (time) parts.push({ kind: 'time', text: time });
    if (employeeIds.length) {
      employeeIds.forEach(function (id) {
        parts.push({ kind: 'employee', text: getEmployeeName(id), title: 'Mitarbeiter: ' + getEmployeeName(id), color: graphEntityColor('emp-' + id) });
      });
    } else {
      parts.push({ kind: 'employee-none', text: 'Nicht zugewiesen' });
    }
    var projectName = getProjectLabel(projectId, '');
    if (projectName) parts.push({ kind: 'project', text: projectName, title: 'Projekt: ' + projectName, color: getGraphProjectColor(projectId) });
    if (status) parts.push({ kind: 'status', text: status });
    return parts;
  }

  function openWorkflowGraphRow(row) {
    var task = row.taskId && getTasks().find(function (item) { return String(item.id) === String(row.taskId); });
    if (task) {
      if (window.KanbanBoard && typeof window.KanbanBoard.openTaskDetail === 'function') {
        window.KanbanBoard.openTaskDetail(task.id, row.sha ? { sha: row.sha } : undefined);
      } else {
        openTaskFlowModal(task.id, row.date);
      }
      return;
    }
    if (row.eventId) {
      openEventDetailsModal(row.eventId);
      return;
    }
    alert('Die zu diesem Eintrag gehoerende Aufgabe ist nicht mehr verfuegbar.');
  }

  function getGraphTaskContext(task, tasksById, dependentsById) {
    if (!task || !task.id) return [];
    var context = [];
    var subtasks = Array.isArray(task.subtasks) ? task.subtasks : [];
    if (subtasks.length) {
      var done = subtasks.filter(function (subtask) { return subtask && (subtask.done || subtask.completed); }).length;
      var names = subtasks.map(function (subtask) {
        var title = typeof subtask === 'string' ? subtask : (subtask && subtask.title) || 'Teilaufgabe';
        return (subtask && (subtask.done || subtask.completed) ? 'Erledigt: ' : 'Offen: ') + title;
      });
      context.push({ text: 'Teilaufgaben ' + done + '/' + subtasks.length, title: 'Aktueller Stand · ' + names.join(' · ') });
      names.slice(0, 2).forEach(function (name) { context.push({ text: name, title: 'Teilaufgabe · aktueller Stand: ' + name }); });
      if (names.length > 2) context.push({ text: '+' + (names.length - 2) + ' weitere', title: 'Weitere Teilaufgaben: ' + names.slice(2).join(' · ') });
    }
    var dependencies = Array.isArray(task.dependencyTaskIds) ? task.dependencyTaskIds.map(String).filter(Boolean) : [];
    var dependents = dependentsById[String(task.id)] || [];
    var isChain = !!task.dependsOnPrevious || dependents.some(function (item) { return item.dependsOnPrevious; });
    if (isChain) {
      var sequence = Number(task.sequenceIndex);
      context.push({ text: 'Kettenaufgabe' + (Number.isInteger(sequence) && sequence > 0 ? ' · Reihenfolge ' + sequence : ''), title: 'Aktuelle Aufgabenverkettung' });
    }
    if (dependencies.length) {
      var predecessorNames = dependencies.map(function (id) {
        return tasksById[id] ? tasksById[id].title || 'Aufgabe' : 'Nicht verfuegbare Aufgabe (' + id + ')';
      });
      context.push({ text: dependencies.length === 1 ? 'Voraussetzung: ' + predecessorNames[0] : dependencies.length + ' Voraussetzungen', title: 'Aktuelle Voraussetzungen: ' + predecessorNames.join(', ') });
    } else if (task.dependsOnPrevious) {
      context.push({ text: 'Vorgaenger nicht verknuepft', title: 'Die Aufgabe ist als Folgeaufgabe markiert, aber kein Vorgaenger ist hinterlegt.' });
    }
    if (dependents.length) {
      context.push({ text: dependents.length === 1 ? 'Folgeaufgabe: ' + (dependents[0].title || 'Aufgabe') : dependents.length + ' Folgeaufgaben',
        title: 'Aktuell abhaengige Aufgaben: ' + dependents.map(function (item) { return item.title || 'Aufgabe'; }).join(', ') });
    }
    if (task.blocked || task.dependencyBlocked) {
      context.push({ text: 'Blockiert', title: 'Aktuell blockiert' + (task.blockedReason || task.dependencyBlockReason ? ': ' + (task.blockedReason || task.dependencyBlockReason) : '') });
    }
    return context;
  }

  function renderWorkflowGraph(listEl, monthDates, workflowDays) {
    var rows = [];
    var laneIndex = Object.create(null);
    var lanes = [];
    var tasksById = Object.create(null);
    var dependentsById = Object.create(null);
    getTasks().forEach(function (task) {
      if (!task || !task.id) return;
      tasksById[String(task.id)] = task;
      (Array.isArray(task.dependencyTaskIds) ? task.dependencyTaskIds : []).forEach(function (id) {
        id = String(id);
        if (!id) return;
        if (!dependentsById[id]) dependentsById[id] = [];
        if (dependentsById[id].indexOf(task) < 0) dependentsById[id].push(task);
      });
    });

    function laneFor(taskId, projectId, title, fallbackKey) {
      var key = taskId ? 'task:' + String(taskId) : 'event:' + fallbackKey;
      if (laneIndex[key] === undefined) {
        var task = taskId ? tasksById[String(taskId)] : null;
        laneIndex[key] = lanes.length;
        lanes.push({
          first: Infinity, last: -1, slot: 0, color: GRAPH_LANE_COLORS[0],
          title: (task && task.title) || title || getProjectLabel(projectId, '') || 'Ohne Aufgabe'
        });
      }
      return laneIndex[key];
    }

    monthDates.forEach(function (dateKey) {
      var day = workflowDays[dateKey];
      var employees = Object.create(null);
      var completed = 0;
      day.activities.forEach(function (a) {
        (a.assigneeIds || (a.assigneeId ? [a.assigneeId] : [])).forEach(function (id) { employees[id] = true; });
        if (a.type === 'completed') completed += 1;
      });
      rows.push({ head: true, html: '<strong>' + escapeHtml(getDisplayDate(dateKey)) + '</strong>' +
        '<span>' + day.activities.length + ' Aktivitaeten</span>' +
        (day.commits.length ? '<span>' + day.commits.length + ' Commits</span>' : '') +
        '<span>' + Object.keys(employees).length + ' Mitarbeiter</span><span>' + completed + ' erledigt</span>' });

      day.items.forEach(function (item) {
        if (item.commitGroup) {
          item.events.forEach(function (event) {
            var commitTask = event.taskId ? tasksById[String(event.taskId)] : null;
            var commitPrefix = 'task-' + String(event.taskId || '') + '-github-commit-';
            var eventId = String(event.id || '');
            var sha = event.taskId && eventId.indexOf(commitPrefix) === 0 ? eventId.slice(commitPrefix.length) : '';
            var commitPid = item.projectId || '';
            rows.push({
              laneArgs: [event.taskId, item.projectId, '', eventId || dateKey + ':' + rows.length], color: getActivityTypeMeta('github-commit').color, commit: true,
              filters: ['kind:commit', 'project:' + commitPid, 'employee:' + (event.commitEmployeeId || '')],
              title: String(event.title || 'GitHub-Commit').replace(/^GitHub-Commit:\s*/, ''),
              badge: 'Commit', meta: graphMetaParts(event.startTime, event.commitEmployeeId ? [event.commitEmployeeId] : [], item.projectId, ''),
              labels: getGraphTaskLabels(commitTask),
              taskId: event.taskId, eventId: event.id, sha: sha, date: dateKey,
              projectId: commitPid, employeeIds: event.commitEmployeeId ? [String(event.commitEmployeeId)] : []
            });
          });
          return;
        }
        var typeMeta = getActivityTypeMeta(item.type);
        var ids = Array.isArray(item.assigneeIds) && item.assigneeIds.length ? item.assigneeIds : (item.assigneeId ? [item.assigneeId] : []);
        var total = clampProgress(item.progress);
        rows.push({
          laneArgs: [item.taskId, item.projectId, item.taskTitle], color: typeMeta.color,
          filters: ['kind:activity', 'type:' + (item.type || 'updated'), 'project:' + (item.projectId || '')]
            .concat(ids.length ? ids.map(function (id) { return 'employee:' + id; }) : ['employee:']),
          title: item.taskTitle || 'Aufgabe', badge: typeMeta.label,
          meta: graphMetaParts(item.calendarTime || getDisplayTime(item.updatedAt), ids, item.projectId, getTaskStatusLabel(item.status)),
          labels: getGraphTaskLabels(item.taskId ? tasksById[String(item.taskId)] : null),
          taskId: item.taskId, date: dateKey, projectId: item.projectId || '',
          employeeIds: ids.map(String),
          progress: item.type === 'github-commit' || typeof item.progress !== 'number' ? null : total,
          gain: item.completionRecord ? null : Math.max(0, total - clampProgress(item.dayStartProgress))
        });
      });
    });

    var stats = Object.create(null);
    rows.forEach(function (row) {
      if (row.head) return;
      row.projectIds = [String(row.projectId || '')];
      var task = row.taskId && tasksById[String(row.taskId)];
      row.taskContext = getGraphTaskContext(task, tasksById, dependentsById);
      if (task && Array.isArray(task.projectIds)) task.projectIds.forEach(function (id) {
        id = String(id);
        if (id && row.projectIds.indexOf(id) < 0) row.projectIds.push(id);
      });
      row.filters.forEach(function (key) { stats[key] = (stats[key] || 0) + 1; });
    });
    var visibleRows = rows.filter(function (row) { return row.head || !isGraphRowHidden(row); });
    // Tageskoepfe ohne sichtbare Eintraege entfallen
    rows = visibleRows.filter(function (row, i) { return !row.head || (visibleRows[i + 1] && !visibleRows[i + 1].head); });
    rows.forEach(function (row) {
      if (!row.head) row.lane = laneFor.apply(null, row.laneArgs);
    });

    rows.forEach(function (row, i) {
      if (row.lane === undefined) return;
      var l = lanes[row.lane];
      l.first = Math.min(l.first, i);
      l.last = Math.max(l.last, i);
    });

    // Spuren wiederverwenden, sobald eine Aufgabe abgeschlossen ist (wie bei git log --graph), damit der Graph schmal bleibt
    var slotEnds = [];
    lanes.slice().sort(function (a, b) { return a.first - b.first; }).forEach(function (lane) {
      var slot = slotEnds.findIndex(function (end) { return end < lane.first; });
      if (slot < 0) slot = slotEnds.length;
      slotEnds[slot] = Math.max(slotEnds[slot] === undefined ? -1 : slotEnds[slot], lane.last);
      lane.slot = slot;
      lane.color = GRAPH_LANE_COLORS[slot % GRAPH_LANE_COLORS.length];
    });
    var slotCount = Math.max(1, slotEnds.length);

    var signature = JSON.stringify([rows, lanes.map(function (l) { return [l.slot, l.title, l.first, l.last]; }), stats, Array.from(graphHiddenKeys)]);
    if (workflowGraphCache && workflowGraphCache.signature === signature) {
      listEl.appendChild(workflowGraphCache.node);
      return;
    }

    var wrapper = document.createElement('div');
    wrapper.className = 'calendar-gitgraph-wrap';
    wrapper.appendChild(buildGraphLegend(stats));
    if (!rows.length) {
      var emptyState = document.createElement('div');
      emptyState.className = 'calendar-empty-state';
      emptyState.textContent = 'Keine Eintraege fuer die gewaehlten Legendenfilter.';
      wrapper.appendChild(emptyState);
      workflowGraphCache = { signature: signature, node: wrapper };
      listEl.appendChild(wrapper);
      return;
    }
    var graph = document.createElement('div');
    graph.className = 'calendar-gitgraph';
    graph.style.setProperty('--graph-lanes', slotCount);
    var firstNodeRow = rows.findIndex(function (r) { return !r.head; });
    var graphEntries = [];
    var explorer = document.createElement('section');
    explorer.className = 'calendar-gitgraph-explorer';
    explorer.setAttribute('aria-label', 'Zusammenhaenge im Arbeitsfluss');
    var pinned = null;

    function projectIdsFor(row) {
      return row.projectIds;
    }

    function matches(row, selection) {
      if (!selection) return false;
      if (selection.kind === 'task') return !!row.taskId && String(row.taskId) === selection.id;
      if (selection.kind === 'project') return projectIdsFor(row).indexOf(selection.id) !== -1;
      if (selection.kind === 'employee') return selection.id ? row.employeeIds.indexOf(selection.id) !== -1 : !row.employeeIds.length;
      return selection.kind === 'date' && row.date === selection.id;
    }

    function highlight(selection) {
      graphEntries.forEach(function (entry) {
        var match = matches(entry.row, selection);
        entry.el.classList.toggle('is-related', match);
        entry.el.classList.toggle('is-unrelated', !!selection && !match);
      });
    }

    function renderExplorer(row) {
      explorer.innerHTML = '';
      var heading = document.createElement('div');
      heading.className = 'calendar-gitgraph-explorer-heading';
      heading.textContent = row ? 'Zusammenhaenge erkunden' : 'Zusammenhaenge erkunden · Eintrag beruehren oder fokussieren';
      explorer.appendChild(heading);
      var description = document.createElement('p');
      description.className = 'calendar-gitgraph-explorer-description';
      description.textContent = row
        ? row.title + ' · ' + getDisplayDate(row.date) + ' · ' + row.badge
        : 'Eintrag beruehren oder fokussieren, um Aufgabe, Projekt, Mitarbeiter oder Tag hervorzuheben. Ein Klick oeffnet die Aufgabe oder das Ereignis.';
      explorer.appendChild(description);
      if (!row) return;
      var controls = document.createElement('div');
      controls.className = 'calendar-gitgraph-explorer-controls';
      function addChoice(kind, id, label, title) {
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'calendar-gitgraph-explore-choice';
        button.textContent = label;
        button.title = title;
        button.setAttribute('aria-pressed', pinned && pinned.kind === kind && pinned.id === id ? 'true' : 'false');
        button.addEventListener('click', function () {
          pinned = { kind: kind, id: id, label: label };
          highlight(pinned);
          renderExplorer(row);
          var next = explorer.querySelector('[aria-pressed="true"]');
          if (next) next.focus();
        });
        controls.appendChild(button);
      }
      if (row.taskId) addChoice('task', String(row.taskId), 'Aufgabe', 'Alle sichtbaren Eintraege dieser Aufgabe hervorheben');
      projectIdsFor(row).forEach(function (id) {
        addChoice('project', id, 'Projekt: ' + (getProjectLabel(id, 'Unbekanntes Projekt') || 'Ohne Projekt'),
          'Sichtbare Eintraege dieses Projekts hervorheben; weitere Projektzuordnungen entsprechen dem aktuellen Aufgabenstand');
      });
      (row.employeeIds.length ? row.employeeIds : ['']).forEach(function (id) {
        addChoice('employee', id, 'Mitarbeiter: ' + (id ? getEmployeeName(id) : 'Nicht zugewiesen'),
          'Sichtbare Eintraege mit dieser historischen Zuordnung hervorheben');
      });
      addChoice('date', row.date, 'Tag: ' + getDisplayDate(row.date), 'Sichtbare Eintraege dieses Tages hervorheben');
      var reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'calendar-gitgraph-explore-reset';
      reset.textContent = 'Hervorhebung loesen';
      reset.disabled = !pinned;
      reset.addEventListener('click', function () {
        pinned = null;
        highlight(null);
        renderExplorer(row);
        var firstChoice = explorer.querySelector('button');
        if (firstChoice) firstChoice.focus();
      });
      controls.appendChild(reset);
      explorer.appendChild(controls);
      if (pinned) {
        var matching = graphEntries.filter(function (entry) { return matches(entry.row, pinned); });
        var dates = matching.map(function (entry) { return entry.row.date; }).sort();
        var summary = document.createElement('p');
        summary.className = 'calendar-gitgraph-explorer-summary';
        summary.setAttribute('role', 'status');
        summary.textContent = pinned.label + ': ' + matching.length + ' von ' + graphEntries.length + ' sichtbaren Eintraegen' +
          (dates.length ? ' · ' + getDisplayDate(dates[0]) + (dates[0] !== dates[dates.length - 1] ? ' – ' + getDisplayDate(dates[dates.length - 1]) : '') : '');
        explorer.appendChild(summary);
      }
      var note = document.createElement('small');
      note.className = 'calendar-gitgraph-explorer-note';
      note.textContent = 'Nur sichtbare Eintraege im gewaehlten Monat. Weitere Projektzuordnungen zeigen den aktuellen Aufgabenstand; Mitarbeiterzuordnungen stammen aus der jeweiligen Aktivitaet.';
      explorer.appendChild(note);
    }

    rows.forEach(function (row, i) {
      var el = document.createElement(row.head ? 'div' : 'button');
      el.className = 'calendar-gitgraph-row' + (row.head ? ' calendar-gitgraph-day' : '');
      el.style.setProperty('--row-index', Math.min(i, 30));
      if (!row.head) {
        el.type = 'button';
        var openLabel = row.taskId && tasksById[String(row.taskId)] ? (row.commit ? 'Aufgabe und Commit oeffnen' : 'Aufgabe oeffnen') : (row.eventId ? 'Ereignis oeffnen' : 'Aufgabe oeffnen');
        el.title = openLabel + (row.taskContext.length ? ' · Aktueller Aufgabenstand: ' + row.taskContext.map(function (item) { return item.title; }).join(' · ') : '');
        el.setAttribute('aria-label', row.title + ', ' + row.badge + ', ' + getDisplayDate(row.date) +
          (row.taskContext.length ? '. Aktueller Aufgabenstand: ' + row.taskContext.map(function (item) { return item.title; }).join('. ') : '') + '. ' + openLabel + '.');
        el.addEventListener('click', function () { openWorkflowGraphRow(row); });
        el.addEventListener('mouseenter', function () {
          if (!pinned) { highlight(row.taskId ? { kind: 'task', id: String(row.taskId) } : null); renderExplorer(row); }
        });
        el.addEventListener('mouseleave', function () { if (!pinned) highlight(null); });
        el.addEventListener('focus', function () {
          if (!pinned) highlight(row.taskId ? { kind: 'task', id: String(row.taskId) } : null);
          renderExplorer(row);
        });
        el.addEventListener('blur', function () { if (!pinned) highlight(null); });
        graphEntries.push({ row: row, el: el });
      }
      var details = document.createElement('span');
      details.className = 'calendar-gitgraph-details';
      if (!row.head) {
        details.style.setProperty('--lane-color', lanes[row.lane].color);
        details.innerHTML = '<span class="calendar-gitgraph-meta">' + renderGraphMeta(row.meta) + '</span>' +
          (lanes.length > 1 && lanes[row.lane].title !== row.title ? '<span class="calendar-gitgraph-lane-chip" title="' + escapeHtml(lanes[row.lane].title) + '">' + escapeHtml(lanes[row.lane].title) + '</span>' : '');
      }
      el.appendChild(details);
      var rail = document.createElement('span');
      rail.className = 'calendar-gitgraph-rail';
      rail.setAttribute('aria-hidden', 'true');
      var rowLane = row.lane === undefined ? null : lanes[row.lane];
      for (var si = 0; si < slotCount; si++) {
        var cell = document.createElement('span');
        cell.className = 'calendar-gitgraph-lane';
        var covering = lanes.find(function (lane, idx) { return lane.slot === this && i >= lane.first && i <= lane.last; }, si);
        cell.style.setProperty('--lane-color', GRAPH_LANE_COLORS[si % GRAPH_LANE_COLORS.length]);
        if (covering) {
          cell.classList.add('is-open');
          if (i === covering.first) cell.classList.add('is-last-row');
          if (i === covering.last) cell.classList.add('is-first-row');
        }
        if (rowLane && rowLane.slot === si) {
          var node = document.createElement('i');
          node.className = 'calendar-gitgraph-node' + (row.commit ? ' is-commit' : '') + (i === firstNodeRow ? ' is-latest' : '');
          node.style.setProperty('--node-color', row.color);
          cell.appendChild(node);
        }
        rail.appendChild(cell);
      }
      el.appendChild(rail);

      var body = document.createElement('span');
      body.className = 'calendar-gitgraph-body';
      if (row.head) {
        body.innerHTML = row.html;
      } else {
        body.style.setProperty('--node-color', row.color);
        body.innerHTML = '<span class="calendar-gitgraph-badge">' + escapeHtml(row.badge) + '</span>' +
          '<span class="calendar-gitgraph-title">' + escapeHtml(row.title) + '</span>' +
          (row.labels && row.labels.length
            ? '<span class="calendar-gitgraph-labels" aria-label="Labels">' + row.labels.map(function (label) {
              return '<span class="calendar-gitgraph-label" style="--label-color:' + label.color + '" title="Label: ' + escapeHtml(label.name) + '">' + escapeHtml(label.name) + '</span>';
            }).join('') + '</span>' : '') +
          (row.progress !== undefined && row.progress !== null
            ? '<span class="calendar-gitgraph-progress" title="Gesamt ' + row.progress + '%' + (row.gain === null ? '' : ' | Plus +' + row.gain + '%') + '"><span style="width:' + row.progress + '%"></span></span>' : '') +
          (row.taskContext.length ? '<span class="calendar-gitgraph-task-context"><span class="calendar-gitgraph-context-caption">Aktuell</span>' +
            row.taskContext.map(function (item) {
              return '<span class="calendar-gitgraph-context-chip" title="' + escapeHtml(item.title) + '">' + escapeHtml(item.text) + '</span>';
            }).join('') + '</span>' : '');
      }
      el.appendChild(body);
      graph.appendChild(el);
    });
    renderExplorer(null);
    wrapper.appendChild(explorer);
    wrapper.appendChild(graph);
    workflowGraphCache = { signature: signature, node: wrapper };
    listEl.appendChild(wrapper);
  }

  var workflowGraphCache = null;

  function sortedGraphKeys(stats, prefix, nameFor) {
    var keys = Object.keys(stats).filter(function (key) { return key.indexOf(prefix) === 0; });
    graphHiddenKeys.forEach(function (key) { if (key.indexOf(prefix) === 0 && keys.indexOf(key) < 0) keys.push(key); });
    return keys.sort(function (a, b) {
      var an = a === prefix ? '\uffff' : nameFor(a.slice(prefix.length));
      var bn = b === prefix ? '\uffff' : nameFor(b.slice(prefix.length));
      return String(an).localeCompare(String(bn));
    });
  }

  function buildGraphLegend(stats) {
    stats = stats || {};
    var legend = document.createElement('div');
    legend.className = 'calendar-gitgraph-legend' + (graphLegendCollapsed ? ' is-collapsed' : '');
    var allFilterKeys = [];

    function applyFilter() { renderCalendar(currentViewDate); }

    var header = document.createElement('div');
    header.className = 'calendar-gitgraph-legend-header';
    var toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'calendar-gitgraph-legend-toggle';
    toggle.setAttribute('aria-expanded', graphLegendCollapsed ? 'false' : 'true');
    toggle.innerHTML = '<span class="material-symbols-rounded" aria-hidden="true">expand_more</span><span>Legende &amp; Filter</span>' +
      (graphHiddenKeys.size ? '<span class="calendar-gitgraph-legend-badge" title="Ausgeblendete Keys">' + graphHiddenKeys.size + ' ausgeblendet</span>' : '');
    toggle.addEventListener('click', function () {
      graphLegendCollapsed = !graphLegendCollapsed;
      legend.classList.toggle('is-collapsed', graphLegendCollapsed);
      toggle.setAttribute('aria-expanded', graphLegendCollapsed ? 'false' : 'true');
    });
    header.appendChild(toggle);
    legend.appendChild(header);

    var body = document.createElement('div');
    body.className = 'calendar-gitgraph-legend-body';
    legend.appendChild(body);

    function addGroup(title) {
      var group = document.createElement('div');
      group.className = 'calendar-gitgraph-legend-group';
      var heading = document.createElement('span');
      heading.className = 'calendar-gitgraph-legend-group-title';
      heading.textContent = title;
      group.appendChild(heading);
      body.appendChild(group);
      return group;
    }

    function addQuickButton(parent, label, icon, onClick, disabled) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'calendar-gitgraph-quick';
      btn.innerHTML = '<span class="material-symbols-rounded" aria-hidden="true">' + icon + '</span>' + escapeHtml(label);
      if (disabled) btn.disabled = true;
      btn.addEventListener('click', onClick);
      parent.appendChild(btn);
    }

    function addFilterKey(parent, key, label, demoHtml, color) {
      allFilterKeys.push(key);
      var isActive = !graphHiddenKeys.has(key);
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'calendar-gitgraph-key is-filter' + (isActive ? ' active' : '');
      btn.dataset.filterKey = key;
      btn.style.setProperty('--legend-color', color);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      btn.title = label + (isActive ? ' ausblenden' : ' einblenden');
      btn.innerHTML = demoHtml + '<span>' + escapeHtml(label) + '</span><span class="calendar-gitgraph-key-count">' + (stats[key] || 0) + '</span>';
      btn.addEventListener('click', function () {
        if (graphHiddenKeys.has(key)) graphHiddenKeys.delete(key);
        else graphHiddenKeys.add(key);
        applyFilter();
      });
      parent.appendChild(btn);
    }

    function addStaticKey(parent, html) {
      var span = document.createElement('span');
      span.className = 'calendar-gitgraph-key';
      span.innerHTML = html;
      parent.appendChild(span);
    }

    var quick = addGroup('Schnellfilter');

    var typeGroup = addGroup('Eintraege');
    addFilterKey(typeGroup, 'kind:activity', 'Aktivitaet', '<i class="calendar-gitgraph-node-demo"></i>', 'var(--accent-blue)');
    addFilterKey(typeGroup, 'kind:commit', 'Commit', '<i class="calendar-gitgraph-node-demo is-commit"></i>', 'var(--accent-green)');
    var types = GRAPH_TYPE_ORDER.slice();
    Object.keys(stats).forEach(function (key) {
      var type = key.indexOf('type:') === 0 ? key.slice(5) : null;
      if (type && types.indexOf(type) < 0) types.push(type);
    });
    types.forEach(function (type) {
      var key = 'type:' + type;
      if (!stats[key] && !graphHiddenKeys.has(key) && ['created', 'started', 'progress', 'completed'].indexOf(type) < 0) return;
      var meta = getActivityTypeMeta(type);
      addFilterKey(typeGroup, key, meta.label, '<i class="calendar-gitgraph-node-demo" style="--node-color:' + meta.color + '"></i>', meta.color);
    });

    var projectGroup = addGroup('Projekte');
    var projectKeys = sortedGraphKeys(stats, 'project:', function (id) { return getProjectLabel(id, 'Unbekanntes Projekt'); });
    projectKeys.forEach(function (key) {
      var pid = key.slice(8);
      var color = getGraphProjectColor(pid);
      addFilterKey(projectGroup, key, pid ? getProjectLabel(pid, 'Unbekanntes Projekt') : 'Ohne Projekt', '<i class="calendar-gitgraph-project-demo" style="--entity-color:' + color + '"></i>', color);
    });

    var employeeGroup = addGroup('Mitarbeiter');
    var employeeKeys = sortedGraphKeys(stats, 'employee:', getEmployeeName);
    employeeKeys.forEach(function (key) {
      var eid = key.slice(9);
      var color = eid ? graphEntityColor('emp-' + eid) : 'var(--text-muted)';
      addFilterKey(employeeGroup, key, eid ? getEmployeeName(eid) : 'Nicht zugewiesen', '<i class="calendar-gitgraph-employee-demo" style="--entity-color:' + color + '"></i>', color);
    });

    addQuickButton(quick, 'Alle anzeigen', 'visibility', function () {
      graphHiddenKeys.clear();
      applyFilter();
    }, !graphHiddenKeys.size);
    addQuickButton(quick, 'Alle ausblenden', 'visibility_off', function () {
      allFilterKeys.forEach(function (key) { graphHiddenKeys.add(key); });
      applyFilter();
    }, allFilterKeys.every(function (key) { return graphHiddenKeys.has(key); }));
    addQuickButton(quick, 'Alle Projekte', 'folder_open', function () {
      Array.from(graphHiddenKeys).forEach(function (key) { if (key.indexOf('project:') === 0) graphHiddenKeys.delete(key); });
      applyFilter();
    }, !projectKeys.some(function (key) { return graphHiddenKeys.has(key); }));

    var visibleEmployees = employeeKeys.filter(function (key) { return !graphHiddenKeys.has(key); });
    var selectedEmployeeKey = visibleEmployees.length === 1 && employeeKeys.length > 1 ? visibleEmployees[0] : '';
    var select = document.createElement('select');
    select.className = 'calendar-gitgraph-employee-select';
    select.setAttribute('aria-label', 'Nach Mitarbeiter filtern');
    select.innerHTML = '<option value="">Alle Mitarbeiter</option>' + employeeKeys.map(function (key) {
      var eid = key.slice(9);
      return '<option value="' + escapeHtml(key) + '"' + (key === selectedEmployeeKey ? ' selected' : '') + '>Nur ' + escapeHtml(eid ? getEmployeeName(eid) : 'Nicht zugewiesen') + '</option>';
    }).join('');
    select.value = selectedEmployeeKey;
    select.addEventListener('change', function () {
      var chosen = select.value;
      Array.from(graphHiddenKeys).forEach(function (key) { if (key.indexOf('employee:') === 0) graphHiddenKeys.delete(key); });
      if (chosen) employeeKeys.forEach(function (key) { if (key !== chosen) graphHiddenKeys.add(key); });
      applyFilter();
    });
    var selectWrap = document.createElement('label');
    selectWrap.className = 'calendar-gitgraph-quick-select';
    selectWrap.innerHTML = '<span class="material-symbols-rounded" aria-hidden="true">person_search</span>';
    selectWrap.appendChild(select);
    quick.appendChild(selectWrap);

    var info = addGroup('Darstellung');
    addStaticKey(info, '<i class="calendar-gitgraph-lane-demo"></i> Spur');
    addStaticKey(info, '<span class="calendar-gitgraph-label" style="--label-color:var(--accent-green)">Label</span>');
    addStaticKey(info, '<span class="calendar-gitgraph-progress calendar-gitgraph-progress-demo"><span></span></span> Fortschrittsbalken');
    addStaticKey(info, 'Neueste oben &middot; Klick auf Key = filtern');
    return legend;
  }

  window.openCalendarEventEditor = function (eventId) {
    openEventEditorModal(eventId);
  };

  window.saveCalendarEvent = function () {
    try {
      var auth = getAuthManager();
      var titleEl = document.getElementById('evt-title');
      var dateEl = document.getElementById('evt-date');
      var endDateEl = document.getElementById('evt-end-date');
      var startEl = document.getElementById('evt-start-time');
      var endEl = document.getElementById('evt-end-time');
      var typeEl = document.getElementById('evt-type');
      var locationEl = document.getElementById('evt-location');
      var descriptionEl = document.getElementById('evt-description');
      var projectEl = document.getElementById('evt-project');
      var allDayEl = document.getElementById('evt-all-day');
      var idEl = document.getElementById('evt-id');
      var createdAtEl = document.getElementById('evt-created-at');

      var title = titleEl ? titleEl.value.trim() : '';
      if (!title) {
        alert('Titel erforderlich');
        return;
      }

      var attendeeIds = [];
      getAttendeeCheckboxes().forEach(function (cb) {
        if (cb.checked) attendeeIds.push(cb.value);
      });

      var existingId = idEl ? idEl.value : '';
      var existingEvent = existingId ? window.DataLayer.getCalendarEventById(existingId) : null;
      if (existingId && !existingEvent) {
        alert('Der Termin wurde nicht gefunden.');
        return;
      }
      var type = typeEl ? typeEl.value : 'meeting';
      var status = type === 'sick' || type === 'home-office' || (type === 'holiday' && (!existingEvent || existingEvent.type !== 'holiday' || existingEvent.employeeStatus === true));
      var date = dateEl ? dateEl.value : '';
      var endDate = endDateEl ? endDateEl.value : '';
      var allDay = allDayEl && allDayEl.checked;
      if (!date) {
        alert('Bitte ein Beginn-Datum auswaehlen.');
        return;
      }
      if (endDate && endDate < date) {
        alert('Das Enddatum darf nicht vor dem Beginn liegen.');
        return;
      }
      if (endDate && endDate > date && !allDay) {
        alert('Mehrtägige Einträge muessen ganztägig sein.');
        return;
      }
      if (!allDay && startEl.value && endEl.value && endEl.value <= startEl.value) {
        alert('Die Endzeit muss nach der Startzeit liegen.');
        return;
      }
      if (status && !attendeeIds.length) {
        alert('Bitte mindestens einen Mitarbeiter auswaehlen.');
        return;
      }

      var payload = {
        title: type === 'sick' ? 'Krankmeldung' : title,
        date: date,
        startDate: date,
        endDate: endDate || '',
        type: type,
        employeeStatus: status,
        projectId: type !== 'sick' && projectEl && projectEl.value ? projectEl.value : null,
        location: type !== 'sick' && locationEl ? locationEl.value.trim() : '',
        videoconf: type === 'videoconference' && window.VideoConf ? window.VideoConf.readEditor() : null,
        description: type !== 'sick' && descriptionEl ? descriptionEl.value.trim() : '',
        startTime: !allDay && startEl ? startEl.value : '',
        endTime: !allDay && endEl ? endEl.value : '',
        allDay: !!allDay,
        attendeeIds: attendeeIds,
        createdAt: createdAtEl && createdAtEl.value ? createdAtEl.value : new Date().toISOString()
      };

      if (existingId) {
        payload = Object.assign({}, existingEvent, payload);
        payload.id = existingId;
        if (auth && typeof auth.canEditCalendarEvent === 'function') {
          if (!auth.canEditCalendarEvent(existingEvent)) {
            alert('Dieser Termin kann nur gelesen werden.');
            return;
          }
        }
        // Bestehende Antworten der weiterhin eingeladenen Teilnehmer uebernehmen
        payload.createdByEmployeeId = existingEvent && existingEvent.createdByEmployeeId || '';
        var previousResponses = existingEvent && existingEvent.responses && typeof existingEvent.responses === 'object' ? existingEvent.responses : {};
        var nextResponses = {};
        if (!status && !isEmployeeStatus(existingEvent)) {
          attendeeIds.forEach(function (id) {
            if (previousResponses[id]) nextResponses[id] = previousResponses[id];
          });
        }
        payload.responses = nextResponses;
        if (!window.DataLayer.updateCalendarEvent(payload)) {
          alert('Der Termin konnte nicht gespeichert werden.');
          return;
        }

        var newAttendees = attendeeIds.filter(function (id) {
          return isEmployeeStatus(existingEvent) || getEventParticipants(existingEvent).indexOf(String(id)) === -1;
        });
        if (newAttendees.length && !status) {
          pushNotification('calendar', 'Termineinladung "' + title + '" am ' + getDisplayDate(payload.date) + ' an: ' + newAttendees.map(getEmployeeName).join(', '));
        }
      } else {
        if (auth && typeof auth.canCreateCalendarEvent === 'function' && !auth.canCreateCalendarEvent()) {
          alert('Gastnutzer koennen keine Termine anlegen.');
          return;
        }
        var currentUser = getCurrentUser();
        if (currentUser) payload.createdByEmployeeId = String(currentUser.id);
        payload.responses = {};
        if (!window.DataLayer.createCalendarEvent(payload)) {
          alert('Der Termin konnte nicht gespeichert werden.');
          return;
        }
        if (attendeeIds.length && !status) {
          pushNotification('calendar', 'Neuer Termin "' + title + '" am ' + getDisplayDate(payload.date) + ' - Einladung an: ' + attendeeIds.map(getEmployeeName).join(', '));
        }
      }

      closeModal();
      renderCalendar(currentViewDate);
    } catch (err) {
      console.error('[Save Event]', err);
      alert('Der Termin konnte nicht gespeichert werden.');
    }
  };

  window.deleteCalendarEvent = function () {
    try {
      var auth = getAuthManager();
      var idEl = document.getElementById('evt-id');
      var existingId = idEl ? idEl.value : '';
      if (existingId && window.DataLayer.deleteCalendarEvent) {
        if (auth && typeof auth.canEditCalendarEvent === 'function') {
          var existingEvent = window.DataLayer.getCalendarEventById(existingId);
          if (!auth.canEditCalendarEvent(existingEvent)) {
            alert('Dieser Termin kann nicht geloescht werden.');
            return;
          }
        }
        if (!window.DataLayer.deleteCalendarEvent(existingId)) {
          alert('Der Termin konnte nicht geloescht werden.');
          return;
        }
      }
      closeModal();
      renderCalendar(currentViewDate);
    } catch (err) {
      console.error('[Delete Event]', err);
      alert('Der Termin konnte nicht geloescht werden.');
    }
  };

  window.closeModal = function () {
    var overlay = document.getElementById('modal-overlay');
    var content = document.getElementById('modal-content');
    if (overlay) overlay.classList.add('hidden');
    if (content) {
      content.removeAttribute('data-modal-owner');
      content.removeAttribute('data-prevent-overlay-close');
      content.removeAttribute('data-prevent-escape-close');
      content.innerHTML = '';
    }
  };

  function closeModal() {
    window.closeModal();
  }

  function escapeICSText(value) {
    return String(value || '')
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r?\n/g, '\\n');
  }

  function formatICSDateTime(dateStr, timeStr) {
    var compactDate = String(dateStr || '').replace(/-/g, '');
    if (timeStr && /^\d{2}:\d{2}$/.test(timeStr)) {
      return compactDate + 'T' + timeStr.replace(':', '') + '00';
    }
    return compactDate;
  }

  function exportICS() {
    try {
      var events = filterEventsByType(filterEventsByEmployee(filterAppointmentEvents(getCalendarEvents())));
      if (!events.length) {
        alert('Keine Events zum Exportieren.');
        return;
      }

      var stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
      var lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Projekt-Dashboard//DE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];

      events.forEach(function (evt) {
        var dateStr = evt.date || evt.startDate;
        if (!dateStr) return;
        var hasTime = !evt.allDay && evt.startTime;

        lines.push('BEGIN:VEVENT');
        lines.push('UID:' + escapeICSText(evt.id || ('evt-' + Math.random().toString(36).slice(2))) + '@projekt-dashboard');
        lines.push('DTSTAMP:' + stamp);
        if (hasTime) {
          lines.push('DTSTART:' + formatICSDateTime(dateStr, evt.startTime));
          if (evt.endTime) lines.push('DTEND:' + formatICSDateTime(dateStr, evt.endTime));
        } else {
          lines.push('DTSTART;VALUE=DATE:' + formatICSDateTime(dateStr));
          if (evt.endDate && evt.endDate >= dateStr) {
            var exclusiveEnd = new Date(evt.endDate + 'T12:00:00');
            exclusiveEnd.setDate(exclusiveEnd.getDate() + 1);
            lines.push('DTEND;VALUE=DATE:' + formatICSDateTime(getISODate(exclusiveEnd)));
          }
        }
        lines.push('SUMMARY:' + escapeICSText(evt.title || 'Termin'));
        if (evt.location) lines.push('LOCATION:' + escapeICSText(evt.location));
        var exportDescription = evt.description || '';
        if (isEmployeeStatus(evt)) {
          exportDescription = 'Mitarbeiter: ' + getEventParticipants(evt).map(getEmployeeName).join(', ') + (exportDescription ? '\n' + exportDescription : '');
        }
        if (exportDescription) lines.push('DESCRIPTION:' + escapeICSText(exportDescription));
        if (evt.type === 'videoconference' && evt.videoconf && window.VideoConf) {
          var vcLinks = window.VideoConf.buildLinks(evt.videoconf);
          if (vcLinks) lines.push('URL:' + escapeICSText(vcLinks.invite));
        }
        if (evt.type) lines.push('CATEGORIES:' + escapeICSText(getEventTypeMeta(normalizeEventType(evt.type)).label.toUpperCase()));
        if (!isEmployeeStatus(evt)) getEventParticipants(evt).forEach(function (id) {
          lines.push('ATTENDEE;CN=' + escapeICSText(getEmployeeName(id)) + ':MAILTO:noreply@projekt-dashboard.local');
        });
        lines.push('END:VEVENT');
      });

      lines.push('END:VCALENDAR');
      var ics = lines.join('\r\n');

      var blob = new Blob([ics], { type: 'text/calendar' });
      var url = URL.createObjectURL(blob);
      var link = document.createElement('a');
      link.href = url;
      link.download = 'kalender.ics';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('[ICS]', err);
    }
  }

  function shiftTimelineWeek(direction) {
    if (currentCalendarMode !== CALENDAR_MODE_TIMELINE || timelineRange !== 'week') return false;
    var base = timelineWeekStart || getWeekStart(currentViewDate);
    timelineWeekStart = new Date(base.getFullYear(), base.getMonth(), base.getDate() + direction * 7);
    renderCalendar(timelineWeekStart);
    return true;
  }

  function setupCalendarNav() {
    var rangeSelect = document.getElementById('cal-timeline-range');
    if (rangeSelect) {
      rangeSelect.addEventListener('change', function () {
        timelineRange = rangeSelect.value === 'week' ? 'week' : 'month';
        if (timelineRange === 'week') {
          var today = new Date();
          timelineWeekStart = getWeekStart(today.getFullYear() === currentViewDate.getFullYear() && today.getMonth() === currentViewDate.getMonth() ? today : currentViewDate);
        }
        renderCalendar(timelineRange === 'week' ? timelineWeekStart : currentViewDate);
      });
    }

    var prev = document.getElementById('cal-prev-month');
    if (prev) {
      prev.addEventListener('click', function () {
        if (shiftTimelineWeek(-1)) return;
        renderCalendar(new Date(currentViewDate.getFullYear(), currentViewDate.getMonth() - 1, 1));
      });
    }

    var next = document.getElementById('cal-next-month');
    if (next) {
      next.addEventListener('click', function () {
        if (shiftTimelineWeek(1)) return;
        renderCalendar(new Date(currentViewDate.getFullYear(), currentViewDate.getMonth() + 1, 1));
      });
    }

    var todayBtn = document.getElementById('cal-today');
    if (todayBtn) {
      todayBtn.addEventListener('click', function () {
        timelineWeekStart = getWeekStart(new Date());
        renderCalendar(new Date());
      });
    }

    var addBtn = document.getElementById('cal-add-event');
    if (addBtn) {
      addBtn.addEventListener('click', function () {
        if (isWorkflowMode()) return;
        openEventEditorModal(null, getISODate(new Date()));
      });
    }

    var exportBtn = document.getElementById('cal-export-ics');
    if (exportBtn) exportBtn.addEventListener('click', exportICS);

    var viewModeSelect = document.getElementById('cal-view-mode');
    if (viewModeSelect) {
      viewModeSelect.addEventListener('change', function () {
        currentCalendarMode = normalizeMode(viewModeSelect.value);
        expandedDaySet.clear();
        expandAllOverflowDays = false;
        renderCalendar(currentViewDate);
      });
    }

    [['cal-project-filter', 'project'], ['cal-status-filter', 'status']].forEach(function (pair) {
      var el = document.getElementById(pair[0]);
      if (!el) return;
      el.addEventListener('change', function () {
        if (pair[1] === 'project') selectedProjectId = el.value || '';
        else selectedStatus = el.value || '';
        renderCalendar(currentViewDate);
      });
    });

    var employeeFilter = document.getElementById('cal-employee-filter');
    if (employeeFilter) {
      employeeFilter.addEventListener('change', function () {
        selectedEmployeeId = employeeFilter.value || '';
        expandedDaySet.clear();
        expandAllOverflowDays = false;
        renderCalendar(currentViewDate);
      });
    }

    var planToggle = document.getElementById('cal-show-start-plans');
    if (planToggle) planToggle.addEventListener('change', function () {
      showStartPlans = !!planToggle.checked;
      renderCalendar(currentViewDate);
    });

    var planProject = document.getElementById('cal-start-plan-project');
    if (planProject) planProject.addEventListener('change', function () {
      selectedStartPlanProject = planProject.value || '';
      renderCalendar(currentViewDate);
    });

    var overflowToggleBtn = document.getElementById('cal-toggle-overflow-days');
    if (overflowToggleBtn) {
      overflowToggleBtn.addEventListener('click', function () {
        expandAllOverflowDays = !expandAllOverflowDays;
        if (expandAllOverflowDays) {
          expandedDaySet.clear();
        }
        renderCalendar(currentViewDate);
      });
    }

    var overlay = document.getElementById('modal-overlay');
    if (overlay) {
      overlay.addEventListener('click', function (event) {
        if (event.target !== overlay) return;
        if (!canCloseSharedModal('overlay')) return;
        closeModal();
      });
    }

    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      if (!canCloseSharedModal('escape')) return;
      closeModal();
    });
  }

  function openEventModal(eventId, defaultDate, modalOptions) {
    openEventEditorModal(eventId, defaultDate, modalOptions);
  }

  document.addEventListener('DOMContentLoaded', function () {
    setupCalendarNav();
    var invitePanel = document.getElementById('calendar-pending-invites');
    if (invitePanel) {
      invitePanel.addEventListener('click', function (event) {
        var respondBtn = event.target.closest('[data-invite-respond]');
        if (respondBtn) {
          respondToEvent(respondBtn.getAttribute('data-invite-id'), respondBtn.getAttribute('data-invite-respond'));
          renderPendingInvites();
          return;
        }
        var openBtn = event.target.closest('[data-invite-open]');
        if (openBtn) openEventDetailsModal(openBtn.getAttribute('data-invite-open'));
      });
    }
    renderCalendar(currentViewDate);
  });

  window.CalendarModule = {
    render: renderCalendar,
    getProjectColor: getGraphProjectColor,
    exportICS: exportICS,
    openModal: openEventModal,
    openDetails: openEventDetailsModal,
    respond: respondToEvent,
    applyInviteUrgency: applyInviteUrgency,
    getTimelineEventMeta: function (event) {
      if (event.source === 'github-commit') return getActivityTypeMeta('github-commit');
      return getEventTypeMeta(normalizeEventType(event.type || 'meeting'));
    },
    setMode: function (mode) {
      currentCalendarMode = normalizeMode(mode);
      renderCalendar(currentViewDate);
    }
  };
})();
