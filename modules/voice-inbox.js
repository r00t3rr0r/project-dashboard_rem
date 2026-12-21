(function () {
  'use strict';

  var recorder = null;
  var stream = null;
  var chunks = [];
  var recording = null;
  var previewUrl = '';
  var timer = null;
  var currentMode = '';
  var currentUserId = '';
  var ownTimer = null;
  var ownPending = false;
  var ownSequence = 0;
  var ownRefreshRequested = false;

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
    });
  }

  function message(text, isError) {
    var status = document.getElementById('voice-message');
    if (!status) return;
    status.textContent = text;
    status.classList.toggle('voice-error', !!isError);
  }

  function request(url, options) {
    return fetch(url, options).then(function (response) {
      return response.json().then(function (result) {
        if (!response.ok) throw new Error(result.error || 'HTTP ' + response.status);
        return result;
      });
    });
  }

  function stopTracks() {
    if (stream) stream.getTracks().forEach(function (track) { track.stop(); });
    stream = null;
    clearTimeout(timer);
  }

  function start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      message('Mikrofonaufnahme ist nicht verfügbar. Bitte HTTPS und einen unterstützten Browser verwenden.', true);
      return;
    }
    var startedBy = currentUserId;
    document.getElementById('voice-start').disabled = true;
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (mediaStream) {
      if (startedBy !== currentUserId) {
        mediaStream.getTracks().forEach(function (track) { track.stop(); });
        return;
      }
      stream = mediaStream;
      chunks = [];
      recording = null;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = '';
      var preview = document.getElementById('voice-preview');
      preview.removeAttribute('src');
      preview.hidden = true;
      document.getElementById('voice-send').disabled = true;
      recorder = new MediaRecorder(stream);
      recorder.ondataavailable = function (event) { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = function () {
        recorder.onstop = null;
        stopTracks();
        var startButton = document.getElementById('voice-start');
        var stopButton = document.getElementById('voice-stop');
        if (startButton) startButton.disabled = false;
        if (stopButton) stopButton.disabled = true;
        message('Aufnahme fehlgeschlagen. Bitte erneut versuchen.', true);
      };
      recorder.onstop = function () {
        recording = new Blob(chunks, { type: recorder.mimeType });
        stopTracks();
        document.getElementById('voice-start').disabled = false;
        document.getElementById('voice-stop').disabled = true;
        if (!recording.size || recording.size > 12 * 1024 * 1024) {
          message('Die Aufnahme ist leer oder größer als 12 MB. Bitte erneut aufnehmen.', true);
          recording = null;
          return;
        }
        previewUrl = URL.createObjectURL(recording);
        preview.src = previewUrl;
        preview.hidden = false;
        document.getElementById('voice-send').disabled = false;
        message('Aufnahme bereit. Bitte vor dem Senden prüfen.');
      };
      recorder.start();
      document.getElementById('voice-stop').disabled = false;
      message('Aufnahme läuft. Sie wird nach fünf Minuten automatisch beendet.');
      timer = setTimeout(function () { if (recorder && recorder.state === 'recording') recorder.stop(); }, 300000);
    }).catch(function (error) {
      if (startedBy !== currentUserId) return;
      stopTracks();
      var button = document.getElementById('voice-start');
      if (button) button.disabled = false;
      message('Mikrofon konnte nicht gestartet werden: ' + error.message, true);
    });
  }

  function send() {
    if (!recording) return;
    var sentBy = currentUserId;
    var button = document.getElementById('voice-send');
    button.disabled = true;
    message('Aufnahme wird übertragen …');
    request('/api/voice', { method: 'POST', headers: { 'Content-Type': recording.type },
      body: recording }).then(function () {
      if (sentBy !== currentUserId) return;
      recording = null;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = '';
      var preview = document.getElementById('voice-preview');
      preview.removeAttribute('src');
      preview.hidden = true;
      message('Gesendet. Die Aufnahme wird verarbeitet und dem Management zur Prüfung bereitgestellt.');
      loadOwn(true);
      if (currentMode === 'admin' || currentMode === 'management') loadEntries();
    }).catch(function (error) {
      if (sentBy !== currentUserId) return;
      button.disabled = false;
      message('Senden fehlgeschlagen: ' + error.message, true);
    });
  }

  function options(items, selected, emptyLabel) {
    return '<option value="">' + escapeHtml(emptyLabel) + '</option>' + items.map(function (item) {
      return '<option value="' + escapeHtml(item.id) + '"' + (String(item.id) === String(selected || '') ? ' selected' : '')
        + '>' + escapeHtml(item.name || item.title || item.id) + '</option>';
    }).join('');
  }

  function renderEntry(entry) {
    var projects = window.DataLayer.getProjects() || [];
    var employees = window.DataLayer.getEmployees() || [];
    var labels = { pending: 'Wartet', processing: 'Wird verarbeitet', ready: 'Zur Prüfung', error: 'Fehler', adopted: 'Übernommen' };
    var html = '<article class="voice-entry" data-id="' + escapeHtml(entry.id) + '"><h3>'
      + escapeHtml(entry.ownerName || 'Mitarbeiter') + ' · ' + escapeHtml(new Date(entry.created * 1000).toLocaleString('de-DE'))
      + '</h3><p>Status: ' + escapeHtml(labels[entry.status] || entry.status) + '</p>'
      + '<audio controls preload="none" src="/api/voice/audio/' + encodeURIComponent(entry.id) + '"></audio>';
    if (entry.error) html += '<p class="voice-error">' + escapeHtml(entry.error) + '</p>';
    if (entry.transcript) html += '<details><summary>Transkript anzeigen</summary><p class="voice-transcript">' + escapeHtml(entry.transcript) + '</p></details>';
    if (entry.status === 'error') html += '<button type="button" class="btn btn-secondary" data-retry>Erneut verarbeiten</button>';
    if (entry.status === 'ready') {
      html += '<form data-approve><div class="voice-tasks">' + entry.tasks.map(function (task) {
        return '<fieldset class="voice-task"><legend>Aufgabe</legend>'
          + '<label>Titel<input name="title" required maxlength="500" value="' + escapeHtml(task.title) + '"></label>'
          + '<label>Beschreibung<textarea name="description" rows="3" maxlength="10000">' + escapeHtml(task.description) + '</textarea></label>'
          + '<label>Projekt<select name="projectId" required>' + options(projects, task.projectId, 'Projekt auswählen') + '</select></label>'
          + '<label>Zuständig<select name="assigneeId">' + options(employees, '', 'Noch nicht zugewiesen') + '</select></label>'
          + '<label>Teilaufgaben (eine pro Zeile)<textarea name="subtasks" rows="3">' + escapeHtml((task.subtasks || []).join('\n')) + '</textarea></label>'
          + '<button type="button" class="btn btn-secondary" data-remove>Aufgabe entfernen</button></fieldset>';
      }).join('') + '</div><button type="submit" class="btn btn-primary">Geprüfte Aufgaben übernehmen</button></form>';
    }
    return html + '</article>';
  }

  function loadEntries() {
    var container = document.getElementById('voice-entries');
    if (!container) return;
    var requestedBy = currentUserId;
    request('/api/voice', { cache: 'no-store' }).then(function (body) {
      if (requestedBy !== currentUserId || document.getElementById('voice-entries') !== container) return;
      container.innerHTML = body.entries.length ? body.entries.map(renderEntry).join('') : '<p>Keine Sprachaufnahmen vorhanden.</p>';
    }).catch(function (error) {
      if (requestedBy === currentUserId) message('Prüfeingang konnte nicht geladen werden: ' + error.message, true);
    });
  }

  function loadOwn(force) {
    var container = document.getElementById('voice-own');
    if (!container) return;
    if (ownPending) {
      if (force) ownRefreshRequested = true;
      return;
    }
    if (ownTimer && !force) return;
    clearTimeout(ownTimer);
    ownTimer = null;
    ownPending = true;
    var sequence = ++ownSequence;
    var requestedBy = currentUserId;
    request('/api/voice/mine', { cache: 'no-store' }).then(function (body) {
      if (requestedBy !== currentUserId || document.getElementById('voice-own') !== container) return;
      var labels = { pending: 'Wartet', processing: 'Wird verarbeitet', ready: 'Zur Prüfung bereit',
        error: 'Verarbeitung fehlgeschlagen', adopted: 'Übernommen' };
      container.innerHTML = body.entries.length ? '<h2>Meine Aufnahmen</h2><ul>' + body.entries.map(function (entry) {
        return '<li>' + escapeHtml(new Date(entry.created * 1000).toLocaleString('de-DE')) + ' – '
          + escapeHtml(labels[entry.status] || entry.status)
          + (entry.error ? ': ' + escapeHtml(entry.error) + ' Bitte Management informieren.' : '') + '</li>';
      }).join('') + '</ul>' : '';
      if (body.entries.some(function (entry) { return entry.status === 'pending' || entry.status === 'processing'; })) {
        ownTimer = setTimeout(function () {
          ownTimer = null;
          var page = document.getElementById('voice');
          if (page && page.classList.contains('active')) loadOwn();
        }, 10000);
      }
    }).catch(function (error) {
      if (requestedBy === currentUserId) message('Aufnahmestatus konnte nicht geladen werden: ' + error.message, true);
    }).finally(function () {
      if (sequence !== ownSequence) return;
      ownPending = false;
      if (ownRefreshRequested) {
        ownRefreshRequested = false;
        loadOwn(true);
      }
    });
  }

  function submitTasks(form) {
    var entry = form.closest('.voice-entry');
    var submittedBy = currentUserId;
    var tasks = Array.prototype.map.call(form.querySelectorAll('.voice-task'), function (row) {
      return { title: row.querySelector('[name=title]').value, description: row.querySelector('[name=description]').value,
        projectId: row.querySelector('[name=projectId]').value, assigneeId: row.querySelector('[name=assigneeId]').value,
        subtasks: row.querySelector('[name=subtasks]').value.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean) };
    });
    if (!tasks.length) { message('Bitte mindestens eine Aufgabe übernehmen.', true); return; }
    var button = form.querySelector('[type=submit]');
    button.disabled = true;
    request('/api/voice/approve', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: entry.dataset.id, tasks: tasks }) }).then(function () {
      if (submittedBy !== currentUserId) return;
      message('Aufgaben wurden übernommen.');
      loadEntries();
    }).catch(function (error) {
      if (submittedBy !== currentUserId) return;
      button.disabled = false;
      message('Übernahme fehlgeschlagen: ' + error.message, true);
    });
  }

  function refresh() {
    var root = document.getElementById('voice-inbox');
    if (!root || !window.AuthManager) return;
    var mode = window.AuthManager.getMode();
    var user = window.AuthManager.getCurrentUser();
    var userId = String(user && user.id || '');
    if (currentMode === mode && currentUserId === userId && root.firstChild) {
      loadOwn();
      return;
    }
    if (recorder && recorder.state === 'recording') {
      recorder.onstop = null;
      recorder.onerror = null;
      recorder.stop();
    }
    stopTracks();
    recording = null;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = '';
    currentMode = mode;
    currentUserId = userId;
    clearTimeout(ownTimer);
    ownTimer = null;
    ownPending = false;
    ownRefreshRequested = false;
    ownSequence++;
    root.innerHTML = '<div class="voice-recorder"><h2>Sprachnachricht aufnehmen</h2>'
      + '<p>Die Aufnahme bleibt auf dem Server. Das Transkript und Projektnamen werden zur Einordnung an Claude übertragen. '
      + 'Management und Admins können Aufnahme und Vorschläge prüfen. Löschung nach 30 Tagen.</p>'
      + '<div class="voice-actions"><button type="button" class="btn btn-primary" id="voice-start">Aufnahme starten</button>'
      + '<button type="button" class="btn btn-secondary" id="voice-stop" disabled>Aufnahme stoppen</button>'
      + '<button type="button" class="btn btn-primary" id="voice-send" disabled>Zur Prüfung senden</button></div>'
      + '<audio id="voice-preview" controls hidden></audio><p id="voice-message" role="status" aria-live="polite"></p></div>'
      + '<section id="voice-own" aria-live="polite"></section>'
      + ((mode === 'admin' || mode === 'management') ? '<section class="voice-review"><h2>Prüfeingang</h2>'
        + '<button type="button" class="btn btn-secondary" id="voice-refresh">Aktualisieren</button><div id="voice-entries"></div></section>' : '');
    document.getElementById('voice-start').addEventListener('click', start);
    document.getElementById('voice-stop').addEventListener('click', function () { if (recorder && recorder.state === 'recording') recorder.stop(); });
    document.getElementById('voice-send').addEventListener('click', send);
    loadOwn();
    if (mode === 'admin' || mode === 'management') {
      document.getElementById('voice-refresh').addEventListener('click', loadEntries);
      document.getElementById('voice-entries').addEventListener('click', function (event) {
        var target = event.target;
        if (target.hasAttribute('data-remove')) target.closest('.voice-task').remove();
        if (target.hasAttribute('data-retry')) {
          target.disabled = true;
          request('/api/voice/retry', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: target.closest('.voice-entry').dataset.id }) }).then(loadEntries).catch(function (error) {
            target.disabled = false; message('Erneute Verarbeitung fehlgeschlagen: ' + error.message, true);
          });
        }
      });
      document.getElementById('voice-entries').addEventListener('submit', function (event) {
        if (event.target.hasAttribute('data-approve')) { event.preventDefault(); submitTasks(event.target); }
      });
      loadEntries();
    }
  }

  window.addEventListener('authChanged', function () {
    var user = window.AuthManager && window.AuthManager.getCurrentUser();
    if (currentUserId && String(user && user.id || '') !== currentUserId) {
      if (recorder && recorder.state === 'recording') {
        recorder.onstop = null;
        recorder.onerror = null;
        recorder.stop();
      }
      stopTracks();
      recording = null;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = '';
      currentUserId = '';
      currentMode = '';
      clearTimeout(ownTimer);
      ownTimer = null;
      ownPending = false;
      ownRefreshRequested = false;
      ownSequence++;
      var root = document.getElementById('voice-inbox');
      if (root) root.replaceChildren();
    }
  });

  window.VoiceInbox = { refresh: refresh };
})();
