(function () {
  'use strict';

  var sessions = [];
  var sessionsLoaded = false;
  var error = '';
  var controller = null;
  var generation = 0;
  var syncStatus = {};
  var clientId = 'tab-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  var sequence = 0;
  var aiActive = false;
  var refreshQueued = false;
  var syncRequestQueued = false;
  var syncRequestPending = false;
  var syncRunning = false;
  var syncAgain = false;
  var seenSyncRequests = [];
  var syncResult = '';

  function browserLabel(ua) {
    var browser = /Edg(?:e|A|iOS)?\//.test(ua) ? 'Edge'
      : /OPR\/|Opera\//.test(ua) ? 'Opera'
      : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox'
      : /Chrome\/|CriOS\//.test(ua) ? 'Chrome'
      : /Safari\//.test(ua) ? 'Safari' : 'Browser unbekannt';
    var system = /iPhone|iPad/.test(ua) ? 'iOS'
      : /Android/.test(ua) ? 'Android'
      : /Windows/.test(ua) ? 'Windows'
      : /Macintosh|Mac OS X/.test(ua) ? 'macOS'
      : /Linux/.test(ua) ? 'Linux' : '';
    return browser === 'Browser unbekannt' ? '' : browser + (system ? ' / ' + system : '');
  }

  function node(tag, className, text) {
    var element = document.createElement(tag);
    element.className = className;
    if (text) element.textContent = text;
    return element;
  }

  function render() {
    var root = document.getElementById('sidebar-sessions');
    if (!root) return;
    var summary = root.querySelector('summary');
    var list = root.querySelector('.session-list');
    var online = sessions.filter(function (session) { return session.online; });
    var ai = online.filter(function (session) { return session.aiActive; }).length;
    summary.textContent = 'Sitzungen (' + online.length + ' online)';
    if (ai) summary.textContent += ' \u00b7 ' + ai + ' KI aktiv';
    list.replaceChildren();
    if (sessionsLoaded && !online.length) {
      list.appendChild(node('li', 'session-empty', 'Keine Online-Sitzungen'));
    }
    online.filter(function (session) { return session.current; })
      .concat(online.filter(function (session) { return !session.current; }))
      .forEach(function (session) {
      var item = node('li', session.current ? 'session-item is-current' : 'session-item');
      var browser = browserLabel(session.userAgent || '');
      if (browser) item.appendChild(node('strong', '', browser));
      if (session.current) item.appendChild(node('span', 'session-current', 'Aktuelle Sitzung'));
      if (session.ip) item.appendChild(node('span', 'session-ip', session.ip));
      var state = node('span', 'session-state');
      state.appendChild(node('span', 'session-online', 'Online'));
      if (session.aiActive) state.appendChild(node('span', 'session-ai', 'KI aktiv'));
      item.appendChild(state);
      var date = new Date(session.lastSeenAt || NaN);
      if (!isNaN(date.getTime())) {
        var seen = date.toLocaleString('de-DE');
        item.title = 'Zuletzt gesehen: ' + seen;
      }
      list.appendChild(item);
    });
    var message = root.querySelector('.session-error');
    message.textContent = error;
    message.hidden = !error;
    var sync = root.querySelector('.session-sync');
    var conflicts = (syncStatus.conflicts || []).length;
    var pending = (syncStatus.unsavedKeys || []).length;
    sync.textContent = conflicts ? 'Speicherkonflikt \u2013 lokale \u00c4nderungen sichern!'
      : pending ? '\u00c4nderungen noch nicht gespeichert (' + pending + ')'
      : syncStatus.remoteReachable ? 'Daten synchronisiert' : 'Synchronisation nicht erreichbar';
    sync.classList.toggle('is-warning', !!conflicts || !!pending || !syncStatus.remoteReachable);
    var button = root.querySelector('.session-sync-button');
    button.disabled = syncRequestPending || syncRunning || !window.AuthManager || !window.AuthManager.getCurrentUser();
    var result = root.querySelector('.session-sync-result');
    result.textContent = syncResult;
    result.hidden = !syncResult;
  }

  function runSync(requestId) {
    if (!requestId || seenSyncRequests.indexOf(requestId) !== -1) return;
    seenSyncRequests.push(requestId);
    if (seenSyncRequests.length > 32) seenSyncRequests.shift();
    if (syncRunning) { syncAgain = true; return; }
    var requestGeneration = generation;
    syncRunning = true;
    syncResult = 'Diese Sitzung wird synchronisiert …';
    render();
    Promise.resolve().then(function () {
      if (!window.DataLayer || typeof window.DataLayer.synchronizeStorage !== 'function') {
        throw new Error('Synchronisierung nicht verfügbar');
      }
      return window.DataLayer.synchronizeStorage();
    }).then(function (result) {
      if (requestGeneration !== generation) return;
      syncResult = result.ok
        ? 'Diese Sitzung ist synchronisiert. Andere Sitzungen melden ihr Ergebnis vor Ort.'
        : 'Diese Sitzung: ' + (result.error || 'Synchronisierung fehlgeschlagen.');
    }).catch(function (err) {
      if (requestGeneration !== generation) return;
      console.warn('[Sessions] Synchronisierung fehlgeschlagen:', err);
      syncResult = 'Diese Sitzung: Synchronisierung fehlgeschlagen.';
    }).finally(function () {
      if (requestGeneration !== generation) return;
      syncRunning = false;
      if (syncAgain) {
        syncAgain = false;
        runSync(seenSyncRequests.pop());
      } else {
        render();
      }
    });
  }

  function refresh(requestSync) {
    if (!window.AuthManager || !window.AuthManager.getCurrentUser()) return;
    if (controller) {
      refreshQueued = true;
      syncRequestQueued = syncRequestQueued || !!requestSync;
      return;
    }
    var requestGeneration = generation;
    var request = new AbortController();
    controller = request;
    var timeout = setTimeout(function () { request.abort(); }, 10000);
    return fetch('/api/auth/presence', {
      method: 'POST', cache: 'no-store', credentials: 'same-origin', signal: request.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: clientId, sequence: ++sequence, aiActive: aiActive, requestSync: !!requestSync })
    })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.json();
      }).then(function (payload) {
        if (!Array.isArray(payload.sessions)) throw new Error('Ung\u00fcltige Sitzungsdaten');
        if (requestGeneration !== generation) return;
        sessions = payload.sessions;
        sessionsLoaded = true;
        error = '';
        if (requestSync && !payload.syncRequestId) {
          throw new Error('Synchronisierungsauftrag nicht bestätigt');
        }
        if (requestSync) syncRequestPending = false;
        runSync(payload.syncRequestId);
        render();
      }).catch(function (err) {
        if (requestGeneration !== generation) return;
        error = 'Sitzungsstatus nicht erreichbar. Anzeige eventuell veraltet.';
        if (requestSync) {
          syncRequestPending = false;
          syncResult = 'Synchronisierungsauftrag konnte nicht gesendet werden.';
        }
        console.warn('[Sessions]', err);
        render();
      }).finally(function () {
        clearTimeout(timeout);
        if (controller === request) {
          controller = null;
          if (refreshQueued) {
            var queuedSync = syncRequestQueued;
            refreshQueued = false;
            syncRequestQueued = false;
            refresh(queuedSync);
          }
        }
      });
  }

  function init() {
    var root = document.getElementById('sidebar-sessions');
    if (root) root.querySelector('.session-sync-button').addEventListener('click', function () {
      syncRequestPending = true;
      syncResult = 'Synchronisierungsauftrag wird gesendet …';
      render();
      refresh(true);
    });
    if (window.DataLayer) {
      syncStatus = window.DataLayer.getStorageStatus();
      window.DataLayer.on('storageStatusChanged', function (status) { syncStatus = status; render(); });
    }
    if (window.LocalOllama) aiActive = window.LocalOllama.getStatus().activeCount > 0;
    window.addEventListener('localOllamaStatusChanged', function (event) {
      var active = !!(event.detail && event.detail.activeCount > 0);
      if (active !== aiActive) { aiActive = active; refresh(); }
    });
    window.addEventListener('authChanged', function () {
      generation += 1;
      if (controller) controller.abort();
      controller = null;
      refreshQueued = false;
      syncRequestQueued = false;
      syncRequestPending = false;
      syncRunning = false;
      syncAgain = false;
      seenSyncRequests = [];
      syncResult = '';
      sessions = [];
      sessionsLoaded = false;
      error = '';
      render();
      refresh();
    });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
    window.setInterval(refresh, 15000);
    render();
    refresh();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
