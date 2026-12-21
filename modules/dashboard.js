(function() {
  'use strict';

  var blockerFilterState = {
    scope: 'active',
    target: 'all',
    projectId: 'all',
    sort: 'newest'
  };
  
  // --- Module: Time Display ---
  var timeDisplayModule = {
    init: function(containerId) {
      this.container = document.getElementById(containerId);
      if (!this.container) return;
      
      this.updateTime();
      this.attachEventListeners();
      
      // Initial render
      this.render();
    },
    
    updateTime: function() {
      const now = new Date();
      const timeString = now.toLocaleTimeString('de-DE', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      });
      this.container.textContent = timeString;
    },
    
    render: function() {
      if (this.container) {
        this.container.textContent = this.getTimeString();
      }
    },
    
    getTimeString: function() {
      const now = new Date();
      const timeString = now.toLocaleTimeString('de-DE', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      });
      return timeString;
    },
    
    attachEventListeners: function() {
      // Event listeners for time updates
      window.addEventListener('resize', this.updateTime);
      window.addEventListener('scroll', this.updateTime);
      window.addEventListener('mousemove', this.updateTime);
      window.addEventListener('wheel', this.updateTime);
      
      // Initial call
      this.updateTime();
    },
  };
  var BLOCKER_FILTER_STORAGE_KEY = 'pd_dashboard_blocker_filters';
  var teamChatReplyToId = '';
  var teamChatScrollToBottom = false;
  var teamChatPlaceholder = null;
  var teamChatHistoryDate = '';
  var teamChatReadObserver = null;

  function readSavedBlockerFilterState() {
    try {
      if (!window.localStorage) return null;
      var raw = window.localStorage.getItem(BLOCKER_FILTER_STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      return parsed;
    } catch (_err) {
      return null;
    }
  }

  function writeSavedBlockerFilterState() {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(BLOCKER_FILTER_STORAGE_KEY, JSON.stringify(blockerFilterState));
      }
    } catch (_err) {}
  }

  function restoreBlockerFilterState() {
    var saved = readSavedBlockerFilterState();
    if (!saved) return;
    Object.keys(blockerFilterState).forEach(function(key) {
      if (Object.prototype.hasOwnProperty.call(saved, key)) {
        blockerFilterState[key] = String(saved[key] || '');
      }
    });
  }

  function ensureDepartmentNoticeHost() {
    var dashboardPage = document.getElementById('dashboard');
    if (!dashboardPage) return null;
    var host = document.getElementById('dashboard-department-notices');
    if (host) return host;

    host = document.createElement('section');
    host.id = 'dashboard-department-notices';
    host.className = 'dashboard-notice-zone';

    var header = dashboardPage.querySelector('.section-header');
    if (header && header.nextSibling) {
      dashboardPage.insertBefore(host, header.nextSibling);
    } else {
      dashboardPage.appendChild(host);
    }
    return host;
  }

  function ensureDashboardBlockerHost() {
    var dashboardPage = document.getElementById('dashboard');
    if (!dashboardPage) return null;
    var host = document.getElementById('dashboard-blocker-zone');
    if (host) return host;

    host = document.createElement('section');
    host.id = 'dashboard-blocker-zone';
    host.className = 'dashboard-notice-zone dashboard-blocker-zone hidden';

    var statsGrid = dashboardPage.querySelector('.overview-grid');
    if (statsGrid && statsGrid.nextSibling) {
      dashboardPage.insertBefore(host, statsGrid.nextSibling);
    } else {
      dashboardPage.appendChild(host);
    }
    return host;
  }

  function formatDateTime(iso) {
    if (!iso) return 'n/a';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return 'n/a';
    return date.toLocaleString('de-DE', { hour12: false });
  }

  function formatDate(iso) {
    if (!iso) return 'n/a';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return 'n/a';
    return date.toLocaleDateString('de-DE');
  }

  function formatBlockerDuration(from, until) {
    var start = Date.parse(from || '');
    var end = until === undefined ? Date.now() : Date.parse(until || '');
    if (isNaN(start) || isNaN(end) || end < start) return 'Nicht verfügbar';
    var seconds = Math.floor((end - start) / 1000);
    var days = Math.floor(seconds / 86400);
    var hours = Math.floor((seconds % 86400) / 3600);
    var minutes = Math.floor((seconds % 3600) / 60);
    seconds %= 60;
    return (days ? days + (days === 1 ? ' Tag ' : ' Tage ') : '') +
      String(hours).padStart(2, '0') + ':' + String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0');
  }

  function updateBlockerTimers(host) {
    if (!host) return;
    host.querySelectorAll('[data-blocker-start]').forEach(function(timer) {
      timer.textContent = formatBlockerDuration(timer.getAttribute('data-blocker-start'));
    });
  }

  function getAuthManager() {
    return window.AuthManager || null;
  }

  function getDashboardProjects() {
    var projects = (window.DataLayer.getProjects() || []).slice();
    var auth = getAuthManager();
    if (!auth) return projects;

    // Alle Mitarbeiter, unabhängig von ihrer Rolle, sollen auf dem Dashboard
    // die komplette Projektübersicht sehen. Nur Gäste bleiben auf Sichtbarkeit
    // des Auth-Systems beschränkt.
    if (typeof auth.getMode === 'function') {
      var mode = auth.getMode();
      if (mode === 'guest') return projects;
      if (mode === 'employee' || mode === 'admin' || mode === 'setup') return projects;
    }

    if (typeof auth.getVisibleProjects === 'function') {
      return auth.getVisibleProjects(projects);
    }
    return projects;
  }

  function clampProjectProgress(value, fallback) {
    var number = Number(value);
    if (!isFinite(number)) number = Number(fallback);
    if (!isFinite(number)) number = 0;
    number = Math.round(number);
    if (number < 0) number = 0;
    if (number > 100) number = 100;
    return number;
  }

  function getRoleColor(role) {
    var value = String(role || '').trim().toLowerCase();
    if (value === 'admin' || value === 'administrator') return '#ef4444';
    if (value === 'manager' || value === 'lead' || value === 'leitung') return '#8b5cf6';
    if (value === 'developer' || value === 'entwickler' || value === 'engineer') return '#3b82f6';
    if (value === 'designer' || value === 'design') return '#ec4899';
    if (value === 'qa' || value === 'tester' || value === 'test') return '#f59e0b';
    if (value === 'devops' || value === 'ops') return '#10b981';
    return '#6b7280';
  }

  function getProjectProgressPercent(project) {
    var tasks = (window.DataLayer && typeof window.DataLayer.getTasks === 'function' ? window.DataLayer.getTasks() : []).filter(function(task) {
      return task && window.DataLayer.isTaskLinkedToProject(task, project.id);
    });

    var doneCount = tasks.filter(function(task) {
      return String(task.status || '').toLowerCase() === 'done';
    }).length;
    var totalCount = tasks.length;
    var ratio = totalCount ? Math.round((doneCount / totalCount) * 100) : 0;

    if (typeof project.progress === 'number' && !isNaN(project.progress)) {
      return clampProjectProgress(project.progress, ratio);
    }

    var status = String(project && project.status || '').toLowerCase();
    if (status === 'done') return 100;
    if (status === 'blocked') return Math.max(0, Math.min(100, Math.round(ratio * 0.7)));
    return ratio;
  }

  function getProjectProgressEmployees(tasks, includeHistory) {
    var employees = (window.DataLayer && typeof window.DataLayer.getEmployees === 'function' ? window.DataLayer.getEmployees() : []) || [];
    var employeesById = {};
    employees.forEach(function(employee) {
      if (employee && employee.id) employeesById[String(employee.id)] = employee;
    });

    var employeeIds = [];
    (tasks || []).forEach(function(task) {
      if (!task) return;
      var taskEmployeeIds = Array.isArray(task.assigneeIds) ? task.assigneeIds.slice() : [];
      taskEmployeeIds.push(task.assigneeId, task.employeeId);
      if (includeHistory) {
        (Array.isArray(task.history) ? task.history : []).forEach(function(entry) {
          if (!entry) return;
          taskEmployeeIds.push(entry.actorId, entry.assigneeId, entry.employeeId);
          if (Array.isArray(entry.assigneeIds)) taskEmployeeIds = taskEmployeeIds.concat(entry.assigneeIds);
        });
      }
      taskEmployeeIds.forEach(function(id) {
        var key = String(id || '').trim();
        if (key && employeesById[key] && employeeIds.indexOf(key) === -1) employeeIds.push(key);
      });
    });

    return employeeIds.map(function(id) { return employeesById[id]; });
  }

  function getDefaultEmployeeAvatarDataUrl(employee) {
    var name = String((employee && employee.name) || 'Mitarbeiter').trim() || 'Mitarbeiter';
    var roleColor = employee && employee.role ? getRoleColor(employee.role) : '#5ba6ff';
    var svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40" aria-label="' + escapeHtml(name) + '">',
      '<defs>',
      '<linearGradient id="employeeAvatarGradient" x1="0%" y1="0%" x2="100%" y2="100%">',
      '<stop offset="0%" stop-color="' + roleColor + '"/>',
      '<stop offset="100%" stop-color="#1f2937"/>',
      '</linearGradient>',
      '</defs>',
      '<rect width="40" height="40" rx="20" fill="url(#employeeAvatarGradient)"/>',
      '<circle cx="20" cy="15" r="6.25" fill="rgba(255,255,255,0.9)"/>',
      '<path d="M12 31c1.8-5.1 6.2-8 8-8s6.2 2.9 8 8" fill="rgba(255,255,255,0.9)"/>',
      '</svg>'
    ].join('');
    return 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg);
  }

  function renderProjectProgressEmployees(employees, className) {
    if (!employees.length) return '';
    var names = employees.map(function(employee) {
      return String(employee.name || 'Mitarbeiter').trim() || 'Mitarbeiter';
    });
    var avatars = employees.map(function(employee, index) {
      var name = names[index];
      var avatarUrl = getEmployeeAvatarUrl(employee) || getDefaultEmployeeAvatarDataUrl(employee);
      return '<span class="project-progress-contact-avatar" title="' + escapeHtml(name) + '"><img src="' + escapeHtml(avatarUrl) + '" alt="' + escapeHtml(name) + '" /></span>';
    }).join('');
    return '<span class="' + className + '" aria-label="' + escapeHtml(names.join(', ')) + '">' + avatars + '<span class="project-progress-employee-names">' + escapeHtml(names.join(', ')) + '</span></span>';
  }

  function getStatusLabel(project) {
    var status = String(project && project.status || '').toLowerCase();
    if (status === 'planning') return 'Planung';
    if (status === 'active') return 'Aktiv';
    if (status === 'blocked') return 'Blockiert';
    if (status === 'done') return 'Abgeschlossen';
    return status || 'Unbekannt';
  }

  function getStatusBadgeClass(project) {
    var status = String(project && project.status || '').toLowerCase();
    if (status === 'blocked') return 'badge-red';
    if (status === 'done') return 'badge-green';
    if (status === 'active') return 'badge-blue';
    return 'badge-yellow';
  }

  function setHtmlIfChanged(node, html) {
    if (!node) return false;
    var next = String(html || '');
    if (node.innerHTML === next) return false;
    node.innerHTML = next;
    return true;
  }

  function captureDashboardUiState() {
    var dashboard = document.getElementById('dashboard');
    var active = document.activeElement;
    var focusState = null;
    if (dashboard && active && active !== document.body && dashboard.contains(active)) {
      var key = null;
      if (active.id) {
        key = { kind: 'id', value: String(active.id) };
      } else if (active.hasAttribute('data-blocker-filter')) {
        key = { kind: 'blocker-filter', value: String(active.getAttribute('data-blocker-filter') || '') };
      } else if (active.name) {
        key = {
          kind: 'named',
          value: String(active.name),
          tag: String(active.tagName || '').toLowerCase()
        };
      }

      focusState = {
        key: key,
        tag: String(active.tagName || '').toLowerCase(),
        value: (typeof active.value === 'string') ? active.value : null,
        selectionStart: (typeof active.selectionStart === 'number') ? active.selectionStart : null,
        selectionEnd: (typeof active.selectionEnd === 'number') ? active.selectionEnd : null
      };
    }

    var mainContent = document.querySelector('.main-content');
    var teamChat = document.getElementById('chart-task-distribution');
    var teamChatList = teamChat ? teamChat.querySelector('[data-team-chat-messages]') : null;
    var teamChatTarget = teamChat ? teamChat.querySelector('[name="team-chat-target"]') : null;
    var teamChatRequire = teamChat ? teamChat.querySelector('[name="team-chat-require-reply"]') : null;
    var teamChatMessage = teamChat ? teamChat.querySelector('[name="team-chat-message"]') : null;
    var projectDetails = {};
    var projectsContainer = document.getElementById('dashboard-projects-full');
    var scrollAnchor = null;
    if (mainContent && projectsContainer) {
      var mainRect = mainContent.getBoundingClientRect();
      var visibleDetails = Array.prototype.filter.call(
        projectsContainer.querySelectorAll('details[data-project-state-key]'),
        function(node) {
          var rect = node.getBoundingClientRect();
          return rect.bottom > mainRect.top && rect.top < mainRect.bottom;
        }
      );
      var anchor = visibleDetails[0];
      if (anchor) {
        var anchorRect = anchor.getBoundingClientRect();
        scrollAnchor = {
          key: String(anchor.getAttribute('data-project-state-key') || '').trim(),
          offset: anchorRect.top - mainRect.top
        };
      }
    }
    if (projectsContainer) {
      projectsContainer.querySelectorAll('details[data-project-state-key]').forEach(function(node) {
        var key = String(node.getAttribute('data-project-state-key') || '').trim();
        if (!key) return;
        projectDetails[key] = !!node.open;
      });
    }
    return {
      focus: focusState,
      mainScrollTop: mainContent ? mainContent.scrollTop : null,
      mainScrollLeft: mainContent ? mainContent.scrollLeft : null,
      scrollAnchor: scrollAnchor,
      projectDetails: projectDetails,
      teamChat: teamChat ? {
        expanded: teamChat.classList.contains('is-expanded'),
        scrollTop: teamChatList ? teamChatList.scrollTop : 0,
        target: teamChatTarget ? teamChatTarget.value : 'all',
        requireReply: !!(teamChatRequire && teamChatRequire.checked),
        message: teamChatMessage ? teamChatMessage.value : ''
      } : null
    };
  }

  function restoreDashboardUiState(state) {
    if (!state) return;

    var mainContent = document.querySelector('.main-content');
    if (mainContent && state.mainScrollTop !== null) {
      mainContent.scrollTop = Number(state.mainScrollTop) || 0;
      mainContent.scrollLeft = Number(state.mainScrollLeft) || 0;
    }

    if (state.projectDetails && typeof state.projectDetails === 'object') {
      var projectsContainer = document.getElementById('dashboard-projects-full');
      if (projectsContainer) {
        projectsContainer.querySelectorAll('details[data-project-state-key]').forEach(function(node) {
          var key = String(node.getAttribute('data-project-state-key') || '').trim();
          if (!key) return;
          if (Object.prototype.hasOwnProperty.call(state.projectDetails, key)) {
            node.open = !!state.projectDetails[key];
          }
        });
      }
    }

    if (mainContent && state.scrollAnchor && state.scrollAnchor.key) {
      var anchorSelector = 'details[data-project-state-key="' + state.scrollAnchor.key.replace(/"/g, '\\"') + '"]';
      var dashboardProjects = document.getElementById('dashboard-projects-full');
      var restoredAnchor = dashboardProjects ? dashboardProjects.querySelector(anchorSelector) : null;
      if (restoredAnchor) {
        var mainRect = mainContent.getBoundingClientRect();
        var anchorRect = restoredAnchor.getBoundingClientRect();
        mainContent.scrollTop += anchorRect.top - mainRect.top - Number(state.scrollAnchor.offset || 0);
      }
    }

    if (state.teamChat) {
      var teamChat = document.getElementById('chart-task-distribution');
      if (teamChat) {
        setTeamChatExpanded(teamChat, !!state.teamChat.expanded);
        var teamChatList = teamChat.querySelector('[data-team-chat-messages]');
        var teamChatTarget = teamChat.querySelector('[name="team-chat-target"]');
        var teamChatRequire = teamChat.querySelector('[name="team-chat-require-reply"]');
        var teamChatMessage = teamChat.querySelector('[name="team-chat-message"]');
        if (teamChatList) teamChatList.scrollTop = Number(state.teamChat.scrollTop) || 0;
        if (teamChatTarget) teamChatTarget.value = state.teamChat.target || 'all';
        if (teamChatRequire) teamChatRequire.checked = !!state.teamChat.requireReply;
        if (teamChatMessage) teamChatMessage.value = state.teamChat.message || '';
      }
    }

    if (!state.focus || !state.focus.key) return;

    var dashboard = document.getElementById('dashboard');
    if (!dashboard) return;

    var target = null;
    if (state.focus.key.kind === 'id') {
      var byId = document.getElementById(state.focus.key.value);
      if (byId && dashboard.contains(byId)) target = byId;
    } else if (state.focus.key.kind === 'blocker-filter') {
      target = dashboard.querySelector('[data-blocker-filter="' + state.focus.key.value + '"]');
    } else if (state.focus.key.kind === 'named') {
      target = dashboard.querySelector(state.focus.key.tag + '[name="' + state.focus.key.value + '"]');
    }

    if (!target || typeof target.focus !== 'function') return;

    if (state.focus.value !== null && typeof target.value === 'string' && !target.disabled) {
      target.value = state.focus.value;
    }

    if (state.focus.tag === 'select') return;
    if (document.activeElement === target) return;

    try {
      target.focus({ preventScroll: true });
    } catch (_errFocus) {
      target.focus();
    }

    if (typeof target.setSelectionRange === 'function' && typeof state.focus.selectionStart === 'number' && typeof state.focus.selectionEnd === 'number') {
      try {
        target.setSelectionRange(state.focus.selectionStart, state.focus.selectionEnd);
      } catch (_errSelection) {}
    }
  }

  function buildDashboardProjectMirrorHtml() {
    var source = document.getElementById('project-list');
    if (!source) return '';

    var wrapper = document.createElement('div');
    wrapper.innerHTML = source.innerHTML || '';

    // Hosting-Editor und Dashboard-Schalter bleiben der Projektseite vorbehalten.
    wrapper.querySelectorAll('.hosting-editor, .project-dashboard-toggle').forEach(function(node) {
      node.remove();
    });

    wrapper.querySelectorAll('.project-card').forEach(function(card) {
      var hostingHub = card.querySelector('.project-hosting-hub');
      var project = window.DataLayer.getProjectById(card.getAttribute('data-project-id'));
      var projects = window.ProjectsModule;
      if (!hostingHub) return;
      if (project && projects) {
        hostingHub.querySelectorAll('[data-hosting-status]').forEach(function(node) { node.innerHTML = projects.renderDashboardHostingStatus(project); });
        hostingHub.querySelectorAll('[data-hosting-server-summary]').forEach(function(node) { node.innerHTML = projects.renderDashboardHostingServer(project); });
        hostingHub.querySelectorAll('[data-hosting-certificate-summary]').forEach(function(node) { node.innerHTML = projects.renderDashboardHostingCertificate(project); });
      }
      hostingHub.querySelectorAll('[data-action="refresh-hosting-screenshot"]').forEach(function(button) {
        button.remove();
      });
      // Bearbeitung bleibt der Projektseite vorbehalten; ein dort aktiver Reiter faellt auf die Uebersicht zurueck.
      var editActive = !!hostingHub.querySelector('.infohub-panel[data-hosting-edit]:not([hidden])');
      hostingHub.querySelectorAll('[data-hosting-edit]').forEach(function(node) { node.remove(); });
      if (editActive) {
        var overviewPanel = hostingHub.querySelector('[data-infohub-panel="overview"]');
        var overviewTab = hostingHub.querySelector('.infohub-tab[data-tab="overview"]');
        if (overviewPanel) overviewPanel.removeAttribute('hidden');
        if (overviewTab) {
          overviewTab.classList.add('active');
          overviewTab.setAttribute('aria-selected', 'true');
        }
      }
    });

    // Duplicate IDs wuerden Inputs/Labels in zwei Seitenbereichen kollidieren.
    wrapper.querySelectorAll('[id]').forEach(function(node) {
      node.removeAttribute('id');
    });

    // Dashboard zeigt die Projekte als Uebersicht im Lesemodus.
    wrapper.querySelectorAll('input, select, textarea, button').forEach(function(node) {
      if (node.hasAttribute('data-project-select')) return;
      if (node.hasAttribute('data-project-task-dialog')) return;
      if (node.closest('.project-infohub') || node.matches('[data-action="infohub-tab"]')) return;
      if (node.matches('button[data-action="view-hosting-screenshot"]')) {
        node.setAttribute('data-dashboard-hosting-screenshot', node.getAttribute('data-id'));
        node.removeAttribute('data-action');
        node.removeAttribute('data-id');
        return;
      }
      node.disabled = true;
      node.removeAttribute('data-action');
      node.removeAttribute('data-id');
    });

    wrapper.querySelectorAll('[data-action]').forEach(function(node) {
      if (node.closest('.project-infohub') || node.matches('[data-action="infohub-tab"]')) return;
      node.removeAttribute('data-action');
    });

    return wrapper.innerHTML;
  }

  function buildDashboardProjectOverviewLayout(mirrorHtml, selectedId) {
    var wrapper = document.createElement('div');
    wrapper.innerHTML = mirrorHtml || '';

    var rows = [];
    var hiddenCount = 0;
    var allowedIds = [];
    wrapper.querySelectorAll('.project-card').forEach(function(card) {
      var project = window.DataLayer.getProjectById(card.getAttribute('data-project-id'));
      if (project && project.showOnDashboard === false) {
        hiddenCount += 1;
        card.remove();
        return;
      }
      allowedIds.push(card.getAttribute('data-project-id'));
    });
    wrapper.querySelectorAll('[data-project-select]').forEach(function(button) {
      if (allowedIds.indexOf(button.getAttribute('data-project-select')) === -1) button.remove();
    });

    if (!allowedIds.length && hiddenCount) {
      return '<p class="chart-empty">Keine Projekte für das Dashboard ausgewählt. Die Auswahl erfolgt in der Projektübersicht über „Auf Dashboard anzeigen“.</p>';
    }
    if (!allowedIds.length) return '<p class="chart-empty">Keine freigegebenen Projekte vorhanden.</p>';

    var center = wrapper.querySelector('.project-center');
    var nav = wrapper.querySelector('.project-center-nav');
    if (!center || !nav) return '<p class="chart-empty">Projektübersicht konnte nicht geladen werden.</p>';
    var count = nav.querySelector('.project-center-nav-heading span');
    if (count) count.textContent = allowedIds.length + (allowedIds.length === 1 ? ' Projekt' : ' Projekte');
    var activeId = allowedIds.indexOf(selectedId) !== -1 ? selectedId : allowedIds[0];
    if (window.ProjectsModule && typeof window.ProjectsModule.selectProjectCenter === 'function') {
      window.ProjectsModule.selectProjectCenter(wrapper, activeId);
    }

    wrapper.querySelectorAll('.project-card').forEach(function(card) {
      card.querySelectorAll('.project-card-head-main > p.text-muted').forEach(function(node) {
        var text = String(node.textContent || '').trim().toLowerCase();
        if (text === 'aus github importiert') {
          node.remove();
        }
      });

      rows.push(
        '<div class="dashboard-project-row"' + (card.hidden ? ' hidden' : '') + '>'
          +card.outerHTML
        +'</div>'
      );
    });

    return '<div class="project-center dashboard-projects-layout" data-selected-project="' + escapeHtml(activeId) + '">'
      + nav.outerHTML + '<div class="project-center-detail" role="region" aria-label="Projektzentrale">' + rows.join('') + '</div></div>';
  }

  var dashboardProjectOverviewHtml = null;
  function renderDashboardProjectOverview() {
    var container = document.getElementById('dashboard-projects-full');
    if (!container) return;
    if (window.ProjectsModule && typeof window.ProjectsModule.bindInfoHubActions === 'function') {
      window.ProjectsModule.bindInfoHubActions(container);
    }
    if (window.ProjectsModule && typeof window.ProjectsModule.bindProjectSelection === 'function') {
      window.ProjectsModule.bindProjectSelection(container);
    }
    // Eingaben im Projektwissen nicht durch ein Neuzeichnen verwerfen.
    var active = document.activeElement;
    if (active && container.contains(active) && active.closest('.project-infohub') && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return;

    var projectsPage = document.getElementById('projects');
    var projectsPageIsActive = !!(projectsPage && projectsPage.classList.contains('active'));

    // Avoid collapsing expanded project details while the user works on the projects page.
    if (!projectsPageIsActive && window.ProjectsModule && typeof window.ProjectsModule.render === 'function') {
      window.ProjectsModule.render({ fromDashboard: true });
    }

    var currentCenter = container.querySelector('.project-center');
    var selectedId = currentCenter ? currentCenter.getAttribute('data-selected-project') : '';
    var mirrorHtml = buildDashboardProjectMirrorHtml();
    var html = !mirrorHtml.trim()
      ? '<h3>Projekte</h3><p class="chart-empty">Keine freigegebenen Projekte vorhanden.</p>'
      : '<h3>Projekte</h3>' + buildDashboardProjectOverviewLayout(mirrorHtml, selectedId);
    if (dashboardProjectOverviewHtml === html) return;
    setHtmlIfChanged(container, html);
    dashboardProjectOverviewHtml = html;
  }

  function askResolutionText(message, defaultValue) {
    var fallback = String(defaultValue || 'Blocker geloest');
    var quickOptions = [
      'Blocker geloest',
      'Freigabe erhalten',
      'Abhaengigkeit geklaert',
      'Ressourcen wieder verfuegbar'
    ];

    return new Promise(function(resolve) {
      if (!document || !document.body || typeof HTMLDialogElement === 'undefined') {
        try {
          if (typeof window.prompt === 'function') {
            resolve(window.prompt(message, fallback));
            return;
          }
        } catch (_err) {}
        resolve(fallback);
        return;
      }

      var dialog = document.createElement('dialog');
      dialog.className = 'resolution-dialog';
      dialog.style.padding = '1rem';
      dialog.style.border = '1px solid var(--border-color)';
      dialog.style.borderRadius = '0.9rem';
      dialog.style.background = 'var(--bg-card)';
      dialog.style.color = 'var(--text-primary)';
      dialog.style.maxWidth = '520px';
      dialog.style.width = 'min(92vw, 520px)';

      var quickHtml = quickOptions.map(function(item) {
        return '<button type="button" data-quick-resolution="' + escapeHtml(item) + '" class="btn btn-secondary" style="padding:0.35rem 0.6rem;font-size:0.75rem;">' + escapeHtml(item) + '</button>';
      }).join('');

      dialog.innerHTML = ''
        + '<form method="dialog" style="display:grid;gap:0.75rem;">'
        + '  <h3 style="margin:0;font-size:1rem;">' + escapeHtml(message || 'Grund fuer Entblockung') + '</h3>'
        + '  <div style="display:flex;flex-wrap:wrap;gap:0.45rem;">' + quickHtml + '</div>'
        + '  <textarea id="resolution-input" rows="3" placeholder="Grund eingeben" style="width:100%;"></textarea>'
        + '  <div style="display:flex;justify-content:flex-end;gap:0.5rem;">'
        + '    <button type="button" class="btn btn-secondary" data-resolution-cancel>Abbrechen</button>'
        + '    <button type="button" class="btn btn-primary" data-resolution-save>Speichern</button>'
        + '  </div>'
        + '</form>';

      document.body.appendChild(dialog);

      var input = dialog.querySelector('#resolution-input');
      if (input) input.value = fallback;

      function closeWith(value) {
        try { dialog.close(); } catch (_errClose) {}
        if (dialog.parentNode) dialog.parentNode.removeChild(dialog);
        resolve(value);
      }

      dialog.addEventListener('click', function(event) {
        var quick = event.target && event.target.closest ? event.target.closest('[data-quick-resolution]') : null;
        if (quick && input) {
          input.value = quick.getAttribute('data-quick-resolution') || '';
          input.focus();
          return;
        }
        var cancel = event.target && event.target.closest ? event.target.closest('[data-resolution-cancel]') : null;
        if (cancel) {
          closeWith(null);
          return;
        }
        var save = event.target && event.target.closest ? event.target.closest('[data-resolution-save]') : null;
        if (save) {
          var value = String((input && input.value) || '').trim();
          if (!value) {
            alert('Bitte einen Grund angeben oder eine Schnellauswahl waehlen.');
            if (input) input.focus();
            return;
          }
          closeWith(value);
        }
      });

      dialog.addEventListener('cancel', function(event) {
        event.preventDefault();
        closeWith(null);
      });

      dialog.showModal();
      if (input && input.focus) input.focus();
    });
  }

  function getOpenBlockerHistoryEntry(entity) {
    var history = entity && Array.isArray(entity.blockerHistory) ? entity.blockerHistory : [];
    for (var i = history.length - 1; i >= 0; i--) {
      if (!history[i].until) return history[i];
    }
    return null;
  }

  function getBlockerResponsibleNames(blockerTask) {
    if (!blockerTask) return [];
    var ids = (Array.isArray(blockerTask.assigneeIds) ? blockerTask.assigneeIds : []).concat(blockerTask.assigneeId ? [blockerTask.assigneeId] : []);
    var employees = (typeof window.DataLayer.getEmployees === 'function' ? window.DataLayer.getEmployees() : []) || [];
    var names = [];
    ids.forEach(function(id) {
      var employee = employees.find(function(item) { return String(item && item.id) === String(id); });
      var name = employee && employee.name ? employee.name : '';
      if (name && names.indexOf(name) === -1) names.push(name);
    });
    return names;
  }

  function canAnswerBlockerTask(taskId) {
    var task = window.DataLayer.getTaskById(taskId);
    var auth = window.AuthManager;
    if (!task || !task.responseRequirement || !window.TaskResponse) return false;
    return !auth || typeof auth.canEditTask !== 'function' || auth.canEditTask(task);
  }

  function uploadBlockerAnswerFile(files) {
    var file = files[0];
    return fetch('/api/task-attachments', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: file }).then(function(response) {
      if (!response.ok) throw new Error('Upload fehlgeschlagen (HTTP ' + response.status + ').');
      return response.json();
    }).then(function(result) {
      if (!result.url || !/^\/api\/task-attachments\/[0-9a-f]{32}$/.test(result.url)) throw new Error('Ungueltige Upload-Antwort.');
      return { id: window.DataLayer.generateId(), name: file.name, url: result.url, type: file.type || 'application/octet-stream', size: file.size, addedAt: new Date().toISOString() };
    });
  }

  function openBlockerAnswerModal(taskId) {
    var overlay = document.getElementById('modal-overlay');
    var content = document.getElementById('modal-content');
    var task = window.DataLayer.getTaskById(taskId);
    if (!overlay || !content || !task || !canAnswerBlockerTask(taskId)) return;
    content.innerHTML = '<h2>' + escapeHtml(task.title || 'Blocker') + '</h2>' +
      window.TaskResponse.detailHtml(task, true) +
      '<div class="modal-actions"><button type="button" class="btn btn-secondary" id="blocker-answer-close">Schließen</button></div>';
    overlay.classList.remove('hidden');
    function close() {
      overlay.classList.add('hidden');
      content.innerHTML = '';
    }
    document.getElementById('blocker-answer-close').addEventListener('click', close);
    window.TaskResponse.bindDetail(taskId, uploadBlockerAnswerFile, function() {
      close();
      renderDashboardBlockers();
    });
  }

  function getBlockerRows() {
    var tasks = window.DataLayer.getTasks() || [];
    var projects = window.DataLayer.getProjects() || [];
    var blockerTasksById = {};
    var projectById = {};

    projects.forEach(function(project) {
      if (!project || !project.id) return;
      projectById[String(project.id)] = project;
    });

    tasks.forEach(function(task) {
      if (task && task.id && task.isBlocker) blockerTasksById[String(task.id)] = task;
    });

    var rows = [];

    function pushRowFromHistory(targetType, entity, historyEntry) {
      if (!entity) return;
      var blockerTaskId = (historyEntry && historyEntry.blockerTaskId) || entity.blockerTaskId || '';
      var blockerTask = blockerTaskId ? blockerTasksById[String(blockerTaskId)] : null;
      var projectRef = targetType === 'project'
        ? entity
        : (entity.projectId ? projectById[String(entity.projectId)] : null);

      rows.push({
        targetType: targetType,
        targetId: entity.id,
        targetTitle: targetType === 'project' ? (entity.title || entity.name || 'Projekt') : (entity.title || 'Aufgabe'),
        reason: (historyEntry && historyEntry.reason) || entity.blockedReason || '',
        from: (historyEntry && historyEntry.from) || entity.blockedAt || entity.blockedUpdatedAt || entity.updatedAt || entity.createdAt || '',
        until: (historyEntry && historyEntry.until) || '',
        resolution: (historyEntry && historyEntry.resolution) || '',
        active: !historyEntry || !historyEntry.until,
        blockerTaskId: blockerTaskId,
        blockerTaskTitle: (blockerTask && blockerTask.title) || (historyEntry && historyEntry.blockerTitle) || '',
        responsibleNames: getBlockerResponsibleNames(blockerTask),
        answerRequired: !!(blockerTask && blockerTask.responseRequirement),
        answered: !!(blockerTask && window.TaskResponse && window.TaskResponse.hasValidAnswer(blockerTask)),
        projectId: projectRef ? String(projectRef.id || '') : '',
        projectTitle: projectRef ? (projectRef.title || projectRef.name || 'Projekt') : ''
      });
    }

    tasks.forEach(function(task) {
      if (!task || task.isBlocker) return;
      var history = Array.isArray(task.blockerHistory) ? task.blockerHistory : [];
      if (history.length) {
        history.forEach(function(entry) {
          pushRowFromHistory('task', task, entry);
        });
        return;
      }
      if (task.blocked) pushRowFromHistory('task', task, null);
    });

    projects.forEach(function(project) {
      if (!project) return;
      var history = Array.isArray(project.blockerHistory) ? project.blockerHistory : [];
      if (history.length) {
        history.forEach(function(entry) {
          pushRowFromHistory('project', project, entry);
        });
        return;
      }
      if (project.blocked) pushRowFromHistory('project', project, null);
    });

    return rows;
  }

  function applyBlockerFilters(rows) {
    var list = Array.isArray(rows) ? rows.slice() : [];
    var nowTs = Date.now();
    var thresholdTs = nowTs - (30 * 24 * 60 * 60 * 1000);

    if (blockerFilterState.scope === 'active') {
      list = list.filter(function(row) { return !!row.active; });
    } else if (blockerFilterState.scope === 'last30') {
      list = list.filter(function(row) {
        var fromTs = Date.parse(row.from || '');
        var untilTs = Date.parse(row.until || '');
        if (!isNaN(untilTs) && untilTs >= thresholdTs) return true;
        if (!isNaN(fromTs) && fromTs >= thresholdTs) return true;
        return false;
      });
    }

    if (blockerFilterState.target !== 'all') {
      list = list.filter(function(row) {
        return row.targetType === blockerFilterState.target;
      });
    }

    if (blockerFilterState.projectId !== 'all') {
      list = list.filter(function(row) {
        return String(row.projectId || '') === String(blockerFilterState.projectId);
      });
    }

    if (blockerFilterState.sort === 'oldest') {
      list.sort(function(a, b) {
        return String(a.from || '').localeCompare(String(b.from || ''));
      });
    } else if (blockerFilterState.sort === 'longest') {
      list.sort(function(a, b) {
        var aFrom = Date.parse(a.from || '') || nowTs;
        var bFrom = Date.parse(b.from || '') || nowTs;
        var aUntil = Date.parse(a.until || '') || nowTs;
        var bUntil = Date.parse(b.until || '') || nowTs;
        return (bUntil - bFrom) - (aUntil - aFrom);
      });
    } else {
      list.sort(function(a, b) {
        return String(b.from || '').localeCompare(String(a.from || ''));
      });
    }

    return list;
  }

  function buildProjectFilterOptions(rows) {
    var map = {};
    (rows || []).forEach(function(row) {
      if (!row.projectId) return;
      map[row.projectId] = row.projectTitle || 'Projekt';
    });

    var keys = Object.keys(map);
    keys.sort(function(a, b) {
      return String(map[a] || '').localeCompare(String(map[b] || ''));
    });

    return keys.map(function(key) {
      var selected = blockerFilterState.projectId === key ? ' selected' : '';
      return '<option value="' + escapeHtml(key) + '"' + selected + '>' + escapeHtml(map[key]) + '</option>';
    }).join('');
  }

  function renderDashboardBlockers() {
    var host = ensureDashboardBlockerHost();
    if (!host) return;

    var allRows = getBlockerRows();
    var activeRows = allRows.filter(function(row) { return !!row.active; });
    if (!activeRows.length) {
      host.classList.add('hidden');
      setHtmlIfChanged(host, '');
      return;
    }

    var showFilters = activeRows.length > 1;
    var blockers = showFilters ? applyBlockerFilters(allRows) : activeRows;

    var html = '';
    html += '<div class="dashboard-notice-head">';
    html += '  <span class="dashboard-notice-kicker">Blocker-Register</span>';
    html += '  <span class="dashboard-notice-count" title="Angezeigte / alle Einträge" aria-label="' + blockers.length + ' von ' + allRows.length + ' Einträgen angezeigt">' + blockers.length + '/' + allRows.length + '</span>';
    html += '</div>';
    if (showFilters) {
      html += '<div class="dashboard-blocker-controls">';
      html += '  <label>Zeitraum <select data-blocker-filter="scope">';
      html += '    <option value="active"' + (blockerFilterState.scope === 'active' ? ' selected' : '') + '>Aktiv</option>';
      html += '    <option value="last30"' + (blockerFilterState.scope === 'last30' ? ' selected' : '') + '>Letzte 30 Tage</option>';
      html += '    <option value="all"' + (blockerFilterState.scope === 'all' ? ' selected' : '') + '>Alle</option>';
      html += '  </select></label>';
      html += '  <label>Ziel <select data-blocker-filter="target">';
      html += '    <option value="all"' + (blockerFilterState.target === 'all' ? ' selected' : '') + '>Aufgaben + Projekte</option>';
      html += '    <option value="task"' + (blockerFilterState.target === 'task' ? ' selected' : '') + '>Nur Aufgaben</option>';
      html += '    <option value="project"' + (blockerFilterState.target === 'project' ? ' selected' : '') + '>Nur Projekte</option>';
      html += '  </select></label>';
      html += '  <label>Projekt <select data-blocker-filter="projectId">';
      html += '    <option value="all">Alle Projekte</option>';
      html +=      buildProjectFilterOptions(allRows);
      html += '  </select></label>';
      html += '  <label>Sortierung <select data-blocker-filter="sort">';
      html += '    <option value="newest"' + (blockerFilterState.sort === 'newest' ? ' selected' : '') + '>Neueste zuerst</option>';
      html += '    <option value="oldest"' + (blockerFilterState.sort === 'oldest' ? ' selected' : '') + '>Älteste zuerst</option>';
      html += '    <option value="longest"' + (blockerFilterState.sort === 'longest' ? ' selected' : '') + '>Längste Dauer zuerst</option>';
      html += '  </select></label>';
      html += '</div>';
    }

    if (!blockers.length) {
      html += '<p class="text-muted">Keine Einträge für den gewählten Filter.</p>';
      host.classList.remove('hidden');
      setHtmlIfChanged(host, html);
      return;
    }

    html += '<div class="dashboard-notice-list">';

    blockers.forEach(function(item) {
      var canResolve = !!(window.DataLayer && typeof window.DataLayer.canResolveBlocker === 'function' && window.DataLayer.canResolveBlocker({
        targetType: item.targetType,
        targetId: item.targetId,
        blockerTaskId: item.blockerTaskId || ''
      }));
      html += '<article class="dashboard-notice-card ' + (item.active ? 'severity-critical' : 'severity-info') + ' blocker-card">';
      html += '  <header class="dashboard-notice-card-head">';
      html += '    <div class="blocker-card-heading"><span class="blocker-card-type">' + (item.targetType === 'project' ? 'Projekt' : 'Aufgabe') + '</span>';
      html += '    <h3>' + escapeHtml(item.targetTitle) + '</h3></div>';
      html += '    <span class="blocker-card-status ' + (item.active ? 'is-active' : 'is-resolved') + '">' + (item.active ? 'Aktiv' : 'Aufgelöst') + '</span>';
      html += '  </header>';
      html += '  <div class="blocker-card-timing"><div><span class="blocker-card-label">' + (item.active ? 'Blockiert seit' : 'Dauer') + '</span>';
      html += '    <span class="blocker-card-duration"' + (item.active ? ' data-blocker-start="' + escapeHtml(item.from) + '"' : '') + '>' + escapeHtml(item.active ? formatBlockerDuration(item.from) : formatBlockerDuration(item.from, item.until)) + '</span></div>';
      html += '    <div class="blocker-card-dates">Beginn: ' + escapeHtml(formatDateTime(item.from));
      if (!item.active) html += '<br>Ende: ' + escapeHtml(formatDateTime(item.until));
      html += '</div></div>';
      html += '  <details class="blocker-reason-section"><summary><span class="material-symbols-rounded" aria-hidden="true">help</span><span class="blocker-reason-title">Grund</span><span class="material-symbols-rounded blocker-reason-chevron" aria-hidden="true">expand_more</span></summary><p class="blocker-reason-text">' + escapeHtml(item.reason || 'Kein Grund hinterlegt') + '</p></details>';
      html += '  <dl class="blocker-card-details">';
      if (item.projectTitle && item.targetType === 'task') {
        html += '    <div class="blocker-detail blocker-detail-project"><dt>Projekt</dt><dd>' + escapeHtml(item.projectTitle) + '</dd></div>';
      }
      if (item.blockerTaskTitle) {
        html += '    <div class="blocker-detail blocker-detail-blocker"><dt>Blocker</dt><dd>' + escapeHtml(item.blockerTaskTitle) + '</dd></div>';
      }
      if (item.responsibleNames && item.responsibleNames.length) {
        html += '    <div class="blocker-detail blocker-detail-responsible"><dt>Verantwortlich</dt><dd>' + escapeHtml(item.responsibleNames.join(', ')) + '</dd></div>';
      }
      if (item.answerRequired) {
        html += '    <div class="blocker-detail blocker-detail-answer"><dt>Antwort</dt><dd>' + (item.answered ? 'Antwort eingegangen' : 'Antwort erforderlich') + '</dd></div>';
      }
      if (!item.active && item.resolution) {
        html += '    <div class="blocker-detail blocker-detail-resolution"><dt>Auflösung</dt><dd>' + escapeHtml(item.resolution) + '</dd></div>';
      }
      html += '  </dl>';
      html += '  <div class="dashboard-notice-actions">';
      if (item.active && item.answerRequired && canAnswerBlockerTask(item.blockerTaskId)) {
        html += '    <button class="btn btn-primary" type="button" data-answer-blocker="' + escapeHtml(item.blockerTaskId) + '">' + (item.answered ? 'Antwort ändern' : 'Antworten') + '</button>';
      }
      if (item.active) {
        html += '    <button class="btn btn-secondary" type="button" data-resolve-blocker="' + escapeHtml(item.targetType + '::' + item.targetId) + '" ' + (canResolve ? '' : 'disabled') + '>Blocker entfernen</button>';
      }
      html += '  </div>';
      html += '</article>';
    });

    html += '</div>';

    host.classList.remove('hidden');
    setHtmlIfChanged(host, html);
  }

  function updateBlockerFilter(filterName, value) {
    if (!Object.prototype.hasOwnProperty.call(blockerFilterState, filterName)) return;
    blockerFilterState[filterName] = String(value || '');
    writeSavedBlockerFilterState();
    renderDashboardBlockers();
  }

  function getDepartmentNotices() {
    var notifications = window.DataLayer.getNotifications() || [];
    return notifications.filter(function(item) {
      if (!item) return false;
      var type = String(item.type || '').toLowerCase();
      return type === 'department_notice' && !item.read;
    }).sort(function(a, b) {
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
  }

  function renderDepartmentNotices() {
    var host = ensureDepartmentNoticeHost();
    if (!host) return;

    var notices = getDepartmentNotices();
    if (!notices.length) {
      host.classList.add('hidden');
      setHtmlIfChanged(host, '');
      return;
    }

    host.classList.remove('hidden');

    var html = '';
    html += '<div class="dashboard-notice-head">';
    html += '  <span class="dashboard-notice-kicker">Abteilungshinweise</span>';
    html += '  <span class="dashboard-notice-count">' + notices.length + '</span>';
    html += '</div>';
    html += '<div class="dashboard-notice-list">';

    notices.forEach(function(notice) {
      var severity = String(notice.severity || 'info').toLowerCase();
      var title = notice.title || 'Hinweis';
      var message = notice.message || notice.body || '';
      var stamp = notice.createdAt ? new Date(notice.createdAt).toLocaleString('de-DE') : '';
      html += '<article class="dashboard-notice-card severity-' + escapeHtml(severity) + '">';
      html += '  <header class="dashboard-notice-card-head">';
      html += '    <h3>' + escapeHtml(title) + '</h3>';
      html += '    <span class="dashboard-notice-time">' + escapeHtml(stamp) + '</span>';
      html += '  </header>';
      html += '  <p>' + escapeHtml(message) + '</p>';
      html += '  <div class="dashboard-notice-actions">';
      html += '    <button class="btn btn-secondary" type="button" data-dismiss-notice="' + escapeHtml(notice.id) + '">Als gelesen markieren</button>';
      html += '  </div>';
      html += '</article>';
    });

    html += '</div>';
    setHtmlIfChanged(host, html);
  }

  function dismissDepartmentNotice(id) {
    if (!id) return;
    if (window.DataLayer && typeof window.DataLayer.markNotificationRead === 'function') {
      window.DataLayer.markNotificationRead(id);
    }
  }

  function resolveBlockerToken(token) {
    if (!token || !window.DataLayer || typeof window.DataLayer.resolveBlocker !== 'function') return;
    var parts = String(token).split('::');
    if (parts.length !== 2) return;

    var targetType = parts[0];
    var targetId = parts[1];
    if (typeof window.DataLayer.canResolveBlocker === 'function' && !window.DataLayer.canResolveBlocker({
      targetType: targetType,
      targetId: targetId
    })) {
      alert('Blocker koennen nur von Admins oder vom Ersteller des Blockers entfernt werden.');
      return;
    }

    askResolutionText('Warum wurde der Blocker entfernt?', 'Blocker geloest').then(function(resolution) {
      if (resolution === null) return;

      var resolved = window.DataLayer.resolveBlocker({
        targetType: targetType,
        targetId: targetId,
        resolution: String(resolution || '').trim() || 'Blocker geloest',
        at: new Date().toISOString()
      });
      if (!resolved) {
        alert('Blocker konnte nicht entfernt werden (Rechte oder Datenstand).');
      }
    });
  }

  // --- Statistik-Cards rendern ---
  function renderStatsCards() {
    var tasks = window.DataLayer.getTasks();
    var employees = window.DataLayer.getEmployees();

    // Gesamt Tasks
    var elTotal = document.getElementById('stat-tasks-total');
    if (elTotal) {
      setHtmlIfChanged(elTotal, '<h3>Gesamt Tasks</h3><div class="stat-value">' + tasks.length + '</div>');
    }

    // In Progress Count
    var inProgress = tasks.filter(function(t) { return t.status === 'in-progress'; }).length;
    var elProgress = document.getElementById('stat-tasks-progress');
    if (elProgress) {
      setHtmlIfChanged(elProgress, '<h3>In Progress</h3><div class="stat-value">' + inProgress + '</div>');
    }

    // Aktive Mitarbeiter
    var activeEmps = employees.filter(function(e) {
      return e.availability === 'Verfügbar' || e.availability === 'Belastet';
    }).length;
    var elActive = document.getElementById('stat-employees-active');
    if (elActive) {
      setHtmlIfChanged(elActive, '<h3>Aktive Mitarbeiter</h3><div class="stat-value">' + activeEmps + '</div>');
    }

    // Upcoming Deadlines (nächste 7 Tage)
    var now = new Date();
    var weekFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    var upcoming = tasks.filter(function(t) {
      if (!t.dueDate) return false;
      var d = new Date(t.dueDate);
      return d <= weekFromNow && t.status !== 'done';
    }).length;
    var elDeadlines = document.getElementById('stat-upcoming-deadlines');
    if (elDeadlines) {
      setHtmlIfChanged(elDeadlines, '<h3>Deadlines (7d)</h3><div class="stat-value">' + upcoming + '</div>');
    }
  }

  function getProjectProgressDateKey(value) {
    if (!value) return '';
    var parsed = new Date(value);
    if (!isFinite(parsed.getTime())) return '';
    return String(parsed.getFullYear()).padStart(4, '0') + '-' +
      String(parsed.getMonth() + 1).padStart(2, '0') + '-' +
      String(parsed.getDate()).padStart(2, '0');
  }

  var dashboardKnowledge = { runs: [], devRuns: [], changes: [], runsError: '', changesError: '', loading: true };
  var knowledgeRunsPending = false;
  var knowledgeDetailsRefreshNeeded = false;
  var knowledgeChangesPending = false;
  var knowledgeRunsCheckedAt = 0;
  var knowledgeChangesCheckedAt = 0;
  var knowledgeChangesDate = '';
  var knowledgeChangesScope = '';

  function activeKnowledgeProjectIds() {
    return dashboardKnowledge.runs.map(function(run) { return String(run.projectId || ''); })
      .filter(function(id, index, ids) { return id && ids.indexOf(id) === index; }).sort();
  }

  function canViewDashboardKnowledge() {
    var auth = getAuthManager();
    return !!(auth && typeof auth.getMode === 'function' && ['admin', 'management', 'employee'].indexOf(auth.getMode()) !== -1);
  }

  function knowledgeGetJson(url) {
    return fetch(url, { credentials: 'same-origin', cache: 'no-store' }).then(function(response) {
      return response.json().then(function(body) {
        if (!response.ok) throw new Error(body.error || 'HTTP ' + response.status);
        return body;
      });
    });
  }

  function knowledgeLineChanges(before, after) {
    function lines(text) {
      return String(text || '').split(/\r?\n/).map(function(line) { return line.trim(); }).filter(Boolean);
    }
    function difference(left, right) {
      var counts = Object.create(null);
      right.forEach(function(line) { counts[line] = (counts[line] || 0) + 1; });
      return left.filter(function(line) {
        if (counts[line]) { counts[line]--; return false; }
        return true;
      });
    }
    var oldLines = lines(before), newLines = lines(after);
    return { added: difference(newLines, oldLines), removed: difference(oldLines, newLines) };
  }

  function readTodayKnowledgeChanges(project, documentId, name, today) {
    var base = '/api/project-knowledge/history?dashboard=1&projectId=' + encodeURIComponent(project.id) +
      (documentId ? '&documentId=' + encodeURIComponent(documentId) : '');
    return knowledgeGetJson(base).then(function(body) {
      if (!Array.isArray(body.versions)) throw new Error('Ungültige Wissenshistorie.');
      var todayVersions = body.versions.filter(function(version) {
        return getProjectProgressDateKey(version.createdAt) === today;
      });
      if (!todayVersions.length) return null;
      var latest = todayVersions[0];
      var previous = todayVersions.length > 1 ? todayVersions[todayVersions.length - 1] :
        body.versions.find(function(version) { return getProjectProgressDateKey(version.createdAt) < today; });
      function read(version) {
        return version ? knowledgeGetJson(base + '&revision=' + encodeURIComponent(version.id)).then(function(result) {
          if (typeof result.markdown !== 'string') throw new Error('Ungültige Wissensversion.');
          return result.markdown;
        }) : Promise.resolve('');
      }
      return Promise.all([read(previous), read(latest)]).then(function(contents) {
        var changes = knowledgeLineChanges(contents[0], contents[1]);
        if (!changes.added.length && !changes.removed.length) return null;
        return { projectId: String(project.id), documentId: documentId || '', name: name, added: changes.added, removed: changes.removed };
      });
    });
  }

  function refreshDashboardKnowledgeRuns() {
    if (!canViewDashboardKnowledge()) return;
    if (knowledgeRunsPending) { knowledgeDetailsRefreshNeeded = true; return; }
    var container = document.getElementById('chart-progress-bar');
    var includeDetails = container && container.querySelectorAll('[data-knowledge-live][open]').length > 0;
    knowledgeRunsPending = true;
    knowledgeRunsCheckedAt = Date.now();
    var devRuns = knowledgeGetJson('/api/dev/runs').then(function(body) {
      dashboardKnowledge.devRuns = Array.isArray(body.runs) ? body.runs : [];
    }).catch(function() {
      dashboardKnowledge.devRuns = [];
    });
    var knowledgeRuns = knowledgeGetJson('/api/project-knowledge/runs' + (includeDetails ? '?details=1' : '')).then(function(body) {
      if (!Array.isArray(body.runs)) throw new Error('Ungültiger Prozessstatus.');
      dashboardKnowledge.runs = body.runs;
      dashboardKnowledge.runsError = '';
      if (JSON.stringify(activeKnowledgeProjectIds()) !== knowledgeChangesScope) refreshDashboardKnowledgeChanges();
    }).catch(function(error) {
      dashboardKnowledge.runs = [];
      dashboardKnowledge.runsError = error.message || String(error);
    });
    Promise.all([knowledgeRuns, devRuns]).finally(function() {
      knowledgeRunsPending = false;
      if (canViewDashboardKnowledge()) {
        renderProjectProgress();
        renderTeamLoad();
      }
      if (knowledgeDetailsRefreshNeeded) {
        knowledgeDetailsRefreshNeeded = false;
        refreshDashboardKnowledgeRuns();
      }
    });
  }

  function refreshDashboardKnowledgeChanges() {
    if (!canViewDashboardKnowledge() || knowledgeChangesPending) return;
    knowledgeChangesPending = true;
    var today = getProjectProgressDateKey(new Date());
    var activeIds = activeKnowledgeProjectIds();
    var scope = JSON.stringify(activeIds);
    knowledgeChangesCheckedAt = Date.now();
    knowledgeChangesDate = today;
    if (knowledgeChangesScope !== scope || dashboardKnowledge.loading) {
      dashboardKnowledge.changes = [];
      dashboardKnowledge.changesError = '';
      dashboardKnowledge.loading = activeIds.length > 0;
    }
    knowledgeChangesScope = scope;
    var requests = [];
    getDashboardProjects().forEach(function(project) {
      var knowledge = project && project.aiKnowledge;
      if (!knowledge || activeIds.indexOf(String(project.id)) === -1) return;
      if (knowledge.filePath) requests.push(readTodayKnowledgeChanges(project, '', 'Rohdatei', today));
      requests.push(knowledgeGetJson('/api/project-knowledge/document-history?dashboard=1&projectId=' + encodeURIComponent(project.id)).then(function(body) {
        if (!Array.isArray(body.documents)) throw new Error('Ungültige Dokumenthistorie.');
        return Promise.all(body.documents.map(function(document) {
          return readTodayKnowledgeChanges(project, document.id, document.name, today);
        }));
      }));
    });
    Promise.all(requests).then(function(changes) {
      if (scope !== JSON.stringify(activeKnowledgeProjectIds())) return;
      dashboardKnowledge.changes = changes.reduce(function(all, item) {
        return all.concat(Array.isArray(item) ? item : [item]);
      }, []).filter(Boolean);
      dashboardKnowledge.changesError = '';
    }).catch(function(error) {
      if (scope !== JSON.stringify(activeKnowledgeProjectIds())) return;
      dashboardKnowledge.changes = [];
      dashboardKnowledge.changesError = error.message || String(error);
    }).finally(function() {
      knowledgeChangesPending = false;
      dashboardKnowledge.loading = false;
      if (canViewDashboardKnowledge() && scope !== JSON.stringify(activeKnowledgeProjectIds())) refreshDashboardKnowledgeChanges();
      if (canViewDashboardKnowledge()) renderProjectProgress();
    });
  }

  function renderDashboardKnowledgeProgress(projects) {
    if (!canViewDashboardKnowledge()) return '';
    var byId = Object.create(null);
    projects.forEach(function(project) { if (project && project.id) byId[String(project.id)] = project; });
    var runs = dashboardKnowledge.runs.filter(function(run) { return !!run.projectId; });
    var html = '<section class="dashboard-knowledge-progress" aria-label="Aktivitäten im Projektwissen"><div class="dashboard-knowledge-heading"><h4><span class="material-symbols-rounded" aria-hidden="true">auto_awesome</span> Projektwissen</h4>'
      + (runs.length ? '<span class="dashboard-knowledge-count">' + runs.length + ' aktiv</span>' : '') + '</div>';
    if (dashboardKnowledge.runsError) html += '<p role="alert">Prozessstatus nicht verfügbar: ' + escapeHtml(dashboardKnowledge.runsError) + '</p>';
    else if (!runs.length) html += '<p class="dashboard-knowledge-hint">' +
      (knowledgeRunsPending || !knowledgeRunsCheckedAt ? 'Prozessstatus wird geladen …' : 'Keine laufende Projektwissen-Erzeugung oder Wissensaufbau.') + '</p>';
    var activeIds = runs.map(function(run) { return String(run.projectId); }).filter(function(id, index, ids) { return ids.indexOf(id) === index; });
    activeIds.forEach(function(projectId) {
      var projectLoaded = !!byId[projectId];
      var project = byId[projectId] || { id: projectId, name: 'Projekt ' + projectId };
      var color = window.CalendarModule && typeof window.CalendarModule.getProjectColor === 'function'
        ? window.CalendarModule.getProjectColor(projectId) : 'var(--accent-blue)';
      var knowledge = project.aiKnowledge || {}, buildout = knowledge.buildout || {}, steps = buildout.steps || {};
      var done = Object.keys(steps).filter(function(key) { return steps[key] && steps[key].status === 'done'; }).length;
      var scan = buildout.rawScan;
      var name = project.title || project.name || 'Projekt';
      html += '<article class="dashboard-knowledge-project" style="--knowledge-color:' + escapeHtml(color) + '"><div class="dashboard-knowledge-project-head"><strong class="dashboard-knowledge-name"><span aria-hidden="true"></span>' + escapeHtml(name) + '</strong>'
        + '<span class="dashboard-knowledge-live"><span class="material-symbols-rounded dashboard-knowledge-spinner" aria-hidden="true">progress_activity</span> In Arbeit</span></div>';
      runs.filter(function(run) { return String(run.projectId) === projectId; }).forEach(function(run, runIndex) {
        var percent = Math.round(Math.max(0, Math.min(100, Number(run.percent) || 0)));
        var isBuildout = run.kind === 'buildout';
        var isWorkspace = run.kind === 'workspace';
        var runKey = run.displayId || run.runId || JSON.stringify([projectId, runIndex]);
        var elapsed = Math.max(0, Math.floor(Number(run.elapsedSeconds) || 0));
        var elapsedLabel = elapsed < 60 ? elapsed + ' s' : Math.floor(elapsed / 60) + ' min ' + String(elapsed % 60).padStart(2, '0') + ' s';
        var processTitle = isBuildout && run.progressLabel ? String(run.progressLabel).replace(/^Bereich \d+\/\d+ · /, '') : '';
        var workerHtml = run.employeeName ? '<p class="dashboard-knowledge-worker"><span class="material-symbols-rounded" aria-hidden="true">person</span>'
          + (isWorkspace ? 'Bearbeitet von ' : 'Gestartet von ') + '<strong>' + escapeHtml(run.employeeName) + '</strong></p>' : '';
        if (isWorkspace) {
          html += '<div class="dashboard-knowledge-run"><p class="dashboard-knowledge-run-kind">Arbeit am Projektwissen</p>' + workerHtml
            + '<div class="dashboard-knowledge-run-meta"><span>' + escapeHtml(run.progressLabel || '') + '</span><strong>' + percent + ' %</strong></div>'
            + '<div class="dashboard-knowledge-track" role="progressbar" aria-label="Fortschritt der Wissensbereiche ' + escapeHtml(name) + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + percent + '"><span style="width:' + percent + '%"></span></div>'
            + '<p class="dashboard-knowledge-status">' + escapeHtml(run.message || 'Projektwissen geöffnet') + ' · Geöffnet seit ' + escapeHtml(elapsedLabel) + '</p>';
        } else {
        html += '<div class="dashboard-knowledge-run"><p class="dashboard-knowledge-run-kind">' + (isBuildout ? 'Wissensaufbau' : 'Projektwissen erzeugen') + '</p>' + workerHtml
          + '<div class="dashboard-knowledge-process"><div class="kw-process-head dashboard-knowledge-process-head"><h4><span class="material-symbols-rounded" aria-hidden="true">account_tree</span>Ablauf'
          + (processTitle ? ': ' + escapeHtml(processTitle) : '') + '</h4><span class="ai-health-pill unknown">Läuft · ' + escapeHtml(elapsedLabel) + '</span></div>'
          + '<ol class="kw-process dashboard-knowledge-steps" aria-label="Prozessschritte">';
        (Array.isArray(run.steps) ? run.steps : []).forEach(function(step, index) {
          var labels = { pending: 'Ausstehend', active: 'Läuft', done: 'Erledigt', skipped: 'Übersprungen', error: 'Fehler' };
          var icons = { pending: 'radio_button_unchecked', active: 'progress_activity', done: 'check_circle', skipped: 'remove_circle_outline', error: 'error' };
          var status = Object.prototype.hasOwnProperty.call(labels, step.status) ? step.status : 'pending';
          var duration = Number.isSafeInteger(step.elapsedSeconds) && step.elapsedSeconds >= 0 ? step.elapsedSeconds : null;
          var durationLabel = duration === null ? '' : (duration < 60 ? duration + ' s' : Math.floor(duration / 60) + ' min ' + (duration % 60) + ' s');
          html += '<li class="kw-phase is-' + status + '"' + (status === 'active' ? ' aria-current="step"' : '') + '>'
            + '<span class="material-symbols-rounded kw-phase-icon" aria-hidden="true">' + icons[status] + '</span>'
            + '<span class="kw-phase-body"><strong>'
            + (typeof step.icon === 'string' && /^[a-z0-9_]{1,50}$/.test(step.icon) ? '<span class="material-symbols-rounded" aria-hidden="true">' + escapeHtml(step.icon) + '</span>' : '')
            + escapeHtml(step.title || '') + '</strong><span class="sr-only"> · ' + labels[status] + '</span>'
            + (step.detail ? '<small>' + escapeHtml(step.detail) + '</small>' : '')
            + (step.hint ? '<small class="kw-phase-hint"><span class="material-symbols-rounded" aria-hidden="true">hourglass_top</span>' + escapeHtml(step.hint) + '</small>' : '');
          if (Array.isArray(step.log) && step.log.length) {
            var logHtml = '<ul class="kw-phase-log">' + step.log.map(function(entry) {
              var seconds = Number.isSafeInteger(entry.elapsedSeconds) && entry.elapsedSeconds >= 0 ? entry.elapsedSeconds : 0;
              var time = seconds < 60 ? seconds + ' s' : Math.floor(seconds / 60) + ' min ' + (seconds % 60) + ' s';
              return '<li><span class="kw-phase-log-time">+' + time + '</span>' + escapeHtml(entry.text) + '</li>';
            }).join('') + '</ul>';
            html += status === 'active' || status === 'error' ? logHtml :
              '<details class="kw-phase-log-details" data-knowledge-phase-log="' + escapeHtml(JSON.stringify([runKey, index])) + '"><summary>Ablaufdetails (' + (Number.isSafeInteger(step.logCount) ? step.logCount : step.log.length) + ')</summary>' + logHtml + '</details>';
          }
          html += '</span><span class="kw-phase-time">' + (status === 'skipped' ? 'übersprungen' : durationLabel) + '</span></li>';
        });
        var message = run.message || (isBuildout ? 'Wissensaufbau läuft' : 'Projektwissen wird erzeugt');
        html += '</ol></div><div class="dashboard-knowledge-run-meta"><span>' + escapeHtml(run.progressLabel || message) + '</span><strong>' + percent + ' %</strong></div>'
          + '<div class="dashboard-knowledge-track" role="progressbar" aria-label="' + (run.percentBasis === 'sections' ? 'Abschnittsfortschritt' : 'Prozessfortschritt') + ' ' + escapeHtml(name) + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + percent + '"><span style="width:' + percent + '%"></span></div>'
          + (run.percentBasis === 'sections' ? '<p class="dashboard-knowledge-status">Fortschritt der KI-Abschnitte</p>' : '')
          + '<p class="dashboard-knowledge-status">' + escapeHtml(message) + ' · Laufzeit ' + escapeHtml(elapsedLabel) + '</p>';
        }
        var interactions = (isBuildout || isWorkspace) && Array.isArray(run.interactions) ? run.interactions.filter(function(item) {
          return item && typeof item.question === 'string';
        }) : [];
        if (interactions.length) {
          html += '<section class="dashboard-knowledge-interactions" aria-label="Rückfragen und Antworten"><h5><span class="material-symbols-rounded" aria-hidden="true">forum</span>Rückfragen der KI</h5><ul>';
          interactions.forEach(function(item) {
            var answered = item.status === 'answered' && typeof item.answer === 'string';
            html += '<li><div><strong>Frage</strong><p>' + escapeHtml(item.question) + '</p></div>'
              + (answered ? '<div><strong>Gegebene Antwort</strong><p>' + escapeHtml(item.answer || 'Keine Angabe') + '</p></div>'
                : '<span class="dashboard-knowledge-interaction-open">' + (item.status === 'draft' ? 'Antwort ausgefüllt – noch nicht gesendet' : 'Noch offen – wartet auf eine Antwort') + '</span>') + '</li>';
          });
          html += '</ul></section>';
        }
        if (!isWorkspace) [['logs', 'Ablaufprotokoll', 'Noch keine Meldungen.'], ['preview', isBuildout ? 'KI-Antwort / Bereichsdokument (Live-Vorschau)' : 'Erzeugte Wissensdatei (Live-Vorschau)', 'Noch keine Vorschau.']].forEach(function(part) {
          var key = JSON.stringify([runKey, part[0]]);
          var content = typeof run[part[0]] === 'string' ? (run[part[0]] || part[2]) : 'Wird geladen …';
          html += '<details class="dashboard-knowledge-stream" data-knowledge-live="' + escapeHtml(key) + '"><summary>' + part[1] + '</summary>'
            + (run[part[0] + 'Truncated'] ? '<p class="dashboard-knowledge-hint">Nur der neueste Teil wird angezeigt.</p>' : '')
            + '<pre>' + escapeHtml(content) + '</pre></details>';
        });
        html += '</div>';
      });
      if (!projectLoaded) {
        html += '<p class="dashboard-knowledge-hint">Projektinformationen sind noch nicht geladen.</p></article>';
        return;
      }
      html += '<details class="dashboard-knowledge-details" data-knowledge-overview="' + escapeHtml(projectId) + '"><summary>Wissensstand &amp; Änderungen heute</summary><div class="dashboard-knowledge-detail-body">'
        + '<p>' + (knowledge.filePath ? 'Rohdatei: ' + (Number(knowledge.lastKnowledgeSize) || 0) + ' Bytes' : 'Keine Rohdatei')
        + (scan && typeof scan.facts === 'number' ? ' · ' + scan.facts + ' erfasste Fakten' : ' · Faktenzahl nicht erfasst')
        + ' · ' + done + ' Wissensaufbau-Phasen abgeschlossen</p>';
      var summaries = Object.keys(steps).filter(function(key) { return steps[key] && steps[key].summary; });
      summaries.forEach(function(key) {
        var step = steps[key];
        html += '<p><strong>' + escapeHtml(step.fileName || key) + '</strong></p><p class="dashboard-knowledge-summary">' + escapeHtml(step.summary) + '</p>';
      });
      var changes = dashboardKnowledge.changes.filter(function(change) { return change.projectId === projectId; });
      html += '<strong>Heute</strong>';
      if (dashboardKnowledge.loading) html += '<p>Wissenshistorie wird geladen …</p>';
      else if (dashboardKnowledge.changesError) html += '<p role="alert">Wissenshistorie nicht verfügbar: ' + escapeHtml(dashboardKnowledge.changesError) + '</p>';
      else if (!changes.length) html += '<p>Keine gespeicherten Änderungen heute.</p>';
      changes.forEach(function(change) {
        var changeKey = JSON.stringify([change.projectId, change.documentId || '']);
        html += '<details class="dashboard-knowledge-change" data-knowledge-change="' + escapeHtml(changeKey) + '"><summary>' + escapeHtml(change.name)
          + ' · +' + change.added.length + ' / −' + change.removed.length + ' Zeilen</summary>';
        [['Hinzugefügt / neuer Stand', change.added], ['Entfernt / vorheriger Stand', change.removed]].forEach(function(group) {
          if (!group[1].length) return;
          html += '<strong>' + group[0] + '</strong><ul>' + group[1].slice(0, 30).map(function(line) {
            return '<li>' + escapeHtml(line) + '</li>';
          }).join('') + '</ul>';
          if (group[1].length > 30) html += '<p>Weitere ' + (group[1].length - 30) + ' Zeilen nicht angezeigt.</p>';
        });
        html += '</details>';
      });
      html += '<p class="dashboard-knowledge-hint">Zeilenvergleich der ersten und letzten heute gespeicherten Version; bei nur einer Version mit dem vorherigen Stand.</p></div></details></article>';
    });
    return html + '</section>';
  }

  // Live process of a KI-Entwicklung (modules/dev-studio.js) inside its task card.
  function buildDevProcessHtml(task, compact) {
    if (!task || !task.devSessionId) return '';
    var run = (dashboardKnowledge.devRuns || []).find(function(item) {
      return item && (item.sessionId === task.devSessionId || (item.taskId && item.taskId === String(task.id)));
    });
    var html = '<div class="dashboard-dev-process' + (run ? ' is-running' : ' is-idle') + '">';
    html += '<div class="dashboard-dev-process-head"><span class="material-symbols-rounded" aria-hidden="true">smart_toy</span>';
    html += '<strong>KI-Entwicklung · ' + (run ? ({ planning: 'Analyse & Planung', verify: 'Prüfung' }[run.kind] || 'Umsetzung') : 'Prozess') + '</strong>';
    if (!run) {
      var idle = {
        paused: 'Pausiert – in der KI-Entwicklung fortsetzen.',
        failed: 'Fehler – Schritt prüfen und in der KI-Entwicklung wiederholen.',
        planned: 'Plan wartet auf Prüfung und Freigabe.',
        verifying: 'Prüfung – Prüfrunde starten oder Korrekturvorschläge freigeben.',
        'plan-failed': 'Planung fehlgeschlagen – in der KI-Entwicklung erneut planen.',
        executing: 'Unterbrochen (Browser geschlossen) – in der KI-Entwicklung fortsetzen.',
        planning: 'Unterbrochen (Browser geschlossen) – in der KI-Entwicklung neu planen.'
      }[task.devStatus] || 'Derzeit kein laufender KI-Prozess.';
      return html + '</div><p class="dashboard-dev-process-hint' + (task.devStatus === 'failed' ? ' is-error' : '') + '">' + escapeHtml(idle)
        + (task.devStatusDetail ? '<br><small>' + escapeHtml(task.devStatusDetail) + '</small>' : '') + '</p></div>';
    }
    var minutes = Math.floor(run.elapsedSeconds / 60);
    html += '<span class="dashboard-dev-process-time">' + (minutes ? minutes + ' min ' : '') + (run.elapsedSeconds % 60) + ' s</span></div>';
    html += '<div class="dashboard-dev-process-track" role="img" aria-label="Prozessfortschritt ' + run.percent + '%"><span style="width:' + run.percent + '%"></span></div>';
    html += '<div class="dashboard-dev-process-label">' + run.percent + '% · ' + escapeHtml(run.label || '') + (run.live ? ' <span class="dashboard-dev-process-live">KI schreibt · ' + run.live.chars + ' Zeichen</span>' : '') + '</div>';
    if (compact) return html + '</div>';
    var icons = { done: 'check_circle', skipped: 'remove_circle', failed: 'error', running: 'progress_activity', pending: 'radio_button_unchecked' };
    html += '<ol class="dashboard-dev-process-steps">';
    run.steps.forEach(function(step) {
      html += '<li class="is-' + escapeHtml(step.status) + '"><span class="material-symbols-rounded" aria-hidden="true">' + (icons[step.status] || 'radio_button_unchecked') + '</span>';
      html += '<span class="dashboard-dev-process-step">' + escapeHtml(step.title) + '</span>';
      if (step.detail) html += '<small>' + escapeHtml(step.detail) + '</small>';
      html += '</li>';
    });
    html += '</ol>';
    if (run.logs.length) {
      html += '<ul class="dashboard-dev-process-log">' + run.logs.slice(-3).map(function(entry) {
        var time = entry.t ? new Date(entry.t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
        return '<li class="is-' + escapeHtml(entry.level) + '"><span>' + escapeHtml(time) + '</span>' + escapeHtml(entry.msg) + '</li>';
      }).join('') + '</ul>';
    }
    return html + '</div>';
  }

  // --- Projekt-Fortschrittsbalken rendern ---
  function renderProjectProgress() {
    var projects = getDashboardProjects();
    var allTasks = window.DataLayer && typeof window.DataLayer.getTasks === 'function' ? window.DataLayer.getTasks() : [];
    var todayKey = getProjectProgressDateKey(new Date());
    var container = document.getElementById('chart-progress-bar');
    if (!container) return;
    var expandedSubtaskTaskIds = getExpandedDashboardSubtaskTaskIds(container);
    var expandedCommitTaskIds = Object.create(null);
    Array.prototype.forEach.call(container.querySelectorAll('.project-progress-commits-more[open][data-task-id]'), function(details) {
      var taskId = details.getAttribute('data-task-id');
      if (taskId) expandedCommitTaskIds[taskId] = true;
    });
    var expandedKnowledge = Object.create(null);
    Array.prototype.forEach.call(container.querySelectorAll('[data-knowledge-change][open]'), function(details) {
      expandedKnowledge[details.getAttribute('data-knowledge-change')] = true;
    });
    var expandedKnowledgeOverviews = Object.create(null);
    Array.prototype.forEach.call(container.querySelectorAll('[data-knowledge-overview][open]'), function(details) {
      expandedKnowledgeOverviews[details.getAttribute('data-knowledge-overview')] = true;
    });
    var expandedPhaseLogs = Object.create(null);
    Array.prototype.forEach.call(container.querySelectorAll('[data-knowledge-phase-log][open]'), function(details) {
      expandedPhaseLogs[details.getAttribute('data-knowledge-phase-log')] = true;
    });
    var liveState = Object.create(null);
    Array.prototype.forEach.call(container.querySelectorAll('[data-knowledge-live][open]'), function(details) {
      var pre = details.querySelector('pre');
      liveState[details.getAttribute('data-knowledge-live')] = { top: pre ? pre.scrollTop : 0, left: pre ? pre.scrollLeft : 0 };
    });
    function updateProgressHtml(html) {
      if (setHtmlIfChanged(container, html)) {
        Array.prototype.forEach.call(container.querySelectorAll('[data-knowledge-change]'), function(details) {
          details.open = !!expandedKnowledge[details.getAttribute('data-knowledge-change')];
        });
        Array.prototype.forEach.call(container.querySelectorAll('[data-knowledge-overview]'), function(details) {
          details.open = !!expandedKnowledgeOverviews[details.getAttribute('data-knowledge-overview')];
        });
        Array.prototype.forEach.call(container.querySelectorAll('[data-knowledge-phase-log]'), function(details) {
          details.open = !!expandedPhaseLogs[details.getAttribute('data-knowledge-phase-log')];
        });
        Array.prototype.forEach.call(container.querySelectorAll('[data-knowledge-live]'), function(details) {
          var state = liveState[details.getAttribute('data-knowledge-live')];
          details.open = !!state;
          var pre = details.querySelector('pre');
          if (state && pre) { pre.scrollTop = state.top; pre.scrollLeft = state.left; }
        });
      }
    }

    if (!container.dataset.progressCollapsed) {
      container.dataset.progressCollapsed = 'true';
    }

    if (!container.dataset.progressBound) {
      container.addEventListener('click', function(event) {
        var liveSummary = event.target.closest('[data-knowledge-live] > summary');
        if (liveSummary) {
          window.setTimeout(function() {
            if (liveSummary.parentNode.open) refreshDashboardKnowledgeRuns();
          }, 0);
        }
        var toggle = event.target.closest('[data-progress-toggle]');
        if (!toggle || !toggle.closest('#chart-progress-bar')) return;
        container.dataset.progressCollapsed = container.dataset.progressCollapsed === 'true' ? 'false' : 'true';
        renderProjectProgress();
      });
      container.dataset.progressBound = 'true';
    }

    var isCollapsed = container.dataset.progressCollapsed === 'true';
    var projectsById = Object.create(null);
    projects.forEach(function(project) {
      if (project && project.id) projectsById[String(project.id)] = project;
    });

    function getProgressTaskProjectIds(task) {
      var ids = Array.isArray(task.projectIds) ? task.projectIds : (task.projectId ? [task.projectId] : []);
      return ids.map(function(id) { return String(id || '').trim(); }).filter(function(id, index, list) {
        return !!id && list.indexOf(id) === index;
      });
    }

    function buildProgressEntry(project, tasks) {
      var activeTasks = tasks.filter(function(task) {
        return normalizeTaskStatus(task) === 'in-progress';
      });

      return { project: project, tasks: activeTasks };
    }

    var projectEntries = projects.map(function(project) {
      var tasks = allTasks.filter(function(task) {
        return task && getProgressTaskProjectIds(task).length === 1 && window.DataLayer.isTaskLinkedToProject(task, project.id);
      });
      return buildProgressEntry(project, tasks);
    }).filter(function(entry) {
      return entry.tasks.length > 0;
    });
    var unassignedTasks = allTasks.filter(function(task) {
      return task && getProgressTaskProjectIds(task).length === 0 && normalizeTaskStatus(task) === 'in-progress';
    });
    if (unassignedTasks.length) projectEntries.push(buildProgressEntry(null, unassignedTasks));
    var crossProjectTasks = allTasks.filter(function(task) {
      return task && getProgressTaskProjectIds(task).length > 1 && normalizeTaskStatus(task) === 'in-progress';
    });
    if (crossProjectTasks.length) projectEntries.push({ project: null, tasks: crossProjectTasks, crossProject: true });

    if (projectEntries.length === 0) {
      updateProgressHtml('<h3>Projekt-Fortschritt</h3><p class="chart-empty">Keine Aufgaben in Bearbeitung.</p>' + renderDashboardKnowledgeProgress(projects));
      return;
    }

    container.classList.toggle('project-progress-compact', isCollapsed);
    container.classList.toggle('project-progress-expanded', !isCollapsed);

    var html = '<h3>Projekt-Fortschritt</h3>';
    html += '<button type="button" class="project-progress-toggle" data-progress-toggle="true" aria-expanded="' + (isCollapsed ? 'false' : 'true') + '">' + (isCollapsed ? 'Volle Ansicht' : 'Kompakt') + '</button>';
    html += '<div class="project-progress-list">';
    projectEntries.forEach(function(entry) {
      var project = entry.project;
      var tasks = entry.tasks;
      var percent = project ? getProjectProgressPercent(project) : 0;
      var toneClass = percent >= 75 ? 'is-strong' : (percent >= 40 ? 'is-mid' : 'is-low');

      html += '<article class="project-progress-item' + (entry.crossProject ? ' project-progress-cross-project' : '') + '">';
      html += '<div class="project-progress-head">';
      html += '<div class="project-progress-head-main">';
      html += '<div class="project-progress-identity"><span class="project-progress-kind"><span class="material-symbols-rounded" aria-hidden="true">folder</span>' + (project ? 'Projekt' : 'Aufgabengruppe') + '</span>';
      html += '<span class="project-progress-title">' + escapeHtml(project ? (project.title || project.name) : (entry.crossProject ? 'Projektübergreifende Aufgaben' : 'Ohne Projekt')) + '</span></div>';
      html += renderProjectProgressEmployees(getProjectProgressEmployees(tasks, false), 'project-progress-active-team');
      html += '</div>';
      html += '</div>';
      if (project) {
        html += '<div class="project-head-progress ' + toneClass + ' is-running">';
        html += '<span class="project-head-progress-label">Projektfortschritt</span>';
        html += '<div class="project-head-progress-track" aria-hidden="true"><span class="project-head-progress-fill" style="--project-progress:' + percent + '%;"></span></div>';
        html += '<div class="project-head-progress-meta">';
        html += '<span class="project-head-progress-value">' + percent + '%</span>';
        html += '<span class="project-head-progress-live-dot" aria-label="Aktive Bearbeitung"></span><span class="project-head-progress-live-text">In Arbeit</span>';
        html += '</div>';
        html += '</div>';
      }
      html += '<div class="project-progress-tasks">';
      tasks.forEach(function(task) {
        var tracking = task.timeTracking && typeof task.timeTracking === 'object' ? task.timeTracking : {};
        var minutesToday = Math.max(0, Math.round(Number(tracking.minutesByDate && tracking.minutesByDate[todayKey]) || 0));
        var taskProgress = getTaskProgressValue(task);
        var taskProgressToday = getTaskProgressToday(task, todayKey);
        var taskIsRunning = !tracking.isPaused;
        var taskToneClass = taskProgress >= 75 ? 'is-strong' : (taskProgress >= 40 ? 'is-mid' : 'is-low');
        var activityLabel = 'In Arbeit';
        var taskEmployees = getProjectProgressEmployees([task], true);

        if (minutesToday) activityLabel += ' · ' + minutesToday + ' min heute';
        html += '<div class="project-progress-task" style="--team-progress-accent:' + getTeamLoadProgressAccent(taskProgress) + ';">';
        html += '<div class="project-progress-task-head"><div class="project-progress-task-identity"><span class="project-progress-kind"><span class="material-symbols-rounded" aria-hidden="true">task_alt</span>Aufgabe</span><span class="project-progress-task-title" title="' + escapeHtml(task.title || 'Aufgabe') + '">' + escapeHtml(task.title || 'Aufgabe') + '</span></div>';
        if (activityLabel) html += '<span class="project-progress-task-activity' + (taskIsRunning ? ' is-tracking' : '') + '">' + escapeHtml(activityLabel) + '</span>';
        html += '</div>';
        if (entry.crossProject) {
          html += '<div class="project-progress-task-projects"><span class="project-progress-task-projects-label">Projekte:</span>';
          getProgressTaskProjectIds(task).forEach(function(id) {
            var linkedProject = projectsById[id];
            var name = linkedProject ? (linkedProject.title || linkedProject.name || 'Projekt') : 'Projekt nicht verfügbar';
            html += '<span class="project-progress-task-project">' + escapeHtml(name) + '</span>';
          });
          html += '</div>';
        }
        if (taskEmployees.length) html += renderProjectProgressEmployees(taskEmployees, 'project-progress-task-workers');
        html += '<div class="project-progress-task-track' + (taskIsRunning ? ' is-running' : '') + (taskProgress === 0 ? ' is-empty' : '') + '" role="img" aria-label="Gesamtfortschritt ' + taskProgress + '%, heute plus ' + taskProgressToday + ' Prozentpunkte"><span class="project-progress-task-fill ' + taskToneClass + (taskIsRunning ? ' is-running' : '') + '" style="--task-progress:' + taskProgress + '%"></span>';
        if (taskProgressToday > 0) html += '<span class="project-progress-task-today" style="--task-progress-start:' + (taskProgress - taskProgressToday) + '%;--task-progress:' + taskProgressToday + '%"></span>';
        html += '</div>';
        html += '<span class="project-progress-task-value"><span>' + taskProgress + '%</span><small>+' + taskProgressToday + '% heute</small></span>';
        html += buildDashboardSubtasksHtml(task, expandedSubtaskTaskIds);
        html += buildDevProcessHtml(task, isCollapsed);
        html += buildProjectProgressCommitsHtml(task, expandedCommitTaskIds);
        html += '</div>';
      });
      html += '</div>';
      html += '</article>';
    });
    html += '</div>';

    updateProgressHtml(html + renderDashboardKnowledgeProgress(projects));
  }

  function getDateKeyFromValue(value) {
    if (!value) return '';
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;

    var parsed = new Date(value);
    if (isNaN(parsed.getTime())) return '';

    return parsed.getFullYear() + '-' +
      String(parsed.getMonth() + 1).padStart(2, '0') + '-' +
      String(parsed.getDate()).padStart(2, '0');
  }

  function getCurrentWeekStartDate(today) {
    var start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    var day = (start.getDay() + 6) % 7;
    start.setDate(start.getDate() - day);
    start.setHours(0, 0, 0, 0);
    return start;
  }

  function getCurrentWeekDays() {
    var labels = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
    var today = new Date();
    var start = getCurrentWeekStartDate(today);
    var days = [];

    for (var i = 0; i < 7; i++) {
      var dayDate = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      days.push({
        label: labels[i],
        date: dayDate,
        dateKey: getDateKeyFromValue(dayDate),
        isToday: getDateKeyFromValue(dayDate) === getDateKeyFromValue(today)
      });
    }

    return days;
  }

  function getEventParticipants(event) {
    var attendeeIds = [];
    if (Array.isArray(event && event.attendeeIds)) attendeeIds = event.attendeeIds.slice();
    else if (Array.isArray(event && event.attendees)) attendeeIds = event.attendees.slice();
    if (!attendeeIds.length && event && event.attendeeId) attendeeIds = [event.attendeeId];

    var seen = {};
    return attendeeIds.map(function(id) {
      return String(id || '').trim();
    }).filter(function(id) {
      if (!id || seen[id]) return false;
      seen[id] = true;
      return true;
    });
  }

  function getEventTypeLabel(type) {
    var map = {
      meeting: 'Meeting',
      videoconference: 'Videokonferenz',
      deadline: 'Deadline',
      release: 'Release',
      holiday: 'Urlaub',
      task: 'Task',
      training: 'Schulung'
    };
    return map[String(type || '').toLowerCase()] || 'Termin';
  }

  function getEventTimeLabel(event) {
    var startTime = String(event && event.startTime || '').trim();
    if (startTime) return startTime;

    var fromDateTime = event && (event.startDate || event.date || '');
    if (typeof fromDateTime === 'string' && /T/.test(fromDateTime)) {
      var parsed = new Date(fromDateTime);
      if (!isNaN(parsed.getTime())) {
        return parsed.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
      }
    }

    return '';
  }

  function getEmployeeDisplayNameById(employeeById, id) {
    if (!id) return '';
    var employee = employeeById[String(id)] || null;
    return employee ? String(employee.name || employee.title || id) : String(id);
  }

  function getProjectDisplayNameById(projectById, id) {
    if (!id) return '';
    var project = projectById[String(id)] || null;
    return project ? String(project.title || project.name || id) : String(id);
  }

  // --- Legacy Team-Wochenkalender ---
  function renderLegacyTaskDistribution() {
    var dataLayer = window.DataLayer || null;
    var employees = (dataLayer && typeof dataLayer.getEmployees === 'function' ? dataLayer.getEmployees() : []) || [];
    var projects = (dataLayer && typeof dataLayer.getProjects === 'function' ? dataLayer.getProjects() : []) || [];
    var tasks = (dataLayer && typeof dataLayer.getTasks === 'function' ? dataLayer.getTasks() : []) || [];
    var events = (dataLayer && typeof dataLayer.getCalendarEvents === 'function' ? dataLayer.getCalendarEvents() : []) || [];
    var container = document.getElementById('chart-task-distribution');
    if (!container) return;

    var weekDays = getCurrentWeekDays();
    var weekDayMap = {};
    weekDays.forEach(function(day) {
      weekDayMap[day.dateKey] = [];
    });

    var employeeById = {};
    employees.forEach(function(employee) {
      if (employee && employee.id) employeeById[String(employee.id)] = employee;
    });

    var taskById = {};
    tasks.forEach(function(task) {
      if (task && task.id) taskById[String(task.id)] = task;
    });

    var projectById = {};
    projects.forEach(function(project) {
      if (project && project.id) projectById[String(project.id)] = project;
    });

    var sortedEmployees = employees.slice().sort(function(a, b) {
      var nameA = String(a && (a.name || a.title) || '').trim();
      var nameB = String(b && (b.name || b.title) || '').trim();
      return nameA.localeCompare(nameB, 'de');
    });

    var UNASSIGNED_ROW_ID = '__unassigned__';
    var rowMeta = [];
    sortedEmployees.forEach(function(employee) {
      rowMeta.push({
        id: String(employee.id || ''),
        name: String(employee.name || employee.title || 'Unbekannter Mitarbeiter')
      });
    });
    rowMeta.push({ id: UNASSIGNED_ROW_ID, name: 'Ohne Zuordnung' });

    var gridMap = {};
    rowMeta.forEach(function(row) {
      gridMap[row.id] = {};
      weekDays.forEach(function(day) {
        gridMap[row.id][day.dateKey] = [];
      });
    });

    events.forEach(function(evt) {
      if (!evt) return;
      var dateKey = getDateKeyFromValue(evt.date || evt.startDate || '');
      if (!dateKey || !weekDayMap[dateKey]) return;

      var participantIds = getEventParticipants(evt);
      if (!participantIds.length && evt.taskId && taskById[String(evt.taskId)] && taskById[String(evt.taskId)].assigneeId) {
        participantIds = [String(taskById[String(evt.taskId)].assigneeId)];
      }

      var participantNames = participantIds.map(function(id) {
        return getEmployeeDisplayNameById(employeeById, id);
      }).filter(Boolean);

      var eventItem = {
        title: evt.title || 'Ohne Titel',
        type: evt.type || 'meeting',
        projectLabel: getProjectDisplayNameById(projectById, evt.projectId || ''),
        timeLabel: getEventTimeLabel(evt),
        participantsLabel: participantNames.length ? participantNames.join(', ') : 'Ohne Zuordnung'
      };

      weekDayMap[dateKey].push(eventItem);

      if (!participantIds.length) {
        participantIds = [UNASSIGNED_ROW_ID];
      }

      var seenRow = {};
      participantIds.forEach(function(participantId) {
        var rowId = String(participantId || '').trim();
        if (!rowId) rowId = UNASSIGNED_ROW_ID;
        if (!gridMap[rowId]) rowId = UNASSIGNED_ROW_ID;
        if (seenRow[rowId]) return;
        seenRow[rowId] = true;
        gridMap[rowId][dateKey].push(eventItem);
      });
    });

    weekDays.forEach(function(day) {
      weekDayMap[day.dateKey].sort(function(a, b) {
        var tA = String(a.timeLabel || '99:99');
        var tB = String(b.timeLabel || '99:99');
        if (tA !== tB) return tA.localeCompare(tB);
        return String(a.title || '').localeCompare(String(b.title || ''), 'de');
      });
    });

    var weekEventsTotal = weekDays.reduce(function(sum, day) {
      return sum + weekDayMap[day.dateKey].length;
    }, 0);

    var rangeStart = weekDays[0].date.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
    var rangeEnd = weekDays[6].date.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });

    weekDays.forEach(function(day) {
      weekDayMap[day.dateKey].sort(function(a, b) {
        var tA = String(a.timeLabel || '99:99');
        var tB = String(b.timeLabel || '99:99');
        if (tA !== tB) return tA.localeCompare(tB);
        return String(a.title || '').localeCompare(String(b.title || ''), 'de');
      });

      rowMeta.forEach(function(row) {
        gridMap[row.id][day.dateKey].sort(function(a, b) {
          var tA = String(a.timeLabel || '99:99');
          var tB = String(b.timeLabel || '99:99');
          if (tA !== tB) return tA.localeCompare(tB);
          return String(a.title || '').localeCompare(String(b.title || ''), 'de');
        });
      });
    });

    var columnHeadersHtml = weekDays.map(function(day) {
      var dayDateLabel = day.date.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
      var totalForDay = weekDayMap[day.dateKey].length;
      return '<div class="team-week-col-head' + (day.isToday ? ' is-today' : '') + '">' +
        '<span class="team-week-col-label">' + escapeHtml(day.label) + '</span>' +
        '<span class="team-week-col-date">' + escapeHtml(dayDateLabel) + '</span>' +
        '<span class="team-week-col-count">' + String(totalForDay) + '</span>' +
      '</div>';
    }).join('');

    var rowsHtml = rowMeta.map(function(row) {
      var cellsHtml = weekDays.map(function(day) {
        var dayEvents = gridMap[row.id][day.dateKey] || [];
        if (!dayEvents.length) {
          return '<div class="team-week-cell"><span class="team-week-cell-empty">-</span></div>';
        }

        var itemsHtml = dayEvents.map(function(eventItem) {
          var timeCell = eventItem.timeLabel ? '<span class="team-week-event-time">' + escapeHtml(eventItem.timeLabel) + '</span>' : '<span class="team-week-event-time team-week-event-time-empty">Ganztagig</span>';
          var projectCell = eventItem.projectLabel ? '<span class="team-week-event-project">' + escapeHtml(String(eventItem.projectLabel)) + '</span>' : '';
          return '<li class="team-week-event-item">' +
            '<div class="team-week-event-head">' +
            timeCell +
            '<span class="team-week-event-type">' + escapeHtml(getEventTypeLabel(eventItem.type)) + '</span>' +
            '</div>' +
            '<div class="team-week-event-title">' + escapeHtml(eventItem.title) + '</div>' +
            projectCell +
          '</li>';
        }).join('');

        return '<div class="team-week-cell"><ul class="team-week-event-list">' + itemsHtml + '</ul></div>';
      }).join('');

      return '<div class="team-week-row">' +
        '<div class="team-week-row-employee">' + escapeHtml(row.name) + '</div>' +
        cellsHtml +
      '</div>';
    }).join('');

    setHtmlIfChanged(container,
      '<h3>Wochenkalender Team-Termine</h3>' +
      '<div class="team-week-calendar-header">' +
      '<span class="team-week-calendar-range">Diese Woche: ' + escapeHtml(rangeStart) + ' - ' + escapeHtml(rangeEnd) + '</span>' +
      '<span class="team-week-calendar-summary">Mitarbeitende: ' + String(employees.length) + ' | Termine: ' + String(weekEventsTotal) + '</span>' +
      '</div>' +
      '<div class="team-week-matrix-wrap">' +
      '<div class="team-week-row team-week-row-header">' +
      '<div class="team-week-row-employee team-week-row-employee-header">Mitarbeiter</div>' +
      columnHeadersHtml +
      '</div>' +
      rowsHtml +
      '</div>'
    );
  }

  function getTeamChatCurrentUser() {
    var auth = getAuthManager();
    return auth && typeof auth.getCurrentUser === 'function' ? auth.getCurrentUser() : null;
  }

  function getTeamChatDateKey(value) {
    var date = value ? new Date(value) : new Date();
    if (isNaN(date.getTime())) return '';
    return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
  }

  function formatTeamChatDateKey(dateKey) {
    var parts = String(dateKey || '').split('-');
    if (parts.length !== 3) return dateKey;
    return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])).toLocaleDateString('de-DE');
  }

  function formatTeamChatEventDate(dateKey) {
    var parts = String(dateKey || '').split('-');
    if (parts.length !== 3) return dateKey;
    return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])).toLocaleDateString('de-DE', {
      weekday: 'short',
      day: '2-digit',
      month: '2-digit'
    });
  }

  function renderTeamChatWeekEvents(events) {
    var weekDays = getCurrentWeekDays();
    var weekStart = weekDays[0].dateKey;
    var weekEnd = weekDays[6].dateKey;
    var weekEvents = (events || []).filter(function(event) {
      if (!event) return false;
      if (String(event.type || '').toLowerCase() === 'task') return false;
      var startDate = getDateKeyFromValue(event.date || event.startDate || '');
      if (!startDate) return false;
      var endDate = getDateKeyFromValue(event.endDate || '') || startDate;
      return startDate <= weekEnd && endDate >= weekStart;
    }).map(function(event) {
      return {
        event: event,
        startDate: getDateKeyFromValue(event.date || event.startDate || ''),
        endDate: getDateKeyFromValue(event.endDate || '') || getDateKeyFromValue(event.date || event.startDate || '')
      };
    }).sort(function(a, b) {
      var dateComparison = a.startDate.localeCompare(b.startDate);
      if (dateComparison) return dateComparison;
      var timeA = getEventTimeLabel(a.event) || '99:99';
      var timeB = getEventTimeLabel(b.event) || '99:99';
      if (timeA !== timeB) return timeA.localeCompare(timeB);
      return String(a.event.title || '').localeCompare(String(b.event.title || ''), 'de');
    });

    if (!weekEvents.length) return '';

    var itemsHtml = weekEvents.map(function(item) {
      var event = item.event;
      var dateLabel = formatTeamChatEventDate(item.startDate);
      if (item.endDate > item.startDate) {
        dateLabel += ' – ' + formatTeamChatEventDate(item.endDate);
      }
      var startTime = getEventTimeLabel(event);
      var endTime = String(event.endTime || '').trim();
      var timeLabel = startTime
        ? startTime + (endTime ? ' – ' + endTime : '') + ' Uhr'
        : 'Ganztägig';

      return '<li class="team-chat-week-event">' +
        '<time class="team-chat-week-event-date">' + escapeHtml(dateLabel) + '</time>' +
        '<div class="team-chat-week-event-details">' +
          '<strong>' + escapeHtml(event.title || 'Ohne Titel') + '</strong>' +
          '<span>' + escapeHtml(timeLabel) + ' · ' + escapeHtml(getEventTypeLabel(event.type)) + '</span>' +
        '</div>' +
      '</li>';
    }).join('');

    return '<section class="team-chat-week-agenda" aria-label="Termine diese Woche">' +
      '<div class="team-chat-week-agenda-heading"><strong>Termine diese Woche</strong><span>' + String(weekEvents.length) + '</span>' +
        '<small>' + escapeHtml(formatTeamChatDateKey(weekStart)) + ' – ' + escapeHtml(formatTeamChatDateKey(weekEnd)) + '</small></div>' +
      '<ul class="team-chat-week-event-list">' + itemsHtml + '</ul>' +
    '</section>';
  }

  function formatTeamChatBytes(bytes) {
    var value = Number(bytes) || 0;
    if (value < 1024) return value + ' B';
    if (value < 1024 * 1024) return Math.round(value / 1024) + ' KB';
    return (Math.round(value / (1024 * 1024) * 10) / 10) + ' MB';
  }

  function getTeamChatReplyState(message, messages) {
    var requiredIds = Array.isArray(message.requiredEmployeeIds) ? message.requiredEmployeeIds.map(String) : [];
    if (!message.replyRequired || !requiredIds.length) return null;
    var answered = {};
    messages.forEach(function(candidate) {
      if (!candidate || String(candidate.replyToId || '') !== String(message.id || '')) return;
      answered[String(candidate.authorId || '')] = true;
    });
    return {
      total: requiredIds.length,
      openIds: requiredIds.filter(function(id) { return !answered[id]; })
    };
  }

  function renderTaskDistribution() {
    var dataLayer = window.DataLayer || null;
    var container = document.getElementById('chart-task-distribution');
    if (!container) return;

    var employees = dataLayer && typeof dataLayer.getEmployees === 'function' ? dataLayer.getEmployees() || [] : [];
    var messages = dataLayer && typeof dataLayer.getTeamChatMessages === 'function' ? dataLayer.getTeamChatMessages().slice() : [];
    var weekAgendaHtml = renderTeamChatWeekEvents(dataLayer && typeof dataLayer.getCalendarEvents === 'function' ? dataLayer.getCalendarEvents() || [] : []);
    var currentUser = getTeamChatCurrentUser();
    var currentUserId = currentUser ? String(currentUser.id || '') : '';
    var todayKey = getTeamChatDateKey();
    var selectedDate = teamChatHistoryDate || todayKey;
    var dates = Object.create(null);
    messages.forEach(function(message) {
      var dateKey = getTeamChatDateKey(message.createdAt);
      if (dateKey && dateKey !== todayKey) dates[dateKey] = true;
    });
    var historyDates = Object.keys(dates).sort().reverse();
    if (selectedDate !== todayKey && historyDates.indexOf(selectedDate) === -1) {
      teamChatHistoryDate = '';
      selectedDate = todayKey;
    }
    var allMessages = messages;
    messages = messages.filter(function(message) { return getTeamChatDateKey(message.createdAt) === selectedDate; });
    var employeeById = {};
    employees.forEach(function(employee) {
      if (employee && employee.id) employeeById[String(employee.id)] = employee;
    });
    messages.sort(function(a, b) {
      return new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
    });

    if (teamChatReplyToId && !messages.some(function(message) { return String(message.id) === teamChatReplyToId; })) {
      teamChatReplyToId = '';
    }
    var replyTarget = teamChatReplyToId ? messages.find(function(message) { return String(message.id) === teamChatReplyToId; }) : null;
    var messageById = {};
    messages.forEach(function(message) { messageById[String(message.id || '')] = message; });

    var employeeOptions = employees.slice().sort(function(a, b) {
      return String(a.name || '').localeCompare(String(b.name || ''), 'de');
    }).map(function(employee) {
      return '<option value="' + escapeHtml(String(employee.id || '')) + '">' + escapeHtml(employee.name || 'Mitarbeiter') + '</option>';
    }).join('');

    var messagesHtml = messages.map(function(message) {
      var author = employeeById[String(message.authorId || '')] || null;
      var authorName = String(message.authorName || (author && author.name) || 'Ehemaliger Mitarbeiter');
      var targetId = String(message.targetEmployeeId || '');
      var targetName = message.targetType === 'all' ? 'Alle' : String(message.targetEmployeeName || (employeeById[targetId] && employeeById[targetId].name) || 'Mitarbeiter');
      var isAddressed = message.targetType === 'all' || (!!currentUserId && targetId === currentUserId);
      var isOwn = !!currentUserId && String(message.authorId || '') === currentUserId;
      var replyParent = message.replyToId ? messageById[String(message.replyToId)] : null;
      var replyState = getTeamChatReplyState(message, allMessages);
      var currentUserMustReply = !!(replyState && currentUserId && replyState.openIds.indexOf(currentUserId) !== -1);
      var readIds = Array.isArray(message.readByEmployeeIds) ? message.readByEmployeeIds.map(String) : [];
      var unread = !!(currentUserId && !isOwn && readIds.indexOf(currentUserId) === -1);
      var readers = readIds.map(function(id) { return employeeById[id] ? employeeById[id].name : 'Ehemaliger Mitarbeiter'; });
      var attachments = Array.isArray(message.attachments) ? message.attachments : [];
      var avatarUrl = getEmployeeAvatarUrl(author || { id: message.authorId, name: authorName });
      var authorOnline = isEmployeeDashboardOnline(author);
      var requirementHtml = '';
      if (replyState) {
        requirementHtml = replyState.openIds.length
          ? '<span class="team-chat-required' + (currentUserMustReply ? ' is-mine' : '') + '">Antwort erforderlich · ' + replyState.openIds.length + ' offen</span>'
          : '<span class="team-chat-required is-done">Antwortpflicht erfüllt</span>';
      }
      var parentHtml = replyParent
        ? '<div class="team-chat-parent">Antwort auf <strong>' + escapeHtml(replyParent.authorName || 'Mitarbeiter') + '</strong>: ' + escapeHtml(String(replyParent.body || '').slice(0, 90)) + '</div>'
        : '';
      var attachmentsHtml = attachments.map(function(attachment) {
        if (!attachment || typeof attachment.dataUrl !== 'string' || !/^data:[^,]*;base64,/i.test(attachment.dataUrl)) return '';
        return '<a class="team-chat-attachment" href="' + escapeHtml(attachment.dataUrl) + '" download="' + escapeHtml(attachment.name || 'Anhang') + '"><span aria-hidden="true">&#128206;</span><span>' + escapeHtml(attachment.name || 'Datei') + '</span><small>' + formatTeamChatBytes(attachment.size) + '</small></a>';
      }).join('');
      var readHtml = readers.length ? '<div class="team-chat-readers" title="Gelesen von: ' + escapeHtml(readers.join(', ')) + '">Gelesen von ' + escapeHtml(readers.join(', ')) + '</div>' : '<div class="team-chat-readers' + (unread ? ' is-unread' : '') + '">' + (unread ? 'Neu · Von dir noch nicht gelesen' : 'Noch keine Lesebestätigung') + '</div>';
      return '<article class="team-chat-message' + (isAddressed ? ' is-addressed' : '') + (isOwn ? ' is-own' : '') + (currentUserMustReply ? ' needs-reply' : '') + (unread ? ' is-unread' : '') + '">' +
        '<span class="team-chat-avatar-presence' + (authorOnline ? ' is-online' : '') + '"><img class="team-chat-avatar" src="' + escapeHtml(avatarUrl) + '" alt="">' + (authorOnline ? '<span class="profile-presence-dot" aria-hidden="true"></span>' : '') + '</span>' +
        '<div class="team-chat-message-main">' +
          '<div class="team-chat-message-head"><strong>' + escapeHtml(authorName) + (authorOnline ? '<span class="employee-presence" title="Online im Dashboard"><span class="profile-presence-dot" aria-hidden="true"></span><span>Online</span></span>' : '') + '</strong><time datetime="' + escapeHtml(message.createdAt || '') + '">' + escapeHtml(formatDateTime(message.createdAt)) + '</time></div>' +
          parentHtml +
          '<div class="team-chat-target' + (isAddressed ? ' is-addressed' : '') + '">An ' + escapeHtml(targetName) + '</div>' +
          '<div class="team-chat-body">' + escapeHtml(message.body || '') + '</div>' +
          (attachmentsHtml ? '<div class="team-chat-attachments">' + attachmentsHtml + '</div>' : '') + readHtml +
          '<div class="team-chat-message-actions">' + requirementHtml + (currentUser ? '<button type="button" class="team-chat-reply" data-team-chat-reply="' + escapeHtml(String(message.id || '')) + '">Antworten</button>' : '') + '</div>' +
        '</div>' +
      '</article>';
    }).join('');

    var unreadCount = messages.filter(function(message) {
      return currentUserId && String(message.authorId || '') !== currentUserId && (!Array.isArray(message.readByEmployeeIds) || message.readByEmployeeIds.map(String).indexOf(currentUserId) === -1);
    }).length;
    var historyOptions = '<option value="' + todayKey + '"' + (selectedDate === todayKey ? ' selected' : '') + '>Heute · ' + formatTeamChatDateKey(todayKey) + '</option>' + historyDates.map(function(dateKey) {
      return '<option value="' + dateKey + '"' + (selectedDate === dateKey ? ' selected' : '') + '>' + formatTeamChatDateKey(dateKey) + ' · ' + allMessages.filter(function(message) { return getTeamChatDateKey(message.createdAt) === dateKey; }).length + '</option>';
    }).join('');

    var composerHtml = currentUser && selectedDate === todayKey
      ? '<form class="team-chat-composer" data-team-chat-form>' +
          (replyTarget ? '<div class="team-chat-replying">Antwort an <strong>' + escapeHtml(replyTarget.authorName || 'Mitarbeiter') + '</strong><button type="button" data-team-chat-cancel-reply aria-label="Antwort abbrechen" title="Antwort abbrechen">×</button></div>' : '') +
          '<textarea id="team-chat-message-input" name="team-chat-message" rows="3" maxlength="2000" placeholder="Nachricht an das Team schreiben..."></textarea>' +
          '<div class="team-chat-upload-row"><label class="team-chat-upload" for="team-chat-file-input">&#128206; Dateien anhängen</label><input id="team-chat-file-input" name="team-chat-files" type="file" multiple><span data-team-chat-file-names>Max. 10 MB je Datei</span></div>' +
          '<div class="team-chat-compose-row">' +
            '<label>An <select name="team-chat-target"><option value="all">Alle</option>' + employeeOptions + '</select></label>' +
            '<label class="team-chat-require"><input type="checkbox" name="team-chat-require-reply"> Antwort erforderlich</label>' +
            '<button type="submit" class="btn btn-primary">Senden</button>' +
          '</div>' +
        '</form>'
      : '<div class="team-chat-login-note">' + (currentUser ? 'Der Verlauf ist schreibgeschützt. Für neue Nachrichten zu Heute wechseln.' : 'Zum Schreiben bitte als Mitarbeiter anmelden.') + '</div>';

    var isExpanded = container.classList.contains('is-expanded');
    var changed = setHtmlIfChanged(container,
      '<div class="team-chat-top"><div class="team-chat-titlebar"><div><h3>Team-Gruppenchat' + (unreadCount ? '<span class="team-chat-unread-badge">' + unreadCount + ' neu</span>' : '') + '</h3><span>' + String(employees.length) + ' Mitarbeitende · ' + (selectedDate === todayKey ? 'Tageschat' : 'Verlauf vom ' + formatTeamChatDateKey(selectedDate)) + '</span></div><label class="team-chat-history-label">Verlauf<select data-team-chat-history>' + historyOptions + '</select></label>' +
      '<button type="button" class="team-chat-expand" data-team-chat-expand aria-label="' + (isExpanded ? 'Chat verkleinern' : 'Chat vergrößern') + '" title="' + (isExpanded ? 'Chat verkleinern' : 'Chat vergrößern') + '">' + (isExpanded ? '×' : '↗') + '</button></div>' + weekAgendaHtml + '</div>' +
      '<div class="team-chat-messages" data-team-chat-messages>' + (messagesHtml || '<div class="team-chat-empty">' + (selectedDate === todayKey ? 'Heute ist noch alles ruhig. Schreib die erste Nachricht.' : 'An diesem Tag wurden keine Nachrichten gespeichert.') + '</div>') + '</div>' +
      composerHtml
    );

    var messageList = container.querySelector('[data-team-chat-messages]');
    if (messageList && teamChatReadObserver) teamChatReadObserver.observe(messageList);
    markVisibleTeamChatMessagesRead();

    if (changed && teamChatScrollToBottom) {
      teamChatScrollToBottom = false;
      window.requestAnimationFrame(function() {
        var list = container.querySelector('[data-team-chat-messages]');
        if (list) list.scrollTop = list.scrollHeight;
      });
    }
  }

  function markVisibleTeamChatMessagesRead() {
    var dataLayer = window.DataLayer || null;
    var currentUser = getTeamChatCurrentUser();
    var dashboard = document.getElementById('dashboard');
    var container = document.getElementById('chart-task-distribution');
    var list = container && container.querySelector('[data-team-chat-messages]');
    if (!currentUser || !dashboard || !dashboard.classList.contains('active') || document.visibilityState === 'hidden' || !list || typeof dataLayer.markTeamChatMessagesRead !== 'function') return;
    var rect = list.getBoundingClientRect();
    if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.width <= 0 || rect.height <= 0) return;
    var currentUserId = String(currentUser.id || '');
    if (teamChatHistoryDate) return;
    var todayKey = getTeamChatDateKey();
    var unreadIds = (dataLayer.getTeamChatMessages() || []).filter(function(message) {
      return getTeamChatDateKey(message.createdAt) === todayKey && String(message.authorId || '') !== currentUserId && (!Array.isArray(message.readByEmployeeIds) || message.readByEmployeeIds.map(String).indexOf(currentUserId) === -1);
    }).map(function(message) { return message.id; });
    if (unreadIds.length) dataLayer.markTeamChatMessagesRead(unreadIds, currentUserId);
  }

  function scheduleTeamChatDayRefresh() {
    var now = new Date();
    var nextDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
    window.setTimeout(function() {
      if (!teamChatHistoryDate) renderTaskDistribution();
      scheduleTeamChatDayRefresh();
    }, Math.max(1000, nextDay.getTime() - now.getTime()));
  }

  function isTeamChatInteractionActive() {
    var container = document.getElementById('chart-task-distribution');
    if (!container) return false;
    var active = document.activeElement;
    if (!active || !container.contains(active)) return false;
    var tag = String(active.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'select') return true;
    if (tag === 'input') {
      var inputType = String(active.type || '').toLowerCase();
      return inputType !== 'button' && inputType !== 'submit' && inputType !== 'reset' && inputType !== 'checkbox' && inputType !== 'radio';
    }
    return false;
  }

  function submitTeamChatMessage(form) {
    var dataLayer = window.DataLayer || null;
    var currentUser = getTeamChatCurrentUser();
    if (!currentUser || !dataLayer || typeof dataLayer.createTeamChatMessage !== 'function') return;
    var input = form.querySelector('[name="team-chat-message"]');
    var fileInput = form.querySelector('[name="team-chat-files"]');
    var targetSelect = form.querySelector('[name="team-chat-target"]');
    var requireInput = form.querySelector('[name="team-chat-require-reply"]');
    var body = String(input && input.value || '').trim();
    var files = fileInput && fileInput.files ? Array.prototype.slice.call(fileInput.files) : [];
    if (!body && !files.length) return;
    if (files.some(function(file) { return file.size > 10 * 1024 * 1024; })) {
      window.alert('Dateien dürfen jeweils höchstens 10 MB groß sein.');
      return;
    }
    if (files.reduce(function(total, file) { return total + file.size; }, 0) > 20 * 1024 * 1024) {
      window.alert('Anhänge dürfen zusammen höchstens 20 MB groß sein.');
      return;
    }

    var targetValue = String(targetSelect && targetSelect.value || 'all');
    var employees = dataLayer.getEmployees ? dataLayer.getEmployees() || [] : [];
    var targetEmployee = targetValue === 'all' ? null : employees.find(function(employee) { return String(employee.id || '') === targetValue; });
    var replyRequired = !!(requireInput && requireInput.checked);
    var requiredEmployeeIds = [];
    if (replyRequired) {
      requiredEmployeeIds = targetValue === 'all'
        ? employees.filter(function(employee) { return String(employee.id || '') !== String(currentUser.id || ''); }).map(function(employee) { return String(employee.id || ''); })
        : (targetEmployee ? [String(targetEmployee.id || '')] : []);
    }

    Promise.all(files.map(function(file) {
      return new Promise(function(resolve, reject) {
        var reader = new FileReader();
        reader.onload = function(event) { resolve({ name: file.name, type: file.type || 'application/octet-stream', size: file.size, dataUrl: event.target.result }); };
        reader.onerror = function() { reject(new Error('Datei konnte nicht gelesen werden: ' + file.name)); };
        reader.readAsDataURL(file);
      });
    })).then(function(attachments) {
    dataLayer.createTeamChatMessage({
      authorId: String(currentUser.id || ''),
      authorName: String(currentUser.name || 'Mitarbeiter'),
      targetType: targetValue === 'all' ? 'all' : 'employee',
      targetEmployeeId: targetEmployee ? String(targetEmployee.id || '') : '',
      targetEmployeeName: targetEmployee ? String(targetEmployee.name || 'Mitarbeiter') : '',
      body: body,
      attachments: attachments,
      replyToId: teamChatReplyToId,
      replyRequired: replyRequired,
      requiredEmployeeIds: requiredEmployeeIds
    });
    input.value = '';
    if (targetSelect) targetSelect.value = 'all';
    if (requireInput) requireInput.checked = false;
    if (fileInput) fileInput.value = '';
    teamChatReplyToId = '';
    teamChatScrollToBottom = true;
    }).catch(function(error) {
      window.alert(error && error.message ? error.message : 'Dateien konnten nicht gelesen werden.');
    });
  }

  function setTeamChatExpanded(container, expanded) {
    if (!container) return;
    var dashboard = document.getElementById('dashboard');
    if (expanded && container.parentNode !== document.body) {
      teamChatPlaceholder = document.createComment('team-chat-placeholder');
      container.parentNode.insertBefore(teamChatPlaceholder, container);
      document.body.appendChild(container);
    } else if (!expanded && teamChatPlaceholder && teamChatPlaceholder.parentNode) {
      teamChatPlaceholder.parentNode.insertBefore(container, teamChatPlaceholder);
      teamChatPlaceholder.parentNode.removeChild(teamChatPlaceholder);
      teamChatPlaceholder = null;
    }

    container.classList.toggle('is-expanded', expanded);
    document.body.classList.toggle('team-chat-open', expanded);
    if (dashboard) dashboard.classList.toggle('team-chat-expanded', expanded);
    var button = container.querySelector('[data-team-chat-expand]');
    if (button) {
      button.textContent = expanded ? '×' : '↗';
      button.setAttribute('aria-label', expanded ? 'Chat verkleinern' : 'Chat vergrößern');
      button.setAttribute('title', expanded ? 'Chat verkleinern' : 'Chat vergrößern');
    }
  }

  function handleTeamChatClick(event) {
    var expandBtn = event.target && event.target.closest ? event.target.closest('[data-team-chat-expand]') : null;
    if (expandBtn) {
      var chat = document.getElementById('chart-task-distribution');
      setTeamChatExpanded(chat, !(chat && chat.classList.contains('is-expanded')));
      return;
    }

    var replyBtn = event.target && event.target.closest ? event.target.closest('[data-team-chat-reply]') : null;
    if (replyBtn) {
      teamChatReplyToId = String(replyBtn.getAttribute('data-team-chat-reply') || '');
      renderTaskDistribution();
      var chatInput = document.getElementById('team-chat-message-input');
      if (chatInput) chatInput.focus();
      return;
    }

    var cancelReplyBtn = event.target && event.target.closest ? event.target.closest('[data-team-chat-cancel-reply]') : null;
    if (cancelReplyBtn) {
      teamChatReplyToId = '';
      renderTaskDistribution();
    }
  }

  function handleTeamChatChange(event) {
    var historySelect = event.target && event.target.closest ? event.target.closest('[data-team-chat-history]') : null;
    if (historySelect) {
      var todayKey = getTeamChatDateKey();
      teamChatHistoryDate = historySelect.value === todayKey ? '' : historySelect.value;
      renderTaskDistribution();
      return;
    }
    var fileInput = event.target && event.target.closest ? event.target.closest('[name="team-chat-files"]') : null;
    if (fileInput) {
      var names = fileInput.files ? Array.prototype.map.call(fileInput.files, function(file) { return file.name; }) : [];
      var nameLabel = fileInput.parentNode.querySelector('[data-team-chat-file-names]');
      if (nameLabel) nameLabel.textContent = names.length ? names.join(', ') : 'Max. 10 MB je Datei';
    }
  }

  function getEmployeeAvatarUrl(employee) {
    var github = employee && employee.github ? employee.github : null;
    if (!github) return getDefaultEmployeeAvatarDataUrl(employee);

    if (github.avatarUrl) {
      return String(github.avatarUrl).trim();
    }

    var username = String(github.username || '').trim();
    if (!username && github.profileUrl) {
      var match = String(github.profileUrl).match(/github\.com\/([^\/#?]+)/i);
      if (match && match[1]) username = match[1];
    }

    username = username.replace(/^@+/, '').replace(/\/$/, '').replace(/[^A-Za-z0-9-]/g, '');
    return username ? 'https://github.com/' + encodeURIComponent(username) + '.png?size=96' : getDefaultEmployeeAvatarDataUrl(employee);
  }

  function getTaskProgressValue(task) {
    var progress = typeof task.progress === 'number' && !isNaN(task.progress) ? task.progress : null;
    if (progress === null) {
      if (task.status === 'done') return 100;
      if (task.status === 'review') return 85;
      if (task.status === 'in-progress') return 55;
      if (task.status === 'todo') return 10;
      return 0;
    }

    if (progress < 0) return 0;
    if (progress > 100) return 100;
    return Math.round(progress);
  }

  function getTaskProgressToday(task, todayKey) {
    var history = Array.isArray(task && task.history) ? task.history : [];
    var firstTodayAt = Infinity;
    history.forEach(function(entry) {
      if (!entry || getProjectProgressDateKey(entry.at) !== todayKey) return;
      var timestamp = new Date(entry.at).getTime();
      if (isFinite(timestamp) && timestamp < firstTodayAt) firstTodayAt = timestamp;
    });
    if (!isFinite(firstTodayAt)) return 0;

    var baselineEntry = null;
    var baselineAt = -Infinity;
    history.forEach(function(entry) {
      if (!entry || !entry.at) return;
      var timestamp = new Date(entry.at).getTime();
      if (isFinite(timestamp) && timestamp < firstTodayAt && timestamp > baselineAt) {
        baselineAt = timestamp;
        baselineEntry = entry;
      }
    });

    var baseline = baselineEntry ? Math.max(0, Math.min(100, Math.round(Number(baselineEntry.progress) || 0))) : 0;
    return Math.max(0, Math.min(100 - baseline, getTaskProgressValue(task) - baseline));
  }

  function normalizeTaskStatus(task) {
    var status = String(task && task.status || '').trim().toLowerCase();
    if (status === 'in progress' || status === 'in arbeit' || status === 'inarbeit') return 'in-progress';
    return status;
  }

  function getTeamLoadProgressAccent(progress) {
    if (progress >= 80) return '#58d39b';
    if (progress >= 40) return '#4fa9ff';
    return '#ffa85a';
  }

  function getEmployeeTeamLoadTasks(employee, tasks) {
    var employeeId = String(employee && employee.id || '');
    var employeeName = String(employee && employee.name || '').trim().toLowerCase();

    return (tasks || []).filter(function(task) {
      if (!task) return false;
      if (normalizeTaskStatus(task) !== 'in-progress') return false;
      if (employeeId && String(task.assigneeId || '') === employeeId) return true;
      if (task.employeeName && String(task.employeeName).trim().toLowerCase() === employeeName) return true;
      return false;
    }).sort(function(a, b) {
      var diff = getTaskProgressValue(b) - getTaskProgressValue(a);
      if (diff !== 0) return diff;

      if (a.status === 'in-progress' && b.status !== 'in-progress') return -1;
      if (b.status === 'in-progress' && a.status !== 'in-progress') return 1;

      return String(a.title || '').localeCompare(String(b.title || ''), 'de');
    });
  }

  function getLocalDateKey(date) {
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  }

  function getTaskAssigneeIdList(task) {
    var ids = [];
    function add(value) {
      var id = String(value || '').trim();
      if (id && ids.indexOf(id) === -1) ids.push(id);
    }
    if (task && Array.isArray(task.assigneeIds)) task.assigneeIds.forEach(add);
    add(task && task.assigneeId);
    add(task && task.employeeId);
    return ids;
  }

  function getTaskImportedCommits(task) {
    var commitImport = task && task.githubCommitImport;
    return commitImport && Array.isArray(commitImport.commits) ? commitImport.commits.filter(Boolean) : [];
  }

  function parseCompletionTimestamp(value) {
    var timestamp = Date.parse(String(value || ''));
    return isFinite(timestamp) && timestamp > 0 ? timestamp : 0;
  }

  function matchesEmployee(employeeId, employeeName, assigneeIds, assigneeName) {
    if (employeeId && assigneeIds.indexOf(employeeId) !== -1) return true;
    return !!employeeName && String(assigneeName || '').trim().toLowerCase() === employeeName;
  }

  // Returns when the task was completed and by whom. GitHub commit documentation tasks are
  // created directly as "done", so their real completion time is the commit date.
  function getTaskCompletionDetails(task, employeeId) {
    var assigneeIds = getTaskAssigneeIdList(task);
    var at = parseCompletionTimestamp(task && task.completedAt);

    var commits = getTaskImportedCommits(task);
    if (!at && commits.length) {
      var ownCommits = employeeId ? commits.filter(function(commit) { return String(commit.employeeId || '') === employeeId; }) : [];
      (ownCommits.length ? ownCommits : commits).forEach(function(commit) {
        at = Math.max(at, parseCompletionTimestamp(commit.date));
      });
      commits.forEach(function(commit) {
        var commitEmployeeId = String(commit.employeeId || '').trim();
        if (commitEmployeeId && assigneeIds.indexOf(commitEmployeeId) === -1) assigneeIds.push(commitEmployeeId);
      });
    }

    if (!at) {
      var history = Array.isArray(task && task.history) ? task.history : [];
      for (var index = history.length - 1; index >= 0; index--) {
        var entry = history[index];
        if (!entry || entry.status !== 'done') continue;
        var previous = history[index - 1];
        if (previous && previous.status === 'done') continue;
        at = parseCompletionTimestamp(entry.at);
        if (entry.assigneeId && assigneeIds.indexOf(String(entry.assigneeId)) === -1) assigneeIds.unshift(String(entry.assigneeId));
        break;
      }
    }

    return { at: at, assigneeIds: assigneeIds };
  }

  function getSubtaskCompletionDetails(task, subtask) {
    var at = parseCompletionTimestamp(subtask && subtask.completedAt);
    var commitEmployeeId = '';
    var sha = String(subtask && subtask.sourceCommitSha || '');
    if (sha) {
      getTaskImportedCommits(task).some(function(commit) {
        if (String(commit.sha || '') !== sha) return false;
        if (!at) at = parseCompletionTimestamp(commit.date);
        commitEmployeeId = String(commit.employeeId || '');
        return true;
      });
    }
    var ownAssigneeId = String(subtask && subtask.assigneeId || commitEmployeeId || '').trim();
    return { at: at, assigneeIds: ownAssigneeId ? [ownAssigneeId] : getTaskAssigneeIdList(task), ownAssignee: !!ownAssigneeId };
  }

  function isTimestampOnDay(timestamp, todayKey) {
    return timestamp > 0 && getLocalDateKey(new Date(timestamp)) === todayKey;
  }

  function matchesCompletionEvent(entry, employeeId, employeeName, task) {
    var ids = Array.isArray(entry.assigneeIds) ? entry.assigneeIds.map(String).filter(Boolean) : [];
    if (ids.length || entry.employeeName) return matchesEmployee(employeeId, employeeName, ids, ids.length ? '' : entry.employeeName);
    return matchesEmployee(employeeId, employeeName, getTaskAssigneeIdList(task), task.employeeName || task.assigneeName);
  }

  function getTaskCompletionOnDay(task, employeeId, employeeName, todayKey) {
    var events = (Array.isArray(task.completionEvents) ? task.completionEvents : []).filter(function(entry) {
      return entry && entry.kind === 'task';
    });
    if (events.length) {
      return events.reduce(function(latest, entry) {
        var at = parseCompletionTimestamp(entry.at);
        return isTimestampOnDay(at, todayKey) && matchesCompletionEvent(entry, employeeId, employeeName, task) ? Math.max(latest, at) : latest;
      }, 0);
    }
    if (normalizeTaskStatus(task) === 'done') {
      var completion = getTaskCompletionDetails(task, employeeId);
      return isTimestampOnDay(completion.at, todayKey) &&
        matchesEmployee(employeeId, employeeName, completion.assigneeIds, task.employeeName || task.assigneeName) ? completion.at : 0;
    }
    var history = Array.isArray(task.history) ? task.history : [];
    return history.reduce(function(latest, entry, index) {
      if (!entry || entry.status !== 'done' || (index && history[index - 1] && history[index - 1].status === 'done')) return latest;
      var at = parseCompletionTimestamp(entry.at);
      return isTimestampOnDay(at, todayKey) && matchesEmployee(employeeId, employeeName,
        entry.assigneeId ? [String(entry.assigneeId)] : [], '') ? Math.max(latest, at) : latest;
    }, 0);
  }

  function getEmployeeCompletedTodayTasks(employee, tasks, todayKey) {
    var employeeId = String(employee && employee.id || '');
    var employeeName = String(employee && employee.name || '').trim().toLowerCase();
    var entries = [];

    (tasks || []).forEach(function(task) {
      if (!task) return;
      var at = getTaskCompletionOnDay(task, employeeId, employeeName, todayKey);
      if (at) entries.push({ task: task, at: at });
    });

    return entries.sort(function(a, b) { return b.at - a.at; }).map(function(entry) { return entry.task; });
  }

  function getCommitStepTitle(commit) {
    var title = String(commit && commit.title || '').trim();
    if (!title) title = String(commit && commit.message || '').split('\n')[0].trim();
    return title || 'Commit';
  }

  function buildCommitStep(commit) {
    return {
      type: 'commit',
      title: getCommitStepTitle(commit),
      at: parseCompletionTimestamp(commit && commit.date),
      sha: String(commit && commit.sha || ''),
      url: String(commit && commit.url || ''),
      branches: Array.isArray(commit && commit.branches) ? commit.branches.filter(Boolean).map(String) : (commit && commit.branch ? [String(commit.branch)] : [])
    };
  }

  function getSubtaskStepTitle(subtask) {
    var title = String(subtask && subtask.title || '').trim();
    var germanPart = title.match(/^DE:\s*(.+?)\s*\|\s*EN:/);
    return (germanPart ? germanPart[1] : title) || 'Teilaufgabe';
  }

  function findCommitEmployeeId(commit, employees) {
    var login = String(commit && commit.authorLogin || '').trim().replace(/^@/, '').toLowerCase();
    var author = String(commit && commit.author || '').trim().toLowerCase();
    if (!login && !author) return '';
    var matches = (employees || []).filter(function(employee) {
      if (!employee || !employee.id) return false;
      var github = employee.github || {};
      var username = String(github.username || '').trim().replace(/^@/, '').toLowerCase();
      if (login) return username === login;
      return Array.isArray(github.aliases) && github.aliases.some(function(alias) {
        return String(alias || '').trim().toLowerCase() === author;
      });
    });
    return matches.length === 1 ? String(matches[0].id) : '';
  }

  // Today's commits from the project GitHub caches that are not yet documented in any task,
  // computed once per render because the caches can hold tens of thousands of commits.
  function getUndocumentedCommitsForDay(tasks, projects, employees, todayKey) {
    var documented = Object.create(null);
    (tasks || []).forEach(function(task) {
      if (!task) return;
      (Array.isArray(task.sourceCommitShas) ? task.sourceCommitShas : []).forEach(function(sha) { documented[String(sha)] = true; });
      getTaskImportedCommits(task).forEach(function(commit) { documented[String(commit.sha || '')] = true; });
      (Array.isArray(task.subtasks) ? task.subtasks : []).forEach(function(subtask) {
        if (subtask && subtask.sourceCommitSha) documented[String(subtask.sourceCommitSha)] = true;
      });
    });

    var dayStart = new Date(todayKey + 'T00:00:00');
    var utcDays = {};
    [-1, 0, 1].forEach(function(offset) {
      utcDays[new Date(dayStart.getTime() + offset * 86400000).toISOString().slice(0, 10)] = true;
    });

    var result = [];
    (projects || []).forEach(function(project) {
      var commits = project && Array.isArray(project.githubCommits) ? project.githubCommits : [];
      commits.forEach(function(commit) {
        if (!commit || !utcDays[String(commit.date || '').slice(0, 10)]) return;
        var sha = String(commit.sha || '');
        if (!sha || documented[sha]) return;
        var at = parseCompletionTimestamp(commit.date);
        if (!isTimestampOnDay(at, todayKey)) return;
        var employeeId = findCommitEmployeeId(commit, employees);
        if (!employeeId) return;
        documented[sha] = true;
        result.push({ project: project, commit: commit, employeeId: employeeId });
      });
    });
    return result;
  }

  // Daily work log of an employee: completed tasks, tasks with subtasks completed today and
  // today's GitHub commits, each listed with the development steps that belong to it.
  function getEmployeeDailyWorkLog(employee, tasks, todayKey, undocumentedCommits) {
    var employeeId = String(employee && employee.id || '');
    var employeeName = String(employee && employee.name || '').trim().toLowerCase();
    var doneTasks = getEmployeeCompletedTodayTasks(employee, tasks, todayKey);
    var groups = [];
    var counts = { tasks: 0, subtasks: 0, commits: 0, knowledge: 0 };

    (tasks || []).forEach(function(task) {
      if (!task) return;
      var isDone = doneTasks.indexOf(task) !== -1;
      var steps = [];
      var importedShas = Object.create(null);
      var knowledgeKeys = Object.create(null);
      var completedSubtasks = Object.create(null);
      if (task.source === 'project-knowledge-process') {
        (Array.isArray(task.knowledgeActivity) ? task.knowledgeActivity : []).forEach(function(entry) {
          if (!entry || !entry.key || !isTimestampOnDay(parseCompletionTimestamp(entry.at), todayKey)) return;
          if (!matchesEmployee(employeeId, employeeName, entry.employeeId ? [String(entry.employeeId)] : getTaskAssigneeIdList(task),
            entry.employeeId ? '' : (task.employeeName || task.assigneeName))) return;
          var subtask = (task.subtasks || []).find(function(item) { return item && item.knowledgeKey === entry.key; });
          knowledgeKeys[entry.key] = true;
          steps.push({ type: 'knowledge', title: String(entry.title || 'Projektwissen'), detail: String(entry.detail || ''),
            at: parseCompletionTimestamp(entry.at), subtaskId: subtask ? String(subtask.id || '') : '' });
        });
      }

      getTaskImportedCommits(task).forEach(function(commit) {
        importedShas[String(commit.sha || '')] = true;
        var at = parseCompletionTimestamp(commit.date);
        if (!isTimestampOnDay(at, todayKey)) return;
        var commitEmployeeId = String(commit.employeeId || '');
        if (commitEmployeeId ? commitEmployeeId !== employeeId : !isDone) return;
        steps.push(buildCommitStep(commit));
      });

      (Array.isArray(task.completionEvents) ? task.completionEvents : []).forEach(function(entry) {
        if (!entry || entry.kind !== 'subtask') return;
        if (entry.sourceCommitSha && importedShas[String(entry.sourceCommitSha)]) return;
        var at = parseCompletionTimestamp(entry.at);
        if (!isTimestampOnDay(at, todayKey) || !matchesCompletionEvent(entry, employeeId, employeeName, task)) return;
        completedSubtasks[String(entry.subtaskId || '')] = true;
        steps.push({ type: 'subtask', title: getSubtaskStepTitle(entry), at: at, subtaskId: String(entry.subtaskId || '') });
      });

      (Array.isArray(task.subtasks) ? task.subtasks : []).forEach(function(subtask) {
        if (!subtask || !subtask.completed) return;
        if (completedSubtasks[String(subtask.id || '')]) return;
        if (task.source === 'project-knowledge-process') {
          var key = String(subtask.knowledgeKey || '');
          var detail = String(task.knowledgeProgressDetails && task.knowledgeProgressDetails[key] || '');
          if (!key || knowledgeKeys[key] || /^skipped\b/.test(detail) || /\bmanuell abgeschlossen\b/.test(detail)) return;
          if (key.indexOf('generation:') !== 0 && key.indexOf('buildout:') !== 0 && !/^phase:[^:]+:(document|progress)$/.test(key)) return;
        }
        if (subtask.sourceCommitSha && importedShas[String(subtask.sourceCommitSha)]) return;
        var completion = getSubtaskCompletionDetails(task, subtask);
        if (!isTimestampOnDay(completion.at, todayKey)) return;
        var assigneeName = completion.ownAssignee ? '' : (task.employeeName || task.assigneeName);
        if (!matchesEmployee(employeeId, employeeName, completion.assigneeIds, assigneeName)) return;
        steps.push({ type: task.source === 'project-knowledge-process' ? 'knowledge' : 'subtask',
          title: getSubtaskStepTitle(subtask), at: completion.at, subtaskId: String(subtask.id || ''),
          detail: task.source === 'project-knowledge-process' ? detail.replace(/^done\s*·?\s*/, '') : '' });
      });

      if (!isDone && !steps.length) return;
      steps.sort(function(a, b) { return task.source === 'project-knowledge-process' ? b.at - a.at : a.at - b.at; });
      var latestStepAt = steps.reduce(function(max, step) { return Math.max(max, step.at); }, 0);
      var subtasks = Array.isArray(task.subtasks) ? task.subtasks : [];
      groups.push({
        kind: isDone ? 'task' : 'progress',
        task: task,
        at: isDone ? getTaskCompletionOnDay(task, employeeId, employeeName, todayKey) : latestStepAt,
        reopened: isDone && normalizeTaskStatus(task) !== 'done',
        steps: steps,
        subtaskTotal: subtasks.length,
        subtaskDone: subtasks.filter(function(subtask) { return subtask && subtask.completed; }).length
      });
      if (isDone) counts.tasks++;
      steps.forEach(function(step) { counts[step.type === 'commit' ? 'commits' : (step.type === 'knowledge' ? 'knowledge' : 'subtasks')]++; });
    });

    var commitsByProject = Object.create(null);
    (undocumentedCommits || []).forEach(function(entry) {
      if (entry.employeeId !== employeeId) return;
      var key = String(entry.project && entry.project.id || '');
      if (!commitsByProject[key]) {
        commitsByProject[key] = { kind: 'commits', project: entry.project, at: 0, steps: [] };
        groups.push(commitsByProject[key]);
      }
      var step = buildCommitStep(entry.commit);
      commitsByProject[key].steps.push(step);
      commitsByProject[key].at = Math.max(commitsByProject[key].at, step.at);
      counts.commits++;
    });
    Object.keys(commitsByProject).forEach(function(key) {
      commitsByProject[key].steps.sort(function(a, b) { return a.at - b.at; });
    });

    groups.sort(function(a, b) { return b.at - a.at; });
    return { groups: groups, counts: counts };
  }

  function getTaskProjectLabel(task, projectsById) {
    var projectIds = Array.isArray(task && task.projectIds) ? task.projectIds : (task && task.projectId ? [task.projectId] : []);
    var projectNames = projectIds.map(function(id) {
      var project = projectsById[String(id)];
      return project ? String(project.title || project.name || '').trim() : '';
    }).filter(Boolean);
    if (projectNames.length) return projectNames.join(', ');
    return String(task && (task.projectTitle || task.projectName) || '').trim();
  }

  function getDashboardEmployeesSnapshot() {
    var employees = window.DataLayer && typeof window.DataLayer.getEmployees === 'function'
      ? (window.DataLayer.getEmployees() || [])
      : [];

    if (employees.length) return employees;

    try {
      var raw = window.localStorage ? window.localStorage.getItem('pd_employees') : '';
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter(function(item) { return item && typeof item === 'object'; }) : [];
    } catch (_err) {
      return [];
    }
  }

  function getTeamLoadEmployeeRows(employees, tasks, projects) {
    var rows = [];
    var seen = {};
    var todayKey = getLocalDateKey(new Date());
    var undocumentedCommits = getUndocumentedCommitsForDay(tasks, projects, employees, todayKey);

    (employees || []).forEach(function(employee) {
      if (!employee) return;
      var key = employee.id ? 'id:' + String(employee.id) : 'name:' + String(employee.name || '').trim().toLowerCase();
      if (!key || seen[key]) return;
      seen[key] = true;
      rows.push({
        employee: employee,
        activeTasks: getEmployeeTeamLoadTasks(employee, tasks),
        dailyLog: getEmployeeDailyWorkLog(employee, tasks, todayKey, undocumentedCommits)
      });
    });

    if (rows.length) return rows;

    function addFallbackEmployee(assigneeId, assigneeName) {
      assigneeId = String(assigneeId || '').trim();
      assigneeName = String(assigneeName || '').trim();
      if (!assigneeId && !assigneeName) return;
      var key = assigneeId ? 'id:' + assigneeId : 'name:' + assigneeName.toLowerCase();
      if (seen[key]) return;
      seen[key] = true;
      var fallbackEmployee = {
        id: assigneeId,
        name: assigneeName || 'Mitarbeiter',
        github: null,
        currentActivity: ''
      };
      rows.push({
        employee: fallbackEmployee,
        activeTasks: getEmployeeTeamLoadTasks(fallbackEmployee, tasks),
        dailyLog: getEmployeeDailyWorkLog(fallbackEmployee, tasks, todayKey, undocumentedCommits)
      });
    }
    (tasks || []).forEach(function(task) {
      if (!task) return;
      addFallbackEmployee(task.assigneeId || task.employeeId, task.employeeName || task.assigneeName);
      (Array.isArray(task.completionEvents) ? task.completionEvents : []).forEach(function(entry) {
        if (!entry || !isTimestampOnDay(parseCompletionTimestamp(entry.at), todayKey)) return;
        var ids = Array.isArray(entry.assigneeIds) ? entry.assigneeIds : [];
        if (!ids.length) addFallbackEmployee('', entry.employeeName);
        ids.forEach(function(id) { addFallbackEmployee(id, ids.length === 1 ? entry.employeeName : ''); });
      });
      (Array.isArray(task.knowledgeActivity) ? task.knowledgeActivity : []).forEach(function(entry) {
        if (entry && isTimestampOnDay(parseCompletionTimestamp(entry.at), todayKey)) addFallbackEmployee(entry.employeeId, '');
      });
    });

    return rows;
  }

  // --- Team-Load Donut-Chart ---
  function isEmployeeDashboardOnline(employee) {
    return !!(window.AuthManager && typeof window.AuthManager.isEmployeeDashboardOnline === 'function' && window.AuthManager.isEmployeeDashboardOnline(employee));
  }

  function getEmployeeDashboardPresenceTimestamp(employee) {
    var timestamp = Date.parse(String(employee && employee.dashboardPresenceAt || ''));
    var todayKey = getLocalDateKey(new Date());
    if (isFinite(timestamp) && timestamp > 0 && getLocalDateKey(new Date(timestamp)) === todayKey) {
      return timestamp;
    }

    var dailyStatus = employee && employee.dailyWorkStatus;
    var dailyStatusTimestamp = Date.parse(String(dailyStatus && dailyStatus.updatedAt || ''));
    if (dailyStatus && String(dailyStatus.date || '') === todayKey &&
        isFinite(dailyStatusTimestamp) && dailyStatusTimestamp > 0 &&
        getLocalDateKey(new Date(dailyStatusTimestamp)) === todayKey) {
      return dailyStatusTimestamp;
    }

    return isFinite(timestamp) && timestamp > 0 ? timestamp : 0;
  }

  function hasEmployeeDashboardPresenceToday(employee, todayKey) {
    var timestamp = getEmployeeDashboardPresenceTimestamp(employee);
    return timestamp > 0 && getLocalDateKey(new Date(timestamp)) === todayKey;
  }

  function formatDashboardPresenceElapsed(timestamp) {
    var elapsedMinutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
    if (elapsedMinutes < 1) return 'gerade eben';
    if (elapsedMinutes < 60) return 'vor ' + elapsedMinutes + ' Min.';
    var hours = Math.floor(elapsedMinutes / 60);
    var minutes = elapsedMinutes % 60;
    return 'vor ' + hours + ' Std.' + (minutes ? ' ' + minutes + ' Min.' : '');
  }

  function openDoneTaskDetail(taskId, options) {
    if (!taskId) return;
    if (window.KanbanBoard && typeof window.KanbanBoard.openTaskDetail === 'function') {
      window.KanbanBoard.openTaskDetail(taskId, options);
      return;
    }
    if (window.AppShell && typeof window.AppShell.navigateTo === 'function') window.AppShell.navigateTo('kanban');
    window.setTimeout(function() {
      if (window.KanbanBoard && typeof window.KanbanBoard.focusTask === 'function') window.KanbanBoard.focusTask(taskId);
    }, 0);
  }

  function openDoneCommitDetail(sha, projectId) {
    var overlay = document.getElementById('modal-overlay');
    var content = document.getElementById('modal-content');
    var project = (window.DataLayer.getProjects() || []).filter(function(item) { return item && String(item.id) === String(projectId); })[0];
    var commit = project && Array.isArray(project.githubCommits) ? project.githubCommits.filter(function(item) { return item && String(item.sha) === String(sha); })[0] : null;
    if (!overlay || !content || !commit) return;
    var message = String(commit.message || '').trim();
    var title = message.split('\n')[0].trim() || 'Commit';
    var body = message.slice(title.length).trim();
    var dateLabel = commit.date ? new Date(commit.date).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : '';
    var projectTitle = String(project.title || project.name || 'Projekt');
    var shortSha = escapeHtml(String(commit.sha).slice(0, 7));
    content.innerHTML = '<div class="kanban-task-detail-header"><div><p class="kanban-task-detail-eyebrow">' + escapeHtml(projectTitle) + ' · Commit ohne Aufgabe</p><h2>' + escapeHtml(title) + '</h2></div>' +
      '<button type="button" class="kanban-icon-btn" data-close-done-commit title="Schließen" aria-label="Schließen"><span class="material-symbols-rounded" aria-hidden="true">close</span></button></div>' +
      '<dl class="kanban-task-detail-grid">' +
      '<div class="kanban-task-detail-field"><dt>Commit</dt><dd>' + (commit.url ? '<a href="' + escapeHtml(commit.url) + '" target="_blank" rel="noopener noreferrer">' + shortSha + '</a>' : shortSha) + '</dd></div>' +
      '<div class="kanban-task-detail-field"><dt>Autor</dt><dd>' + escapeHtml(commit.author || commit.authorLogin || '–') + '</dd></div>' +
      '<div class="kanban-task-detail-field"><dt>Zeitpunkt</dt><dd>' + escapeHtml(dateLabel || '–') + '</dd></div>' +
      '<div class="kanban-task-detail-field"><dt>Projekt</dt><dd>' + escapeHtml(projectTitle) + '</dd></div>' +
      '</dl>' +
      '<section class="kanban-task-detail-section"><h3>Commit-Nachricht</h3><div class="kanban-task-detail-copy">' + escapeHtml(body || title) + '</div></section>' +
      '<p class="text-muted">Dieser Commit ist noch keiner Aufgabe zugeordnet.</p>' +
      '<div class="modal-actions"><button type="button" class="btn btn-primary" data-close-done-commit>Schließen</button></div>';
    overlay.classList.remove('hidden');
    Array.prototype.forEach.call(content.querySelectorAll('[data-close-done-commit]'), function(button) {
      button.addEventListener('click', function() {
        overlay.classList.add('hidden');
        content.innerHTML = '';
      });
    });
  }

  function getExpandedTeamLoadDoneKeys(container) {
    var expandedKeys = Object.create(null);
    if (!container || typeof container.querySelectorAll !== 'function') return expandedKeys;
    Array.prototype.forEach.call(container.querySelectorAll('.team-load-done-more[open][data-expand-key]'), function(details) {
      var key = details.getAttribute('data-expand-key');
      if (key) expandedKeys[key] = true;
    });
    return expandedKeys;
  }

  function formatDoneStepTime(timestamp) {
    return timestamp ? new Date(timestamp).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : '';
  }

  function buildTeamLoadDoneOpenAttrs(group, step) {
    if (group.kind === 'commits') {
      return ' data-open-done-commit="' + escapeHtml(step ? step.sha : '') + '" data-project-id="' + escapeHtml(String(group.project && group.project.id || '')) + '"';
    }
    var attrs = ' data-open-done-task="' + escapeHtml(String(group.task.id || '')) + '"';
    if (step && (step.type === 'subtask' || step.type === 'knowledge') && step.subtaskId) attrs += ' data-focus-subtask="' + escapeHtml(step.subtaskId) + '"';
    if (step && step.type === 'commit' && step.sha) attrs += ' data-focus-sha="' + escapeHtml(step.sha) + '"';
    return attrs;
  }

  function buildTeamLoadDoneStepHtml(step, group) {
    var html = '<li class="team-load-done-step is-' + step.type + '">';
    html += '<span class="team-load-done-step-time">' + escapeHtml(formatDoneStepTime(step.at)) + '</span>';
    if (step.type === 'commit') {
      var shortSha = step.sha.slice(0, 7);
      if (step.url) {
        html += '<a class="team-load-done-step-sha" href="' + escapeHtml(step.url) + '" target="_blank" rel="noopener noreferrer" title="Commit ' + escapeHtml(step.sha) + ' auf GitHub öffnen">' + escapeHtml(shortSha) + '</a>';
      } else {
        html += '<span class="team-load-done-step-sha">' + escapeHtml(shortSha) + '</span>';
      }
      if (step.branches && step.branches.length) {
        var branchLabel = step.branches.join(', ');
        html += '<span class="team-load-done-step-branch" title="Branch: ' + escapeHtml(branchLabel) + '"><span class="material-symbols-rounded" aria-hidden="true">call_split</span>' + escapeHtml(step.branches[0]) + (step.branches.length > 1 ? ' +' + (step.branches.length - 1) : '') + '</span>';
      }
    } else if (step.type === 'knowledge') {
      html += '<span class="team-load-done-step-badge">Projektwissen</span>';
    } else {
      html += '<span class="team-load-done-step-badge">Teilaufgabe</span>';
    }
    if (step.type === 'knowledge') html += '<span class="team-load-done-step-copy">';
    html += '<button type="button" class="team-load-done-step-title team-load-done-open"' + buildTeamLoadDoneOpenAttrs(group, step) + ' title="' + escapeHtml(step.title) + '">' + escapeHtml(step.title) + '</button>';
    if (step.type === 'knowledge') {
      if (step.detail) html += '<span class="team-load-done-step-detail" title="' + escapeHtml(step.detail) + '">' + escapeHtml(step.detail) + '</span>';
      html += '</span>';
    }
    return html + '</li>';
  }

  function buildTeamLoadDoneLabelsHtml(task, labelsById) {
    var labels = Array.isArray(task && task.labels) ? task.labels : [];
    if (!labels.length) return '';

    var legendColors = [
      'var(--accent-blue)',
      'var(--accent-red)',
      'var(--accent-green)',
      'var(--accent-purple)',
      'var(--accent-yellow)',
      'var(--accent-cyan, #22b8cf)'
    ];
    var html = '<span class="team-load-done-labels" aria-label="Aufgabenlabels">';
    labels.forEach(function(value, index) {
      var id = String(value || '');
      var label = labelsById[id];
      var name = String(label && label.name || id).trim();
      if (!name) return;
      var color = label && /^#[0-9a-f]{6}$/i.test(label.color || '')
        ? label.color
        : legendColors[index % legendColors.length];
      html += '<span class="team-load-done-label" style="--task-label-color:' + color + '" title="' + escapeHtml(name) + '">' + escapeHtml(name) + '</span>';
    });
    return html + '</span>';
  }

  function buildTeamLoadDoneGroupHtml(group, employeeKey, expandedDoneKeys, labelsById) {
    var icon = group.kind === 'task' ? 'check_circle' : (group.kind === 'commits' ? 'commit' : 'checklist');
    var title;
    var groupKey;
    if (group.kind === 'commits') {
      title = 'Commits ohne Aufgabe';
      groupKey = 'commits:' + String(group.project && group.project.id || '');
    } else {
      title = String(group.task.title || 'Aufgabe').trim() || 'Aufgabe';
      groupKey = 'task:' + String(group.task.id || '');
    }

    var html = '<li class="team-load-done-item is-' + group.kind + '"><span class="material-symbols-rounded" aria-hidden="true">' + icon + '</span><span class="team-load-done-copy">';
    if (group.kind === 'commits') {
      html += '<span class="team-load-done-title" title="' + escapeHtml(title) + '">' + escapeHtml(title) + '</span>';
    } else {
      html += '<button type="button" class="team-load-done-title team-load-done-open"' + buildTeamLoadDoneOpenAttrs(group) + ' title="' + escapeHtml(title) + '">' + escapeHtml(title) + '</button>';
    }
    if (group.task) html += buildTeamLoadDoneLabelsHtml(group.task, labelsById);
    if (group.reopened) html += '<span class="team-load-done-progress">Wieder geöffnet</span>';
    if (group.kind === 'progress') html += '<span class="team-load-done-progress">Teilaufgaben ' + group.subtaskDone + '/' + group.subtaskTotal + '</span>';
    if (group.steps.length) {
      html += '<ul class="team-load-done-steps" aria-label="Entwicklungsschritte">';
      group.steps.slice(0, 3).forEach(function(step) { html += buildTeamLoadDoneStepHtml(step, group); });
      html += '</ul>';
      if (group.steps.length > 3) {
        var stepsKey = 'steps:' + employeeKey + ':' + groupKey;
        html += '<details class="team-load-done-more" data-expand-key="' + escapeHtml(stepsKey) + '"' + (expandedDoneKeys[stepsKey] ? ' open' : '') + '>';
        html += '<summary>+' + (group.steps.length - 3) + ' weitere Schritte</summary><ul class="team-load-done-steps">';
        group.steps.slice(3).forEach(function(step) { html += buildTeamLoadDoneStepHtml(step, group); });
        html += '</ul></details>';
      }
    }
    return html + '</span></li>';
  }

  function getTeamLoadDoneProjectInfo(group, projectsById) {
    if (group.kind === 'commits') {
      var projectLabel = String(group.project && (group.project.title || group.project.name) || '').trim() || 'Ohne Projekt';
      var projectId = String(group.project && group.project.id || '');
      return { label: projectLabel, key: projectId ? 'project:' + projectId : 'label:' + projectLabel.toLocaleLowerCase('de-DE') };
    }
    var projectIds = Array.isArray(group.task.projectIds) ? group.task.projectIds : (group.task.projectId ? [group.task.projectId] : []);
    projectIds = projectIds.map(String).filter(Boolean).sort();
    var label = getTaskProjectLabel(group.task, projectsById) || 'Ohne Projekt';
    var projectKey = projectIds.length === 1 ? 'project:' + projectIds[0] : 'projects:' + projectIds.join('|');
    return { label: label, key: projectIds.length ? projectKey : 'label:' + label.toLocaleLowerCase('de-DE') };
  }

  function groupTeamLoadDoneGroups(groups, projectsById) {
    var projects = [];
    var projectsByKey = Object.create(null);
    groups.forEach(function(group) {
      var projectInfo = getTeamLoadDoneProjectInfo(group, projectsById);
      var key = projectInfo.key;
      if (!projectsByKey[key]) {
        projectsByKey[key] = { key: key, label: projectInfo.label, groups: [] };
        projects.push(projectsByKey[key]);
      }
      projectsByKey[key].groups.push(group);
    });
    return projects;
  }

  function buildTeamLoadDoneProjectHtml(projectGroup, employeeKey, expandedDoneKeys, labelsById) {
    var html = '<li class="team-load-done-project-group">';
    html += '<span class="team-load-done-project" title="' + escapeHtml(projectGroup.label) + '"><span>' + escapeHtml(projectGroup.label) + '</span></span>';
    html += '<ul class="team-load-done-project-list">';
    var limit = 3;
    projectGroup.groups.slice(0, limit).forEach(function(group) {
      html += buildTeamLoadDoneGroupHtml(group, employeeKey, expandedDoneKeys, labelsById);
    });
    html += '</ul>';
    if (projectGroup.groups.length > limit) {
      var tasksKey = 'tasks:' + employeeKey + ':' + projectGroup.key;
      html += '<details class="team-load-done-more" data-expand-key="' + escapeHtml(tasksKey) + '"' + (expandedDoneKeys[tasksKey] ? ' open' : '') + '>';
      html += '<summary>+' + (projectGroup.groups.length - limit) + ' weitere Aufgaben anzeigen</summary><ul class="team-load-done-project-list">';
      projectGroup.groups.slice(limit).forEach(function(group) {
        html += buildTeamLoadDoneGroupHtml(group, employeeKey, expandedDoneKeys, labelsById);
      });
      html += '</ul></details>';
    }
    return html + '</li>';
  }

  function getExpandedDashboardSubtaskTaskIds(container) {
    var expandedTaskIds = Object.create(null);
    if (!container || typeof container.querySelectorAll !== 'function') return expandedTaskIds;

    Array.prototype.forEach.call(container.querySelectorAll('.dashboard-subtasks-more[open][data-task-id]'), function(details) {
      var taskId = details.getAttribute('data-task-id');
      if (taskId) expandedTaskIds[taskId] = true;
    });
    return expandedTaskIds;
  }

  function buildProjectProgressCommitsHtml(task, expandedTaskIds) {
    var commits = getTaskImportedCommits(task).slice().sort(function(a, b) {
      return parseCompletionTimestamp(b.date) - parseCompletionTimestamp(a.date);
    });
    if (!commits.length) return '';

    var taskId = String(task.id || '');
    function renderCommit(commit) {
      var sha = String(commit.sha || '');
      var title = getCommitStepTitle(commit);
      return '<li><span class="material-symbols-rounded" aria-hidden="true">commit</span>' +
        '<button type="button" class="project-progress-commit-title" data-open-done-task="' + escapeHtml(taskId) + '" data-focus-sha="' + escapeHtml(sha) + '" title="' + escapeHtml(title) + '">' +
        escapeHtml(title) + '</button>' + (sha ? '<span class="project-progress-commit-sha">' + escapeHtml(sha.slice(0, 7)) + '</span>' : '') + '</li>';
    }

    var html = '<div class="project-progress-commits"><span class="project-progress-commits-label">Zugeordnete Commits · ' + commits.length + '</span>';
    html += '<ul>' + commits.slice(0, 2).map(renderCommit).join('') + '</ul>';
    if (commits.length > 2) {
      html += '<details class="project-progress-commits-more" data-task-id="' + escapeHtml(taskId) + '"' + (taskId && expandedTaskIds[taskId] ? ' open' : '') + '>';
      html += '<summary>Weitere Commits (' + (commits.length - 2) + ')</summary><ul>' + commits.slice(2).map(renderCommit).join('') + '</ul></details>';
    }
    return html + '</div>';
  }

  function buildDashboardSubtasksHtml(task, expandedSubtaskTaskIds) {
    var subtasks = task && Array.isArray(task.subtasks) ? task.subtasks : [];
    if (!subtasks.length) return '';

    var taskId = String(task.id || '');
    var isExpanded = !!(taskId && expandedSubtaskTaskIds[taskId]);
    var completedCount = subtasks.filter(function(subtask) { return subtask && subtask.completed; }).length;
    var openSubtasks = subtasks.filter(function(subtask) { return subtask && !subtask.completed; });
    var currentSubtask = openSubtasks[0] || null;
    var upcomingSubtasks = openSubtasks.slice(1);

    var html = '<div class="dashboard-subtasks">';
    html += '<span class="dashboard-subtasks-count">Teilaufgaben ' + completedCount + '/' + subtasks.length + '</span>';
    if (currentSubtask) {
      var currentTitle = String(currentSubtask.title || 'Teilaufgabe').trim() || 'Teilaufgabe';
      html += '<div class="dashboard-subtask is-current" title="Arbeitet gerade an: ' + escapeHtml(currentTitle) + '">';
      html += '<span class="material-symbols-rounded" aria-hidden="true">play_arrow</span>';
      html += '<span class="dashboard-subtask-prefix">Aktuell:</span><span class="dashboard-subtask-title">' + escapeHtml(currentTitle) + '</span></div>';
      if (upcomingSubtasks.length) {
        var nextTitle = String(upcomingSubtasks[0].title || 'Teilaufgabe').trim() || 'Teilaufgabe';
        html += '<div class="dashboard-subtask is-next" title="Als Nächstes: ' + escapeHtml(nextTitle) + '">';
        html += '<span class="material-symbols-rounded" aria-hidden="true">schedule</span>';
        html += '<span class="dashboard-subtask-prefix">Als Nächstes:</span><span class="dashboard-subtask-title">' + escapeHtml(nextTitle) + '</span></div>';
      }
      if (upcomingSubtasks.length > 1) {
        html += '<details class="dashboard-subtasks-more" data-task-id="' + escapeHtml(taskId) + '"' + (isExpanded ? ' open' : '') + '>';
        html += '<summary><span class="material-symbols-rounded" aria-hidden="true">expand_more</span>';
        html += '<span class="dashboard-subtasks-more-label">+' + (upcomingSubtasks.length - 1) + ' weitere Teilaufgaben anzeigen</span>';
        html += '<span class="dashboard-subtasks-less-label">Weniger anzeigen</span></summary>';
        html += '<div class="dashboard-subtasks-following">';
        upcomingSubtasks.slice(1).forEach(function(subtask) {
          var followingTitle = String(subtask.title || 'Teilaufgabe').trim() || 'Teilaufgabe';
          html += '<div class="dashboard-subtask is-upcoming" title="Danach: ' + escapeHtml(followingTitle) + '">';
          html += '<span class="material-symbols-rounded" aria-hidden="true">schedule</span>';
          html += '<span class="dashboard-subtask-prefix">Danach:</span><span class="dashboard-subtask-title">' + escapeHtml(followingTitle) + '</span></div>';
        });
        html += '</div></details>';
      }
    } else {
      html += '<div class="dashboard-subtask is-done-all"><span class="material-symbols-rounded" aria-hidden="true">check_circle</span><span class="dashboard-subtask-title">Alle Teilaufgaben erledigt</span></div>';
    }
    html += '</div>';
    return html;
  }

  // Projektwissen activities (editor open, generation, buildout) reported by this employee's session.
  function getEmployeeKnowledgeActivities(employee) {
    var id = employee && employee.id !== undefined && employee.id !== null ? String(employee.id) : '';
    if (!id) return [];
    return dashboardKnowledge.runs.filter(function(run) {
      return run && run.projectId && String(run.employeeId || '') === id;
    }).sort(function(a, b) {
      return Number(a.kind === 'workspace') - Number(b.kind === 'workspace');
    });
  }

  function buildTeamLoadKnowledgeHtml(run, projectsById) {
    var project = projectsById[String(run.projectId)];
    var projectLabel = project ? String(project.title || project.name || '') : 'Projekt ' + run.projectId;
    var label = { workspace: 'Arbeitet am Projektwissen', buildout: 'KI-Wissensaufbau läuft' }[run.kind] || 'KI erzeugt Projektwissen';
    var icon = { workspace: 'menu_book', buildout: 'route' }[run.kind] || 'auto_awesome';
    var percent = Math.round(Math.max(0, Math.min(100, Number(run.percent) || 0)));
    var interactions = Array.isArray(run.interactions) ? run.interactions : [];
    var open = interactions.filter(function(item) { return item && item.status !== 'answered'; }).length;
    var drafted = interactions.filter(function(item) { return item && item.status === 'draft'; }).length;
    var detail = [run.progressLabel, run.message].filter(Boolean).join(' · ');
    var html = '<div class="team-load-task-item team-load-knowledge-item" style="--team-progress:' + percent + '%;--team-progress-accent:var(--accent-purple);">';
    html += '<span class="team-load-task-label" title="' + escapeHtml(label) + '"><span class="material-symbols-rounded" aria-hidden="true">' + icon + '</span>' + escapeHtml(label) + '</span>';
    if (projectLabel) html += '<span class="team-load-task-project" title="Projekt: ' + escapeHtml(projectLabel) + '">' + escapeHtml(projectLabel) + '</span>';
    html += '<div class="team-load-task-progress"><span class="team-load-task-track" aria-hidden="true"><span class="team-load-task-fill"></span></span><span class="team-load-task-value">' + percent + '%</span></div>';
    if (detail) html += '<div class="team-load-knowledge-detail" title="' + escapeHtml(detail) + '">' + escapeHtml(detail) + '</div>';
    if (open) html += '<div class="team-load-knowledge-questions"><span class="material-symbols-rounded" aria-hidden="true">forum</span>'
      + open + (open === 1 ? ' offene Rückfrage' : ' offene Rückfragen') + (drafted ? ' · ' + drafted + ' ausgefüllt' : '') + '</div>';
    return html + '</div>';
  }

  function renderTeamLoad() {
    var employees = getDashboardEmployeesSnapshot();
    var tasks = window.DataLayer.getTasks() || [];
    var projects = window.DataLayer.getProjects() || [];
    var container = document.getElementById('chart-team-load');
    if (!container) return;

    var labelsById = Object.create(null);
    var taskLabels = window.DataLayer.getLabels ? window.DataLayer.getLabels() || [] : [];
    if (!Array.isArray(taskLabels)) taskLabels = [];
    taskLabels.forEach(function(label) {
      if (label && label.id) labelsById[String(label.id)] = label;
    });
    var expandedSubtaskTaskIds = getExpandedDashboardSubtaskTaskIds(container);
    var expandedDoneKeys = getExpandedTeamLoadDoneKeys(container);

    var projectsById = {};
    projects.forEach(function(project) {
      if (!project || !project.id) return;
      projectsById[String(project.id)] = project;
    });

    var todayKey = getLocalDateKey(new Date());
    var authManager = window.AuthManager;
    var currentUser = authManager && typeof authManager.getCurrentUser === 'function' ? authManager.getCurrentUser() : null;
    var currentUserId = currentUser ? String(currentUser.id || '') : '';
    var employeeRows = getTeamLoadEmployeeRows(employees, tasks, projects).map(function(row) {
      row.knowledgeActivities = getEmployeeKnowledgeActivities(row.employee);
      return row;
    }).filter(function(row) {
      return row.activeTasks.length > 0 || row.knowledgeActivities.length > 0 || row.dailyLog.groups.length > 0 ||
        hasEmployeeDashboardPresenceToday(row.employee, todayKey);
    }).sort(function(a, b) {
      var aWorking = a.activeTasks.length + a.knowledgeActivities.length;
      var bWorking = b.activeTasks.length + b.knowledgeActivities.length;
      if (bWorking !== aWorking) return bWorking - aWorking;
      var onlineDifference = Number(isEmployeeDashboardOnline(b.employee)) - Number(isEmployeeDashboardOnline(a.employee));
      if (onlineDifference) return onlineDifference;
      var aDoneToday = a.dailyLog.groups.length;
      var bDoneToday = b.dailyLog.groups.length;
      if (bDoneToday !== aDoneToday) return bDoneToday - aDoneToday;
      var presenceDifference = getEmployeeDashboardPresenceTimestamp(b.employee) - getEmployeeDashboardPresenceTimestamp(a.employee);
      if (presenceDifference) return presenceDifference;
      return String(a.employee.name || '').localeCompare(String(b.employee.name || ''), 'de');
    });

    if (employeeRows.length === 0) {
      setHtmlIfChanged(container, employees.length
        ? '<h3>Aufgabenverteilung</h3><p class="chart-empty">Heute war noch niemand im Dashboard aktiv.</p>'
        : '<h3>Aufgabenverteilung</h3><p class="chart-empty">Nicht genügend Daten für Chart.</p>');
      return;
    }

    var html = '<h3>Aufgabenverteilung</h3>';
    html += '<div class="team-load-grid">';

    employeeRows.forEach(function(row) {
      var employee = row.employee || {};
      var activeTasks = row.activeTasks || [];
      var knowledgeActivities = row.knowledgeActivities || [];
      var dailyLog = row.dailyLog || { groups: [], counts: { tasks: 0, subtasks: 0, commits: 0 } };
      var avatarUrl = getEmployeeAvatarUrl(employee);
      var profileUrl = employee.github && employee.github.profileUrl ? String(employee.github.profileUrl).trim() : '';
      var githubLabel = employee.github && employee.github.username ? '@' + String(employee.github.username).replace(/^@+/, '') : '';
      var currentActivity = String(employee.currentActivity || '').trim();
      var workplace = String(employee.workplace || '').trim();
      var dailyStatus = employee.dailyWorkStatus && typeof employee.dailyWorkStatus === 'object' ? employee.dailyWorkStatus : null;
      var todayKey = getLocalDateKey(new Date());
      if (dailyStatus && String(dailyStatus.date || '') !== todayKey) dailyStatus = null;
      var dailyStatusDate = dailyStatus ? String(dailyStatus.date || '') : '';
      var dailyNote = dailyStatus ? String(dailyStatus.note || '').trim() : '';
      var dailySick = !!(dailyStatus && dailyStatus.sick);
      var dailyWorkplace = dailyStatus && dailyStatus.workplace ? String(dailyStatus.workplace).trim() : workplace;
      var activeLabel = activeTasks.length === 1 ? '1 aktiv' : activeTasks.length + ' aktiv';
      var isOnline = isEmployeeDashboardOnline(employee);
      var presenceTimestamp = getEmployeeDashboardPresenceTimestamp(employee);
      var wasOnlineToday = hasEmployeeDashboardPresenceToday(employee, todayKey);

      html += '<article class="team-load-card' + (isOnline ? ' is-online' : '') + '">';
      if (avatarUrl && profileUrl) {
        html += '<a class="team-load-avatar-link" href="' + escapeHtml(profileUrl) + '" target="_blank" rel="noopener noreferrer" aria-label="GitHub Profil von ' + escapeHtml(employee.name || 'Mitarbeiter') + '">';
        html += '<img class="team-load-avatar" src="' + escapeHtml(avatarUrl) + '" alt="' + escapeHtml(employee.name || 'Mitarbeiter') + '">';
        html += '</a>';
      } else if (avatarUrl) {
        html += '<span class="team-load-avatar-link" aria-hidden="true">';
        html += '<img class="team-load-avatar" src="' + escapeHtml(avatarUrl) + '" alt="' + escapeHtml(employee.name || 'Mitarbeiter') + '">';
        html += '</span>';
      } else {
        html += '<span class="team-load-avatar team-load-avatar-fallback" aria-hidden="true">' + escapeHtml(String(employee.name || '?').charAt(0).toUpperCase()) + '</span>';
      }

      html += '<div class="team-load-main">';
      html += '<div class="team-load-header">';
      html += '<div class="team-load-headcopy">';
      var isCurrentUser = !!currentUserId && String(employee.id || '') === currentUserId;
      html += '<div class="team-load-name">';
      if (isCurrentUser) {
        html += '<button type="button" class="team-load-name-button" data-edit-daily-status="true" title="Eigenen Status bearbeiten (Arbeitsort, Krankmeldung, Notiz)" aria-label="Eigenen Tagesstatus bearbeiten">';
        html += escapeHtml(employee.name || 'Mitarbeiter');
        html += '<span class="material-symbols-rounded" aria-hidden="true">edit</span>';
        html += '</button>';
      } else {
        html += escapeHtml(employee.name || 'Mitarbeiter');
      }
      if (isOnline) {
        html += '<span class="team-load-presence" title="Online im Dashboard"><span class="team-load-presence-dot" aria-hidden="true"></span><span>Online</span></span>';
      } else if (wasOnlineToday) {
        var lastOnlineTime = new Date(presenceTimestamp).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
        html += '<span class="team-load-presence is-offline" title="Zuletzt online um ' + escapeHtml(lastOnlineTime) + '"><span class="team-load-presence-dot" aria-hidden="true"></span><span>Zuletzt online ' + escapeHtml(formatDashboardPresenceElapsed(presenceTimestamp)) + '</span></span>';
      }
      html += '</div>';
      html += '<div class="team-load-meta">';
      if (githubLabel) {
        html += '<span>' + escapeHtml(githubLabel) + '</span>';
      }
      if (currentActivity) {
        if (githubLabel) html += '<span>·</span>';
        html += '<span>' + escapeHtml(currentActivity) + '</span>';
      }
      if (!githubLabel && !currentActivity) {
        html += '<span>Keine GitHub-Verknüpfung</span>';
      }
      html += '</div></div>';
      html += '<span class="team-load-count' + (activeTasks.length ? ' is-active' : ' is-idle') + '">' + escapeHtml(activeLabel) + '</span>';
      html += '</div>';

      if (dailyStatusDate || workplace) {
        html += '<div class="team-load-day-status' + (dailySick ? ' is-sick' : '') + '">';
        if (dailySick) {
          html += '<div class="team-load-workplace" title="Heute krankgemeldet">';
          html += '<span class="material-symbols-rounded" aria-hidden="true">medical_services</span><span>Krankgemeldet</span></div>';
        } else if (dailyWorkplace) {
          html += '<div class="team-load-workplace" title="Arbeitsort: ' + escapeHtml(dailyWorkplace) + '">';
          html += '<span class="material-symbols-rounded" aria-hidden="true">location_on</span>';
          html += '<span>' + escapeHtml(dailyWorkplace) + '</span></div>';
        }
        if (dailyNote) {
          html += '<div class="team-load-day-note" title="' + escapeHtml(dailyNote) + '"><span class="material-symbols-rounded" aria-hidden="true">sticky_note_2</span><span>' + escapeHtml(dailyNote) + '</span></div>';
        }
        html += '</div>';
      }

      html += '<section class="team-load-work-section' + (activeTasks.length || knowledgeActivities.length ? ' is-working' : ' is-idle') + '" aria-label="Aktuelle Arbeit">';
      html += '<div class="team-load-section-heading"><span>' + (activeTasks.length || knowledgeActivities.length ? 'Arbeitet gerade' : 'Aktueller Status') + '</span>';
      if (activeTasks.length) html += '<span class="team-load-section-count">' + activeTasks.length + '</span>';
      html += '</div>';
      if (knowledgeActivities.length) {
        html += '<div class="team-load-tasks team-load-knowledge">';
        knowledgeActivities.forEach(function(run) {
          html += buildTeamLoadKnowledgeHtml(run, projectsById);
        });
        html += '</div>';
      }
      if (activeTasks.length) {
        html += '<div class="team-load-tasks">';
        activeTasks.slice(0, 2).forEach(function(task) {
          var progress = getTaskProgressValue(task);
          var accent = getTeamLoadProgressAccent(progress);
          var projectLabel = getTaskProjectLabel(task, projectsById);
          var taskLabel = String(task.title || 'Aufgabe').trim();
          var title = projectLabel ? taskLabel + ' · ' + projectLabel : taskLabel;

          html += '<div class="team-load-task-item" style="--team-progress:' + progress + '%;--team-progress-accent:' + accent + ';">';
          html += '<span class="team-load-task-label" title="' + escapeHtml(title) + '">' + escapeHtml(taskLabel) + '</span>';
          if (projectLabel) html += '<span class="team-load-task-project" title="Projekt: ' + escapeHtml(projectLabel) + '">' + escapeHtml(projectLabel) + '</span>';
          html += '<div class="team-load-task-progress"><span class="team-load-task-track" aria-hidden="true"><span class="team-load-task-fill"></span></span><span class="team-load-task-value">' + progress + '%</span></div>';
          html += buildDashboardSubtasksHtml(task, expandedSubtaskTaskIds);
          html += '</div>';
        });

        if (activeTasks.length > 2) {
          html += '<div class="team-load-more">+' + (activeTasks.length - 2) + ' weitere aktive Aufgaben</div>';
        }

        html += '</div>';
      } else if (!knowledgeActivities.length) {
        html += '<div class="team-load-empty">' + escapeHtml(currentActivity || 'Keine aktive Aufgabe') + '</div>';
      }
      html += '</section>';

      var employeeKey = String(employee.id || employee.name || '');
      var doneGroups = dailyLog.groups;
      var doneProjectGroups = groupTeamLoadDoneGroups(doneGroups, projectsById);
      var summaryParts = [];
      if (dailyLog.counts.tasks) summaryParts.push(dailyLog.counts.tasks + (dailyLog.counts.tasks === 1 ? ' Aufgabe' : ' Aufgaben'));
      if (dailyLog.counts.subtasks) summaryParts.push(dailyLog.counts.subtasks + (dailyLog.counts.subtasks === 1 ? ' Teilaufgabe' : ' Teilaufgaben'));
      if (dailyLog.counts.knowledge) summaryParts.push(dailyLog.counts.knowledge + (dailyLog.counts.knowledge === 1 ? ' Wissensschritt' : ' Wissensschritte'));
      if (dailyLog.counts.commits) summaryParts.push(dailyLog.counts.commits + (dailyLog.counts.commits === 1 ? ' Commit' : ' Commits'));

      html += '<section class="team-load-done-section" aria-label="Heute erledigte Aufgaben und Entwicklungsschritte">';
      html += '<div class="team-load-section-heading"><span>Heute erledigt</span><span class="team-load-section-count' + (doneGroups.length ? ' is-done' : '') + '">' + doneGroups.length + '</span></div>';
      if (doneGroups.length) {
        html += '<div class="team-load-done-summary">' + escapeHtml(summaryParts.join(' · ')) + '</div>';
        html += '<ul class="team-load-done-list">';
        doneProjectGroups.slice(0, 3).forEach(function(projectGroup) {
          html += buildTeamLoadDoneProjectHtml(projectGroup, employeeKey, expandedDoneKeys, labelsById);
        });
        html += '</ul>';
        if (doneProjectGroups.length > 3) {
          var moreKey = 'groups:' + employeeKey;
          html += '<details class="team-load-done-more" data-expand-key="' + escapeHtml(moreKey) + '"' + (expandedDoneKeys[moreKey] ? ' open' : '') + '>';
          html += '<summary>+' + (doneProjectGroups.length - 3) + ' weitere Projekte anzeigen</summary><ul class="team-load-done-list">';
          doneProjectGroups.slice(3).forEach(function(projectGroup) {
            html += buildTeamLoadDoneProjectHtml(projectGroup, employeeKey, expandedDoneKeys, labelsById);
          });
          html += '</ul></details>';
        }
      } else {
        html += '<div class="team-load-empty">Noch keine Aufgabe erledigt</div>';
      }
      html += '</section>';

      html += '</div></article>';
    });

    if (!employeeRows.some(function(row) { return row.activeTasks.length > 0 || row.knowledgeActivities.length > 0; })) {
      html += '<p class="team-load-empty team-load-empty-global">Aktuell arbeitet niemand an einer Aufgabe.</p>';
    }

    html += '</div>';
    setHtmlIfChanged(container, html);
  }

  // --- escapeHtml helper ---
  function escapeHtml(str) {
    if (!str) return '';
    var div = document.createElement('div');
    div.appendChild(document.createTextNode(String(str)));
    return div.innerHTML;
  }

  // --- Termineinladungen (RSVP) ---
  var INVITE_RSVP = {
    accepted: { label: 'Zugesagt', icon: 'check_circle' },
    tentative: { label: 'Vielleicht', icon: 'help' },
    declined: { label: 'Abgesagt', icon: 'cancel' },
    pending: { label: 'Ausstehend', icon: 'schedule' }
  };
  var INVITE_TYPE_COLORS = {
    meeting: 'var(--accent-blue)', videoconference: 'var(--accent-blue)', deadline: 'var(--accent-red)', release: 'var(--accent-green)',
    holiday: 'var(--accent-purple)', task: 'var(--accent-yellow)', training: 'var(--accent-cyan, #22b8cf)'
  };

  var INVITE_TYPE_ICONS = {
    meeting: 'groups', videoconference: 'videocam', deadline: 'flag', release: 'rocket_launch',
    holiday: 'beach_access', task: 'task_alt', training: 'school'
  };

  function getInviteParticipantRows(evt) {
    var dataLayer = window.DataLayer || null;
    var employees = dataLayer && typeof dataLayer.getEmployees === 'function' ? dataLayer.getEmployees() || [] : [];
    var employeeById = {};
    employees.forEach(function(employee) {
      if (employee && employee.id) employeeById[String(employee.id)] = employee;
    });
    var responses = evt.responses && typeof evt.responses === 'object' ? evt.responses : {};
    return getEventParticipants(evt).map(function(id) {
      var employee = employeeById[id];
      var response = responses[id];
      var status = response && INVITE_RSVP[response.status] ? response.status : 'pending';
      var meta = INVITE_RSVP[status];
      var name = employee ? String(employee.name || employee.title || id) : id;
      return '<li class="calendar-invite-participant-row">' +
        '<span class="calendar-participant-name">' + escapeHtml(name) + '</span>' +
        '<span class="calendar-rsvp-badge calendar-rsvp-badge-' + status + '">' +
        '<span class="material-symbols-rounded" aria-hidden="true">' + meta.icon + '</span>' + escapeHtml(meta.label) +
        '</span></li>';
    }).join('');
  }

  function buildInviteRow(evt, status) {
    var color = INVITE_TYPE_COLORS[evt.type] || 'var(--text-muted)';
    var typeLabel = getEventTypeLabel(evt.type);
    var typeIcon = INVITE_TYPE_ICONS[evt.type] || 'event';
    var dateKey = String(evt.date || evt.startDate || '');
    var when = formatDate(dateKey + 'T12:00:00') + (evt.startTime ? ', ' + evt.startTime + ' Uhr' : '');
    var html = '<div class="calendar-invite-row" style="--invite-color:' + color + '">' +
      '<button type="button" class="calendar-invite-info" data-invite-open="' + escapeHtml(evt.id) + '" aria-label="Termin öffnen: ' + escapeHtml(evt.title || 'Termin') + '">' +
      '<span class="calendar-invite-type"><span class="material-symbols-rounded" aria-hidden="true">' + typeIcon + '</span>' + escapeHtml(typeLabel) + '</span>' +
      '<strong>' + escapeHtml(evt.title || 'Termin') + '</strong>' +
      '<span class="calendar-invite-date">' + escapeHtml(when + (evt.location ? ' · ' + evt.location : '')) + '</span></button>' +
      '<ul class="calendar-invite-participant-list" aria-label="Teilnehmer">' + getInviteParticipantRows(evt) + '</ul>' +
      '<div class="calendar-invite-actions">';
    [['accepted', 'Zusagen'], ['tentative', 'Vielleicht'], ['declined', 'Absagen']].forEach(function(pair) {
      html += '<button type="button" class="calendar-rsvp-btn calendar-rsvp-' + pair[0] + (status === pair[0] ? ' selected' : '') +
        '" data-invite-respond="' + pair[0] + '" data-invite-id="' + escapeHtml(evt.id) + '" title="' + pair[1] + '">' +
        '<span class="material-symbols-rounded" aria-hidden="true">' + INVITE_RSVP[pair[0]].icon + '</span><span>' + pair[1] + '</span></button>';
    });
    return html + '</div></div>';
  }

  function applyDashboardInviteUrgency(host, events) {
    if (window.CalendarModule && typeof window.CalendarModule.applyInviteUrgency === 'function') {
      window.CalendarModule.applyInviteUrgency(host, events);
    } else if (host) {
      host.classList.toggle('has-pending', !!(events && events.length));
    }
  }

  function renderDashboardInvites() {
    var host = document.getElementById('dashboard-invites');
    if (!host) return;
    var auth = getAuthManager();
    var user = auth && typeof auth.getCurrentUser === 'function' ? auth.getCurrentUser() : null;
    var events = window.DataLayer && window.DataLayer.getCalendarEvents ? (window.DataLayer.getCalendarEvents() || []) : [];
    var todayKey = getLocalDateKey(new Date());
    var pending = [];
    if (user) {
      events.forEach(function(evt) {
        if (!evt || evt.type === 'sick' || evt.type === 'home-office' || (evt.type === 'holiday' && evt.employeeStatus === true)) return;
        var endKey = String(evt.endDate || evt.date || evt.startDate || '');
        if (!endKey || endKey < todayKey) return;
        if (getEventParticipants(evt).indexOf(String(user.id)) === -1) return;
        var entry = evt.responses && evt.responses[String(user.id)];
        var status = entry && INVITE_RSVP[entry.status] ? entry.status : 'pending';
        if (status === 'pending') pending.push({ evt: evt, status: status });
      });
    }
    var byDate = function(a, b) {
      var x = String(a.evt.date || a.evt.startDate || '') + String(a.evt.startTime || '');
      var y = String(b.evt.date || b.evt.startDate || '') + String(b.evt.startTime || '');
      return x.localeCompare(y);
    };
    pending.sort(byDate);
    if (!pending.length) {
      setHtmlIfChanged(host, '');
      host.classList.add('hidden');
      applyDashboardInviteUrgency(host, []);
      return;
    }
    host.classList.remove('hidden');
    applyDashboardInviteUrgency(host, pending.map(function(item) { return item.evt; }));
    var html = '';
    if (pending.length) {
      html += '<div class="calendar-invites-heading"><span class="material-symbols-rounded" aria-hidden="true">mark_email_unread</span>' +
        '<strong>Offene Termineinladungen</strong><span class="calendar-invites-count">' + pending.length + '</span></div>' +
        '<div class="calendar-invites-list">' +
        pending.slice(0, 5).map(function(item) { return buildInviteRow(item.evt, item.status); }).join('') +
        (pending.length > 5 ? '<div class="calendar-invites-more">+' + (pending.length - 5) + ' weitere Einladung(en) im Kalender</div>' : '') +
        '</div>';
    }
    setHtmlIfChanged(host, html);
  }

  function handleInviteClick(event) {
    var respondBtn = event.target.closest('[data-invite-respond]');
    if (respondBtn) {
      if (window.CalendarModule && window.CalendarModule.respond) {
        window.CalendarModule.respond(respondBtn.getAttribute('data-invite-id'), respondBtn.getAttribute('data-invite-respond'));
      }
      renderDashboardInvites();
      return;
    }
    var openBtn = event.target.closest('[data-invite-open]');
    if (openBtn && window.CalendarModule && window.CalendarModule.openDetails) {
      window.CalendarModule.openDetails(openBtn.getAttribute('data-invite-open'));
    }
  }

  // --- Main Render Function ---
  function renderDashboard(context) {
    var dashboardPage = document.getElementById('dashboard');
    if (dashboardPage && dashboardPage.classList.contains('active') && canViewDashboardKnowledge()) {
      if (Date.now() - knowledgeRunsCheckedAt >= 5000) refreshDashboardKnowledgeRuns();
      if (Date.now() - knowledgeChangesCheckedAt >= 60000 || knowledgeChangesDate !== getProjectProgressDateKey(new Date())) refreshDashboardKnowledgeChanges();
    }
    var eventEntity = context && context.entity ? String(context.entity) : '';
    var skipTeamChatRender = isTeamChatInteractionActive() && eventEntity && eventEntity !== 'teamChatMessages';
    var uiState = captureDashboardUiState();
    try {
      renderDashboardBlockers();
      renderDepartmentNotices();
      renderDashboardInvites();
      renderStatsCards();
      renderProjectProgress();
      renderDashboardProjectOverview();
      if (!skipTeamChatRender) renderTaskDistribution();
      renderTeamLoad();
    } catch(e) { console.error('[Dashboard] Error:', e); }
    restoreDashboardUiState(uiState);
  }

  var dashboardRenderQueued = false;
  var pendingDashboardRenderContext = null;
  function scheduleDashboardRender(context) {
    if (context && typeof context === 'object') {
      pendingDashboardRenderContext = {
        action: String(context.action || ''),
        entity: String(context.entity || '')
      };
    }
    if (dashboardRenderQueued) return;
    dashboardRenderQueued = true;
    var runner = (typeof window.requestAnimationFrame === 'function')
      ? window.requestAnimationFrame
      : function(cb) { return window.setTimeout(cb, 16); };
    runner(function() {
      dashboardRenderQueued = false;
      var renderContext = pendingDashboardRenderContext;
      pendingDashboardRenderContext = null;
      renderDashboard(renderContext);
    });
  }

  // --- Init ---
  document.addEventListener('DOMContentLoaded', function() {
    restoreBlockerFilterState();
    var invitesHost = document.getElementById('dashboard-invites');
    if (invitesHost) invitesHost.addEventListener('click', handleInviteClick);

    var dashboardPage = document.getElementById('dashboard');
    var teamChatContainer = document.getElementById('chart-task-distribution');
    scheduleTeamChatDayRefresh();
    if (teamChatContainer) {
      if (typeof window.IntersectionObserver === 'function') {
        teamChatReadObserver = new window.IntersectionObserver(function(entries) {
          if (entries.some(function(entry) { return entry.isIntersecting; })) markVisibleTeamChatMessagesRead();
        }, { threshold: 0.25 });
      }
      teamChatContainer.addEventListener('click', function(event) {
        event.stopPropagation();
        handleTeamChatClick(event);
      });
      teamChatContainer.addEventListener('change', handleTeamChatChange);
      teamChatContainer.addEventListener('submit', function(event) {
        var form = event.target && event.target.closest ? event.target.closest('[data-team-chat-form]') : null;
        if (!form) return;
        event.preventDefault();
        event.stopPropagation();
        submitTeamChatMessage(form);
      });
    }
    if (dashboardPage) {
      dashboardPage.addEventListener('click', function(event) {
        var doneTaskBtn = event.target && event.target.closest ? event.target.closest('[data-open-done-task]') : null;
        if (doneTaskBtn) {
          event.preventDefault();
          openDoneTaskDetail(doneTaskBtn.getAttribute('data-open-done-task') || '', {
            subtaskId: doneTaskBtn.getAttribute('data-focus-subtask') || '',
            sha: doneTaskBtn.getAttribute('data-focus-sha') || ''
          });
          return;
        }
        var doneCommitBtn = event.target && event.target.closest ? event.target.closest('[data-open-done-commit]') : null;
        if (doneCommitBtn) {
          event.preventDefault();
          openDoneCommitDetail(doneCommitBtn.getAttribute('data-open-done-commit') || '', doneCommitBtn.getAttribute('data-project-id') || '');
          return;
        }

        var statusBtn = event.target && event.target.closest ? event.target.closest('[data-edit-daily-status]') : null;
        if (statusBtn) {
          event.preventDefault();
          if (window.AuthManager && typeof window.AuthManager.openDailyStatusEditor === 'function') {
            window.AuthManager.openDailyStatusEditor();
          }
          return;
        }

        var btn = event.target && event.target.closest ? event.target.closest('[data-dismiss-notice]') : null;
        if (btn) {
          event.preventDefault();
          dismissDepartmentNotice(btn.getAttribute('data-dismiss-notice') || '');
          return;
        }

        var answerBtn = event.target && event.target.closest ? event.target.closest('[data-answer-blocker]') : null;
        if (answerBtn) {
          event.preventDefault();
          openBlockerAnswerModal(answerBtn.getAttribute('data-answer-blocker') || '');
          return;
        }

        var blockerBtn = event.target && event.target.closest ? event.target.closest('[data-resolve-blocker]') : null;
        if (!blockerBtn) return;
        event.preventDefault();
        resolveBlockerToken(blockerBtn.getAttribute('data-resolve-blocker') || '');
      });

      dashboardPage.addEventListener('change', function(event) {
        var select = event.target && event.target.closest ? event.target.closest('[data-blocker-filter]') : null;
        if (!select) return;
        updateBlockerFilter(select.getAttribute('data-blocker-filter') || '', select.value || '');
      });

    }

    renderDashboard();
    if (dashboardPage && dashboardPage.classList.contains('active')) {
      refreshDashboardKnowledgeRuns();
      refreshDashboardKnowledgeChanges();
    }
    // Aktionen im gespiegelten Projektwissen (z. B. Secret anzeigen, Reiter, KI-Status) sofort uebernehmen.
    window.addEventListener('projects:rendered', function() {
      if (dashboardPage && dashboardPage.classList.contains('active')) scheduleDashboardRender({ entity: 'projects' });
    });
    window.setInterval(function() {
      if (dashboardPage && dashboardPage.classList.contains('active')) {
        updateBlockerTimers(document.getElementById('dashboard-blocker-zone'));
      }
    }, 1000);
    window.setInterval(function() {
      if (dashboardPage && dashboardPage.classList.contains('active')) renderTeamLoad();
    }, 60000);
    window.setInterval(function() {
      if (dashboardPage && dashboardPage.classList.contains('active')) refreshDashboardKnowledgeRuns();
    }, 5000);
    window.setInterval(function() {
      if (dashboardPage && dashboardPage.classList.contains('active')) refreshDashboardKnowledgeChanges();
    }, 60000);
  });

  // --- Public API ---
  window.DashboardManager = {
    refresh: scheduleDashboardRender,
    dismissDepartmentNotice: dismissDepartmentNotice,
    renderStatsCards: renderStatsCards,
    renderProjectProgress: renderProjectProgress,
    renderDashboardProjectOverview: renderDashboardProjectOverview,
    renderTaskDistribution: renderTaskDistribution,
    renderTeamLoad: renderTeamLoad
  };
})();
