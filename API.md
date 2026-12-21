# Projekt-Dashboard — Public API Referenz

Die öffentlichen Datenfunktionen sind über `window.DataLayer` erreichbar.
Der localStorage-kompatible Wrapper speichert Änderungen asynchron auf dem Server in SQLite;
im Remote-only-Modus ist der Browser keine dauerhafte Datenkopie.

## Spracheingang

Alle Endpunkte benötigen ein gültiges Sitzungscookie; Schreibanfragen unterliegen der
Origin-Prüfung. `POST /api/voice` nimmt Audio als Request-Body entgegen (`audio/webm`,
`audio/ogg`, `audio/mp4`, `audio/mpeg` oder `audio/wav`, maximal 12 MB und fünf Minuten)
und liefert HTTP 201 mit `{ok,id}`. Die Verarbeitung erfolgt asynchron. Bis zu fünf
Aufnahmen können gleichzeitig verarbeitet bzw. eingereiht sein; danach antwortet der
Server mit HTTP 503.
`GET /api/voice/mine` liefert nur Status und Fehler der eigenen Aufnahmen, ohne
Transkript, Entwürfe oder Audio.

Nur Management und Admins dürfen folgende Endpunkte verwenden:

| HTTP-Endpunkt | Beschreibung |
|---------------|--------------|
| `GET /api/voice` | Aufnahmen mit Status, Transkript, Aufgabenentwürfen und Fehlern |
| `GET /api/voice/audio/<id>` | Originalaufnahme |
| `POST /api/voice/retry` | Fehlgeschlagene Aufnahme mit `{id}` erneut verarbeiten |
| `POST /api/voice/approve` | `{id,tasks:[{title,description,projectId,assigneeId,subtasks}]}` übernehmen |

Die Übernahme verlangt ein existierendes Projekt, speichert alle Aufgaben gemeinsam und
verhindert eine doppelte Übernahme derselben Aufnahme. Audio, Transkript und Entwürfe
verfallen nach 30 Tagen; übernommene Aufgaben nicht. Konfiguration, Datenschutz und
Bereinigung sind im [README](README.md#aufgaben-per-sprachnachricht) beschrieben.

## Gerätesitzungen und Synchronisation

Die Seitenleiste zeigt ausschließlich Sitzungen des angemeldeten Kontos, einschließlich
Browser/Betriebssystem, IP, letztem Kontakt, aktuellem Gerät und KI-Aktivität.

| HTTP-Endpunkt | Beschreibung |
|---------------|--------------|
| `GET /api/auth/sessions` | Cookie-authentifizierte Liste gültiger Sitzungen desselben Kontos; keine Tokens oder Passwortdaten |
| `POST /api/auth/presence` | Heartbeat mit `{clientId, sequence, aiActive}`; liefert dieselbe Sitzungsliste |
| `POST /api/auth/logout` | Widerruft nur die aktuelle Browsersitzung und entfernt deren Aktivitätsdaten |

Die Liste enthält `id` (öffentliche Kennung, kein Anmeldetoken), `current`, `ip`, `userAgent`,
`createdAt`, `lastSeenAt`, `expiresAt`, `online` und `aiActive`. Vor dem Update bestehende
Sitzungen haben bis zum nächsten Kontakt unbekannte Geräteinformationen; `lastSeenAt` ist dann `null`.
Browser und Betriebssystem werden aus dem User-Agent abgeleitet und sind kein Identitätsnachweis.
IP-Adressen stammen vom Verbindungspartner; `X-Forwarded-For` wird nur bei einem lokalen
Loopback-Reverse-Proxy akzeptiert (rechtester, von nginx angehängter Eintrag). Nicht verifizierbare
oder lokale Loopback-Adressen werden als `null` ausgegeben und in der Sitzungsanzeige ausgelassen.
Mehrere Geräte hinter demselben NAT, VPN oder vorgeschalteten Proxy können dieselbe sichtbare IP haben.

Das Frontend aktualisiert alle 15 Sekunden und bei KI-Statuswechseln. Pro Tab werden Heartbeats
serialisiert und anhand aufsteigender Sequenznummern gegen verspätete Meldungen abgesichert.
Browserseitig gemeldete KI-Aktivität läuft nach 90 Sekunden ohne Heartbeat ab; mehrere Tabs werden
zusammengefasst. Serverseitige Ollama-Anfragen werden bis zum tatsächlichen Ende gezählt,
asynchrone Copilot-Aufträge anhand ihres Jobstatus. Lokale und Cloud-KI melden ihren Zustand über
das vorhandene `localOllamaStatusChanged`-Ereignis. Die Anzeige ist eine Aktivitätsinformation,
keine garantierte Echtzeit-Geräteerkennung.

KV-Schreibzugriffe enthalten den Ausgangsstand (`baseValue`). Lesen, Drei-Wege-Abgleich und
Schreiben laufen in einer SQLite-Schreibtransaktion. Unabhängige Änderungen werden zusammengeführt;
inkompatible Änderungen liefern HTTP 409, fehlende Ausgangsstände HTTP 428. Echtzeit-Ereignisse
und regelmäßige Abfragen aktualisieren andere Sitzungen, ohne ungespeicherte lokale Änderungen
zu überschreiben. Ein Konflikt stoppt vorgemerkte Folgeschreibvorgänge für diesen Schlüssel.
Speicherbestätigungen warten auch auf Änderungen, die während einer laufenden Anfrage hinzukommen.
Die Seitenleiste zeigt ausstehende Änderungen und Konflikte ausdrücklich an.
Nicht bestätigte Änderungen sind noch nicht dauerhaft gespeichert: Bei Konflikten lokale Änderungen
vor einem Neuladen sichern; die Anwendung warnt beim Verlassen mit ungespeicherten Daten.

---

## Projects (CRUD)

| Funktion | Parameter | Typ | Beschreibung |
|----------|-----------|-----|--------------|
| `getProjects()` | — | → `Project[]` | Alle Projekte zurückgeben |
| `createProject(project)` | `project: Project` | → `Project` | Neues Projekt erstellen (ID + createdAt automatisch) |
| `getProjectById(id)` | `id: string` | → `Project\|null` | Projekt nach ID suchen |
| `updateProject(project)` | `project: Project` | → `boolean` | Projekt aktualisieren (true wenn gefunden) |
| `deleteProject(id)` | `id: string` | → `boolean` | Projekt löschen (true wenn gefunden) |

**Beispiel:**

```js
var p = window.DataLayer.createProject({ name: 'Website Relaunch', description: 'Neues Frontend' });
console.log(p.id); // "m3x7kq..."
window.DataLayer.deleteProject(p.id);
```

---

## Tasks (CRUD)

| Funktion | Parameter | Typ | Beschreibung |
|----------|-----------|-----|--------------|
| `getTasks()` | — | → `Task[]` | Alle Tasks zurückgeben |
| `getTasksFiltered(filter)` | `filter: object` | → `Task[]` | Tasks mit Filtern (projectId, status, labelIds[], assigneeId[]) |
| `createTask(task)` | `task: Task` | → `Task` | Neue Task erstellen (ID + createdAt automatisch) |
| `getTaskById(id)` | `id: string` | → `Task\|null` | Task nach ID suchen |
| `updateTask(task)` | `task: Task` | → `boolean` | Task aktualisieren |
| `deleteTask(id)` | `id: string` | → `boolean` | Task löschen |

**Beispiel:**

```js
var filter = { status: 'in-progress', assigneeId: ['emp-123'] };
var tasks  = window.DataLayer.getTasksFiltered(filter);

var t = window.DataLayer.createTask({ title: 'API endpoint', priority: 'high' });
window.DataLayer.updateTask({ ...t, status: 'review' });
```

---

## Employees (CRUD)

| Funktion | Parameter | Typ | Beschreibung |
|----------|-----------|-----|--------------|
| `getEmployees()` | — | → `Employee[]` | Alle Mitarbeiter zurückgeben |
| `createEmployee(employee)` | `employee: Employee` | → `Employee` | Neuen Mitarbeiter erstellen |
| `getEmployeeById(id)` | `id: string` | → `Employee\|null` | Mitarbeiter nach ID suchen |
| `updateEmployee(employee)` | `employee: Employee` | → `boolean` | Mitarbeiter aktualisieren |
| `deleteEmployee(id)` | `id: string` | → `boolean` | Mitarbeiter löschen |

Zusatzfelder im `Employee`-Objekt werden unverändert persistiert. Fuer GitHub-Verknuepfungen nutzt die Mitarbeiteransicht ein `github`-Objekt mit `username`, `profileUrl`, `aliases`, `lastSyncedAt`, `syncStatus` und `syncError`.

---

## Labels (CRUD)

| Funktion | Parameter | Typ | Beschreibung |
|----------|-----------|-----|--------------|
| `getLabels()` | — | → `Label[]` | Alle Labels zurückgeben |
| `createLabel(label)` | `label: Label` | → `Label` | Neues Label erstellen (default color #4a9eff) |
| `getLabelById(id)` | `id: string` | → `Label\|null` | Label nach ID suchen |
| `updateLabel(label)` | `label: Label` | → `boolean` | Label aktualisieren |
| `deleteLabel(id)` | `id: string` | → `boolean` | Label löschen |

---

## Templates (CRUD)

| Funktion | Parameter | Typ | Beschreibung |
|----------|-----------|-----|--------------|
| `getTemplates()` | — | → `Template[]` | Alle Vorlagen zurückgeben |
| `createTemplate(template)` | `template: Template` | → `Template` | Neue Vorlage erstellen |
| `getTemplateById(id)` | `id: string` | → `Template\|null` | Vorlage nach ID suchen |
| `updateTemplate(template)` | `template: Template` | → `boolean` | Vorlage aktualisieren |
| `deleteTemplate(id)` | `id: string` | → `boolean` | Vorlage löschen |

---

## Releases (CRUD)

| Funktion | Parameter | Typ | Beschreibung |
|----------|-----------|-----|--------------|
| `getReleases()` | — | → `Release[]` | Alle Releases zurückgeben |
| `createRelease(release)` | `release: Release` | → `Release` | Neues Release erstellen (default status 'draft') |
| `getReleaseById(id)` | `id: string` | → `Release\|null` | Release nach ID suchen |
| `updateRelease(release)` | `release: Release` | → `boolean` | Release aktualisieren |
| `deleteRelease(id)` | `id: string` | → `boolean` | Release löschen |

---

## Notifications (CRUD)

| Funktion | Parameter | Typ | Beschreibung |
|----------|-----------|-----|--------------|
| `getNotifications()` | — | → `Notification[]` | Alle Benachrichtigungen zurückgeben |
| `createNotification(notification)` | `notification: Notification` | → `Notification` | Neue Benachrichtigung (createdAt + read=false automatisch) |
| `markNotificationRead(id)` | `id: string` | → `boolean` | Als gelesen markieren |
| `deleteNotification(id)` | `id: string` | → `boolean` | Benachrichtigung löschen |

---

## Calendar Events (CRUD)

| Funktion | Parameter | Typ | Beschreibung |
|----------|-----------|-----|--------------|
| `getCalendarEvents()` | — | → `CalendarEvent[]` | Alle Kalenderereignisse zurückgeben |
| `createCalendarEvent(event)` | `event: CalendarEvent` | → `CalendarEvent` | Neues Ereignis erstellen |
| `getCalendarEventById(id)` | `id: string` | → `CalendarEvent\|null` | Ereignis nach ID suchen |
| `updateCalendarEvent(event)` | `event: CalendarEvent` | → `boolean` | Ereignis aktualisieren |
| `deleteCalendarEvent(id)` | `id: string` | → `boolean` | Ereignis löschen |

---

## Import / Export

| Funktion | Parameter | Typ | Beschreibung |
|----------|-----------|-----|--------------|
| `exportJSON()` | — | → `boolean` | Daten als JSON-Datei herunterladen |
| `importJSON(file)` | `file: File` | → `Promise<boolean>` | JSON-Datei importieren (alle 8 Domains) |
| `resetAll()` | — | → `void` | Alle Daten leeren |

**Beispiel:**

```js
// Export starten
window.DataLayer.exportJSON();

// Import per Code
var file = new File(['{"projects":[{"name":"Test"}]}'], 'import.json', { type: 'application/json' });
window.DataLayer.importJSON(file).then(function(ok) { console.log('Import OK:', ok); });
```

---

## Event Bus (Pub/Sub)

| Funktion | Parameter | Typ | Beschreibung |
|----------|-----------|-----|--------------|
| `on(event, callback)` | `event: string, cb: Function` | → `void` | Event-Listener registrieren |
| `emit(event, ...args)` | `event: string, ...args: any[]` | → `void` | Event feuern (alle Listener aufrufen) |

**Beispiel:**

```js
window.DataLayer.on('dataChanged', function() {
  console.log('Daten wurden geändert!');
});

// Interne Module rufen emit('dataChanged') nach CRUD-Operationen.
```

---

## Utility

| Funktion | Parameter | Typ | Beschreibung |
|----------|-----------|-----|--------------|
| `generateId()` | — | → `string` | Eindeutige ID generieren (timestamp + random) |

---

## Storage HTTP API

Geschuetzte Storage-Endpunkte erwarten ein gueltiges HttpOnly-Sitzungscookie. `POST /api/auth/login` akzeptiert `username`, `password` und optional `remember` (Boolean). Ohne `remember` gilt die Sitzung maximal acht Stunden. Sitzungen mit `remember: true` verfallen nach 30 Tagen ohne authentifizierte Aktivitaet; Ablaufzeit und Browser-Cookie werden bei Nutzung verlaengert. Pro Konto bleiben maximal zehn Sitzungen bestehen: beim Login und beim Aktualisieren der Sitzungsuebersicht werden zuerst die am laengsten nicht verwendeten Sitzungen widerrufen, auch wenn sie noch online sind. `GET /api/auth/session` prueft und `POST /api/auth/logout` widerruft die Sitzung. Der oeffentliche Endpunkt `GET /api/auth/users` liefert nur `name` und `username` freigeschalteter Konten fuer die Login-Auswahl. Admin-PIN-Header und PIN-Queryparameter werden nicht mehr akzeptiert. Der Browser verwendet den Vollsnapshot beim Start und nach einer Wiederverbindung; laufende SSE-Aenderungen werden gezielt pro Storage-Key geladen.

`POST /api/auth/presence` akzeptiert optional `requestSync: true`. Der Auftrag wird beim naechsten Heartbeat an zu diesem Zeitpunkt aktive Tabs desselben Kontos fuer maximal 90 Sekunden verteilt. Jeder Tab versucht seine eigenen offenen Schreibvorgaenge erneut und zeigt sein Ergebnis lokal an; der Auftrag bestaetigt nicht den Erfolg anderer Geraete. Konflikte und fachlich abgelehnte Aenderungen werden nicht automatisch ueberschrieben.

| Endpunkt | Beschreibung |
|----------|--------------|
| `GET /api/kv` | Vollstaendiger KV-Snapshot mit ETag-/Gzip-Unterstuetzung |
| `GET /api/kv?key=pd_tasks` | Einzelwert als `{ key, exists, value, updatedAt }` |
| `POST /api/kv` | Wert setzen/loeschen: `{key, value, baseValue}`; `baseValue` ist der zuletzt gelesene Wert bzw. `null`, wenn der Key fehlte. Antwort `{ok, key, value}` enthaelt den tatsaechlich gespeicherten Wert. Fehlender Ausgangsstand: HTTP 428. `{clear:true}` leert den gesamten Storage und ist Administratoren vorbehalten. |
| `GET /api/kv/stream` | SSE-Ereignisse mit `action`, `key`, `seq` und `updatedAt` |

Der Server signalisiert die optionale Differenzuebertragung mit `X-PD-KV-Patch: 1`. Ein Client kann grosse Werte mit `POST /api/kv` und `{key, patch: {baseHash, prefix, suffix, text}}` aktualisieren: `baseHash` ist der SHA-256-Hash des UTF-8-Ausgangswerts, `prefix` und `suffix` sind die beizubehaltenden Laengen in UTF-16-Codeeinheiten. Bei passendem Ausgangsstand wird die Differenz atomar gespeichert und `{ok, key}` zurueckgegeben. Bei einem abweichenden Stand antwortet der Server mit HTTP 409 und `code: "base_mismatch"`; der Client sendet dann den vollstaendigen Ausgangs- und Zielwert zur regulaeren Zusammenfuehrung. Aeltere Server und Clients verwenden weiterhin das bisherige Format.

Die Differenzuebertragung benoetigt Web Crypto und damit normalerweise HTTPS oder localhost. Ohne diese Unterstuetzung, bei grossen Aenderungen oder bei einem abweichenden Serverstand erfolgt eine vollstaendige Uebertragung.

Bei vollstaendigen Schreibvorgaengen kann `omitUnchangedValue: true` gesetzt werden: Die Antwort enthaelt `value` nur dann, wenn der gespeicherte Stand vom gesendeten Wert abweicht. So werden unveraenderte grosse Daten nicht erneut heruntergeladen.

Reverse-Proxys muessen auch grosse vollstaendige KV-Schreibvorgaenge zulassen; die nginx-Beispielkonfiguration entfernt das globale 64-MB-Limit fuer `/api/kv` und leitet Anfragen ohne Request-Buffering weiter. Bestehende Installationen mit eigener nginx-Konfiguration muessen diese Route entsprechend uebernehmen und nginx neu laden.

Schnelle Ereignisfolgen werden clientseitig je Key zusammengefuehrt und geordnet abgearbeitet. `clear` und unbekannte Ereignisse fallen auf einen Vollsnapshot zurueck.

Die Pruefung und Zusammenfuehrung erfolgen atomar. Unabhaengige Objektfelder und Eintraege von Arrays mit eindeutiger `id` werden aus Ausgangsstand, lokalem und aktuellem Serverstand zusammengefuehrt. Bei konkurrierenden Aenderungen derselben Eigenschaft gewinnt der zuletzt vom Server verarbeitete Schreibvorgang; unabhaengige Aenderungen des anderen Standes bleiben erhalten. Bei Aenderung gegen Loeschung wird ebenfalls der zuletzt verarbeitete Vorgang angewandt. Nicht eindeutig identifizierbare oder umsortierte Arrays werden als Ganzes nach dieser Regel behandelt. Der Server liefert den tatsaechlich zusammengefuehrten Wert zurueck, den der Browser sofort uebernimmt. Das verhindert normale KV-Speicherkonflikte, kann aber bei gleichzeitig unterschiedlichen Aenderungen desselben Wertes die fruehere Aenderung ersetzen. Ereigniszeitstempel (`updatedAt`, `dashboardPresenceAt`) behalten weiterhin den groesseren Zeitwert. Explizite fachliche Ablehnungen (zum Beispiel doppelter Commit-Import) bleiben HTTP 409, werden aber nicht als Synchronisationskonflikt klassifiziert. Alte Clients ohne `baseValue` muessen neu geladen werden. Ausdrueckliches Leeren des gesamten Storage ist kein konfliktgeschuetztes Zusammenfuehren.

Bei `pd_employees` duerfen nur Administratoren Mitarbeiter hinzufuegen oder entfernen, Rollen oder fremde Anmeldedaten aendern. Andere Mitarbeiter duerfen ihre eigenen Login-Daten und Profilfelder bearbeiten, aber keine fremden GitHub-Tokens oder KI-Schluessel aendern. Die Berechtigungspruefung erfolgt nach der Zusammenfuehrung atomar gegen den aktuellen Stand; unzulaessige Aenderungen ergeben HTTP 403. Diese Schreibbeschraenkung schuetzt nicht die Vertraulichkeit der weiterhin gemeinsam lesbaren KV-Daten.

Für `pd_tasks` wird außerdem innerhalb derselben SQLite-Transaktion geprüft, ob ein
GitHub-Commit (`githubCommitImport`, vollständiger SHA) neu mehreren Aufgaben desselben
Projekts und Repositorys zugeordnet wird. Das wird mit HTTP 409 abgewiesen, auch wenn
beide Geräte unterschiedliche Aufgaben-IDs erzeugt haben. Andere Projekte/Repositorys
bleiben unabhängig; bereits vorhandene Doppelzuordnungen dürfen weiter bearbeitet,
aber nicht um zusätzliche Aufgaben erweitert werden.

---

## Lokale KI API (Besucher-Rechner)

„Ollama (lokal)“ prüft und nutzt unabhängig von der Dashboard-Adresse direkt `http://127.0.0.1:11434` beziehungsweise `http://localhost:11434` auf dem Endgerät des Browsers. Dafür muss das Dashboard über HTTPS geöffnet sein (Browser blockieren den Zugriff von `http://`-Seiten), Ollama die Dashboard-Origin über `OLLAMA_ORIGINS` erlauben und der Browser den Zugriff auf das lokale Netzwerk zulassen; es gibt keinen Fallback auf den Server. Ist eine Tailscale-Instanz gewählt („Ollama (Tailscale 100.68.192.31)" bzw. „Ollama (Tailscale 100.95.253.36)"), gehen alle Ollama-Anfragen (auch `GET /api/ai/health`) mit dem Header `X-Ollama-Instance: tailscale` bzw. `tailscale-2` an den Storage-Server, der sie an `OLLAMA_TAILSCALE_URLS` bzw. `OLLAMA_TAILSCALE_2_URLS` statt an `OLLAMA_BASE_URLS` weiterleitet. Claude und ChatGPT werden vom Browser direkt aufgerufen.

Die Schnittstellenauswahl liegt ausschließlich im `sessionStorage` des jeweiligen Tabs,
nicht im synchronisierten Kontospeicher. Neue Tabs beginnen ohne eigene Auswahl lokal.
Jede Anfrage hält ihre konkrete Auswahl bis zum Abschluss fest; längere Wissens-,
Entwicklungs- und Commit-Abläufe reichen diesen Snapshot als `selection` weiter.
Ein Kontowechsel bricht aktive KI-Anfragen ab. Der Commit-Assistent bricht beim Stoppen
nur seinen eigenen Ablauf ab, nicht andere KI-Funktionen desselben Tabs.

Meeting-Notizen aus verspäteten Ladeantworten werden weder einem inzwischen anderen
Projekt zugeordnet noch über währenddessen bearbeitete Notizen geschrieben. Während
eines Meeting-KI-Laufs bleibt die Projektauswahl gesperrt; ein Projektwechsel während
des vorgeschalteten Prompt-Dialogs verwirft dessen Ergebnis. KI-Aufgaben werden erst
nach bestätigter Aufgaben-/Kalenderspeicherung als erfolgreich importiert gemeldet.

### `GET /api/ai/instances`

Liefert den Belegungsstatus aller Ollama-Instanzen des Storage-Servers (`local`, `tailscale`, `tailscale-2`). `activeRequests` zählt die KI-Anfragen, die dieser Server gerade an die Instanz weiterleitet; `loadedModels` stammt aus Ollamas `GET /api/ps`.

Gleichzeitige Abfragen teilen sich einen Prüfzyklus. Erreichbarkeit und Modellliste werden
pro Konfiguration höchstens drei Sekunden zwischengespeichert; die lokalen Zähler für
aktive Anfragen werden trotzdem für jede Antwort neu gelesen.

```json
{"instances":[{"id":"tailscale","urls":["http://100.68.192.31:11434"],"baseUrl":"http://100.68.192.31:11434","reachable":true,"activeRequests":1,"busy":true,"loadedModels":["qwen3:8b"],"error":""}]}
```

### `GET http://127.0.0.1:11434/api/tags`

Prueft aus dem Browser die Erreichbarkeit der lokalen Ollama-Instanz und liefert verfuegbare Modelle.

### `POST http://127.0.0.1:11434/api/generate`

Führt lokale Ollama-Generierungen im Browser aus.

Request Body (Beispiel):

```json
{
  "model": "llama3.1:8b",
  "prompt": "Erstelle einen Projektplan ...",
  "stream": false,
  "format": "json",
  "options": { "temperature": 0.3, "num_predict": 1800 }
}
```

Response (Beispiel):

```json
{
  "model": "llama3.1:8b",
  "response": "...",
  "done": true
}
```

### Projektwissen speichern und lesen

`GET /api/project-knowledge/runs` ist für alle angemeldeten Nutzer lesbar; `POST` bleibt Admins vorbehalten. Der Browser meldet Lauf- und Projektkennung, Prozessschritte, Fortschritt, Status, Schrittbeschreibung, Laufzeit, Protokoll und Live-Vorschau. `kind` unterscheidet Projektwissen-Erzeugung (`generation`, Standard für ältere Clients; sieben Schritte) und Wissensaufbau (`buildout`; zehn Phasen pro bearbeitetem Bereich). Der Aufbau-Fortschritt bezieht sich auf die Phasen des aktuellen Bereichs. `percentBasis` ist `sections`, wenn `percent` den Anteil abgeschlossener KI-Abschnitte angibt, sonst `steps` für den Prozessschritt-Fortschritt. `GET` liefert Protokoll und Vorschau nur mit `?details=1`. Die Vorschau ist auf 10 MiB UTF-8 begrenzt, bei der Erzeugung clientseitig auf die letzten 64 KiB; das Protokoll auf 256 KiB und bei der Erzeugung clientseitig auf 500 Einträge. `previewTruncated` bzw. `logsTruncated` kennzeichnen einen Ausschnitt. Die Inhalte können sensible Projektinformationen enthalten. Ein Abschluss entfernt den Lauf, sonst verfällt er nach 120 Sekunden ohne Meldung. Die Daten liegen nur im Speicher des Dashboard-Servers.

Ein Schritt kann zusätzlich `icon` (Material-Symbolname, höchstens 50 Zeichen), `detail` und `hint` (je höchstens 500 Zeichen), `elapsedSeconds` und `logCount` (nicht negative Ganzzahlen) sowie `log` (höchstens acht Einträge mit `elapsedSeconds` und `text` bis 500 Zeichen) enthalten. Diese Phasendetails und Protokollauszüge sind bereits im normalen `GET` enthalten und für alle angemeldeten Nutzer sichtbar. Wissensaufbau-Läufe können außerdem höchstens 16 `interactions` mit `status` (`open` oder `answered`), `question` (1–500 Zeichen) und `answer` (höchstens 4000 Zeichen) melden; sie zeigen aktuelle Rückfragen und zuletzt gegebene Antworten im Dashboard. Frage-Antwort-Einträge sind ebenfalls im normalen `GET` für alle angemeldeten Nutzer sichtbar. Ältere Clients können sie weglassen.

Für einen geöffneten Wissenseditor meldet der Browser zusätzlich `kind: "workspace"` mit einer leeren `steps`-Liste und `percentBasis: "areas"` (Anteil erledigter Wissensbereiche). Dieser Status besteht unabhängig von KI-Läufen, wird etwa alle 15 Sekunden erneuert und beim Schließen entfernt. Bei Rückfragen ist zusätzlich `status: "draft"` zulässig; dessen `answer` muss leer sein, damit ungesendete Entwurfstexte nicht übertragen werden. Die Fragen und bereits gesendeten Antworten sind wie bei `buildout` für alle angemeldeten Nutzer sichtbar. Auch dieser Status aktiviert den Dashboard-Zugriff auf die Wissenshistorie des Projekts.

Jeder Eintrag in `GET /api/project-knowledge/runs` enthält `employeeId` und `employeeName` des meldenden Admins. Der Server ermittelt beide aus der Sitzung; entsprechende Felder im `POST` werden ignoriert.

Für den Dashboard-Zeilenvergleich sind `GET /api/project-knowledge/history?dashboard=1&projectId=...` und `GET /api/project-knowledge/document-history?dashboard=1&projectId=...` für alle angemeldeten Nutzer lesbar, solange für das Projekt eine aktuelle Erzeugung oder ein Wissensaufbau gemeldet ist. Über diesen Zugriff sind auch archivierte Versionen des aktiven Projekts lesbar. Ohne `dashboard=1` bleiben die Historien-APIs Admins vorbehalten.

Die Endpunkte `POST /api/project-knowledge`, `GET /api/ai/project-knowledge?projectId=...`, `POST /api/ai/project-knowledge` und `POST /api/ai/project-context` erfordern eine angemeldete Admin-Sitzung. `POST /api/project-knowledge` speichert `{projectId, projectTitle, markdown, expectedMarkdown}` als Markdown und liefert `{ok, filePath, bytes}`; die Oberfläche sendet immer den ursprünglichen Inhalt zur Konfliktprüfung. Der Inhalt darf nicht leer und höchstens 10 MiB groß sein. `GET /api/ai/project-knowledge` liest die im Projekt hinterlegte Datei. `GET /api/project-knowledge/draft?projectId=...&scope=...` und `POST /api/project-knowledge/draft` (Admin) speichern den Zwischenstand der KI-Erstellung serverseitig (`{projectId, scope, items}`). Unveränderte Abschnitte werden auch nach erfolgreichen Läufen wiederverwendet. `scope` besteht aus konkreter Schnittstelle einschließlich Ollama-Instanz, Modell und Repository; jeder Scope hat eine eigene SQLite-Datei unter `data/project-knowledge-drafts/`. Verschiedene Scopes verdrängen einander nicht. Ein bereits gespeicherter Prompt-Schlüssel darf nur mit identischem Text und Modell erneut geschrieben werden (sonst HTTP 409). Ersetzen und Leeren erfordern zusätzlich `expectedItems` mit dem vollständig gelesenen Ausgangsstand: `{projectId, scope, items, replace:true, expectedItems}` bzw. `{projectId, scope, clear:true, expectedItems}`. Eine zwischenzeitliche Änderung führt zu HTTP 409 statt zum Löschen neuer Abschnitte. Passende ältere JSON-/SQLite-Zwischenstände werden beim Zugriff übernommen. Dieses Verzeichnis muss für geräteübergreifende Fortsetzung erhalten und separat gesichert werden.

`GET /api/project-knowledge/resume?projectId=...` und `POST /api/project-knowledge/resume` (Admin) verwalten den Fortsetzungsstand einer unterbrochenen Erzeugung: `{projectId, checkpoint}` speichert die vorbereiteten Eingaben (`checkpointId`, `version`, `scope`, Commit, Branch, Dateibaum, Anzahl der Commits, gelesene Dateipfade, alle Abschnitte samt Daten, Bereichsstatistik, `splits`; höchstens 32 MiB). Ein abweichender vorhandener Stand darf nicht ersetzt werden (HTTP 409). `{projectId, split, checkpointId}` ergänzt den Cache-Schlüssel eines bereits geteilten Abschnitts und `{projectId, clear:true, checkpointId}` löscht ausschließlich den zugehörigen Stand; fremde Kennungen führen zu HTTP 409. `GET` liefert `{checkpoint}` oder `null`; ältere Stände erhalten eine stabile Kennung. Bei passender `version` und gleichem Repository setzt der Browser den ursprünglichen Scope fort, auch auf einem anderen Gerät oder mit einem anderen Anbieter oder Modell. Diese beibehaltene Fortsetzungsfunktion übernimmt bereits gespeicherte Abschnitte unverändert; die endgültige Datei nennt die verwendeten Modelle. Neue, nicht fortgesetzte Läufe verwenden getrennte Scopes. Nach erfolgreichem Speichern der Wissensdatei wird der Stand gelöscht. Speicher- oder Lesefehler stoppen die Erzeugung sichtbar. Der Stand kann Ausschnitte aus Repository-Dateien und Projektdaten enthalten.

Beim Wissensaufbau werden der Inhalt des Bereichsdokuments vor der KI-Anfrage und
erneut nach der asynchronen Sicherung geprüft. Entfernte Dokumente werden nicht
wiederbelebt. Index und Aufbaufortschritt werden gegen den zuletzt bestätigten Stand
geprüft; konkurrierende Bearbeitung meldet einen Konflikt statt fremden Fortschritt zu ersetzen.
Neue Bereichs- und Indexdokumente verwenden feste projektlokale Kennungen, damit zwei
Geräte nicht unbemerkt doppelte Dokumente für denselben Bereich anlegen.

Die Rohdatei bleibt bei einem bestehenden Projektpfad dort erhalten; neue Dateien erhalten einen stabilen, projektbezogenen Namen. Die Oberfläche sendet `expectedMarkdown` mit dem zuletzt gelesenen Stand (oder `null` beim ersten Speichern). Bei Abweichungen antwortet der Server mit 409. Vor dem Überschreiben werden alter und neuer Inhalt unter `data/project-knowledge/history/` gesichert; bei einem Sicherungsfehler wird die Rohdatei nicht überschrieben. `GET /api/project-knowledge/history?projectId=...` listet die Stände; mit `&revision=...` liefert der Admin-Endpunkt den Inhalt. Bei einer fehlenden verknüpften Rohdatei ist eine explizite Wiederherstellung mit gültiger `restoreRevision` erforderlich. Die Versionsdateien müssen zusammen mit der Rohdatei separat von den KV-Backups gesichert werden.

Für separate KI-Dokumente sichert `POST /api/project-knowledge/document-history` die Felder `{projectId, documentId, name, previousMarkdown, markdown}` vor dem Speichern der Projektdaten. `GET /api/project-knowledge/document-history?projectId=...` listet gesicherte Dokumentkennungen; `GET /api/project-knowledge/history?projectId=...&documentId=...` listet die getrennten Stände und `revision` liest einen davon. Diese Endpunkte sind ausschließlich Admins zugänglich. Ein gesicherter Entwurf kann auch dann in der Historie stehen, wenn das anschließende Speichern der Projektdaten fehlschlägt.

Der Lese-Endpunkt unterstützt sowohl aktuelle relative Dateiverknüpfungen als auch ältere Verknüpfungen mit führendem `/`. Fehlt die hinterlegte Datei tatsächlich, meldet er 404 mit einem Hinweis auf die Wiederherstellung; die Aktualisierung ersetzt sie nicht automatisch.

Für Remote-Ollama erzeugt `POST /api/ai/project-knowledge` mit `analysisOnly: true` und `knowledgePrompt` einen Abschnitt und liefert `markdown` und `model`, ohne eine Datei zu schreiben. Die Projektoberfläche speichert die zusammengefügten Abschnitte erst nach erfolgreicher Erstellung. Admins können die Wissensdatei außerdem bearbeiten und KI-Ergänzungen für Weiterprogrammierung, Aufgaben, Systemlogik oder Fehleranalyse entwerfen; diese Entwürfe werden erst nach Prüfung und manuellem Speichern übernommen. Dabei wird ein begrenzter Auszug der Wissensdatei an den gewählten KI-Anbieter übertragen.

Für den Dialog im Admin-Editor wird derselbe Analyse-Endpunkt verwendet. Der aktuelle Editorinhalt wird vollständig in Abschnitten und zusammen mit der Frage sowie begrenztem Gesprächskontext an den gewählten Anbieter gesendet. Die KI wählt nummerierte Quellenabschnitte; die Oberfläche zeigt deren unveränderten Originaltext und Fundstelle. Ungültige Quellenangaben werden einmal erneut angefordert und danach als Fehler gemeldet. Die inhaltliche Tragfähigkeit der Quellen ist nicht garantiert. Bei mehreren Fundstellen versucht die Oberfläche eine gesonderte Zusammenführung. Der Dialog wird nicht gespeichert und erzeugt keine Änderungen an der Wissensdatei.

Die Fragefunktion verwendet den Antwortstream, deaktiviert Ollamas internes Reasoning und übernimmt nur vollständig abgeschlossene Antworten. Mit zusätzlich `stream: true` liefert der Admin-Endpunkt bei `analysisOnly` UTF-8-NDJSON: `{"type":"delta","text":"..."}`, gefolgt von `{"type":"done","model":"..."}` oder `{"type":"error","error":"...","code":"..."}`. Nach Streambeginn werden Fehler im Stream gemeldet; ohne `done` ist die Antwort unvollständig. Die Oberfläche zeigt Text sofort an, übernimmt aber nur vollständig abgeschlossene Abschnitte in die Wissensdatei.

Für die Erstellung ruft die Oberfläche über den GitHub-Commit-Endpunkt alle Seiten des Branches `main` ab. Sie übergibt die 25 neuesten Commits nach Committer-Datum im Projektkontext an den KI-Anbieter. Fehlt `main` oder schlägt der Abruf fehl, bricht die Erstellung ab; der gespeicherte Commit-Sync wird nicht verändert. Der Dateibaum stammt weiterhin vom Standardbranch.

Vor einer Aktualisierung liest die Oberfläche die vorhandene Wissensdatei vollständig. Ein markierter automatischer Bereich wird ersetzt, solange er nicht manuell verändert wurde; übrige Inhalte und manuell veränderte automatische Bereiche bleiben erhalten. Bei älteren Dateien ohne Markierung wird der automatische Bereich ergänzt. Die bisherigen Inhalte werden nicht automatisch durch die KI mit den neuen Daten abgeglichen. Lesefehler, ungültige Markierungen oder vor dem Speichern erkannte zwischenzeitliche Änderungen verhindern die Speicherung.

Die Oberfläche verwendet ein eigenes Antwortbudget unabhängig vom globalen Budget. Projektwissen-Aufrufe setzen Ollamas Kontextfenster auf 262144 Tokens (`num_ctx=262144`) und geben bis zu 4096 Ausgabetokens frei. Davon unabhängig hält die KI-Werkbank einzelne Promptportionen bewusst kurz (bis zu 5120 UTF-8-Bytes), damit lange Aufträge in fortsetzbaren Schritten verarbeitet werden. Der Server reserviert 1024 Tokens und prüft konservativ `UTF-8-Bytes(knowledgePrompt) + maxTokens + 1024 <= contextTokens`. Der Ollama-Stream kann bis zu 15 Minuten auf eine Antwort warten; Nginx lässt diesen Endpunkt bis zu 20 Minuten offen. Fehler enthalten zusätzlich `code: "AI_CONTEXT_LIMIT"`, `code: "AI_OUTPUT_TRUNCATED"` oder `code: "AI_TIMEOUT"`. Der Client setzt abgeschnittene Antworten begrenzt fort; andere Fehler werden nicht automatisch wiederholt.

Die Erzeugung arbeitet inkrementell: Jeder Chunk enthält nur seine eigenen Datensätze (weder die bestehende Wissensdatei noch andere Chunks werden mitgesendet). Chunk-Grenzen werden inhaltsdefiniert aus dem stabilen Datenpfad bestimmt (Listenelemente über `id` bzw. `sha`, Dateien über ihren Pfad; Dateigrößen werden nicht übertragen). Fertige Abschnitte liegen unter `POST /api/project-knowledge/draft` mit dem Schlüssel `v2:<Prompt-Hash>:<Länge>`; bei einem erneuten Lauf werden nur Chunks mit geändertem Prompt an die KI gesendet.

### `GET /api/health`

Liefert Basis-Health plus Bootstrap-Status beim Serverstart.

Response (Beispiel):

```json
{
  "status": "ok",
  "db": "/abs/path/data/projekt-dashboard.sqlite",
  "knowledgeDir": "/abs/path/data/project-knowledge",
  "bootstrap": {
    "dbRestore": { "restored": false, "source": "db", "rows": 13 }
  }
}
```

## GitHub Proxy API (Storage Server)

Fuer GitHub-Importe und private Repositories nutzt das Frontend den lokalen Proxy.
Optional kann ein Token pro Request via Header `X-GitHub-Token` uebergeben werden.

### `GET /api/github/repo?owner=<owner>&repo=<repo>`

Liefert Repository-Metadaten analog GitHub REST API v3.

### `GET /api/github/commits?owner=<owner>&repo=<repo>&per_page=100`

Liefert Commit-Liste analog GitHub REST API v3.

Parameter:

- `owner` (required)
- `repo` (required)
- `per_page` (optional, 1..100)
- `page` (optional, ab 1)
- `since`, `until` (optional, ISO-8601-Zeitstempel; werden an GitHub weitergegeben)
- `sha` (optional, Branchname oder SHA, ab dem Commits gelistet werden)

### `GET /api/github/commit?owner=<owner>&repo=<repo>&sha=<sha>`

Liefert die geaenderten Dateien eines Commits als `{"sha":"...","files":[{"filename":"...","status":"modified","patch":"..."}]}`.
Patches werden je Datei auf 60.000 Zeichen gekuerzt; fehlt ein Patch (z. B. bei
Binaerdateien), ist `patch` leer. `sha` muss eine hexadezimale Commit-SHA sein.
Wie alle GitHub-Routen erfordert sie eine angemeldete Sitzung; der Token wird per
`X-GitHub-Token` weitergereicht.

### `GET /api/github/branches?owner=<owner>&repo=<repo>&page=1`

Liefert die Branch-Liste (100 pro Seite) analog GitHub REST API v3.

### `POST /api/github/repo-search`

Durchsucht eine serverseitige Kopie des Repositorys (`repo_search.py`). Body:
`{"owner":"acme","repo":"app","branch":"main","terms":["createPool","DATABASE_URL"],"maxBytes":24000}`
(`branch` optional, sonst Standard-Branch; 1–16 Suchbegriffe mit 3–80 Zeichen; `maxBytes` 1000–60000).

- Die Kopie liegt unter `data/repo-cache/<owner>__<repo>` (flacher Klon, Tiefe 1). Vor jeder Suche prüft
  `git ls-remote` mit dem Token aus `X-GitHub-Token` den Zugriff und den aktuellen Stand; nur wenn sich der
  Remote-Stand geändert hat, wird nachgeladen. Der Token wird nur als HTTP-Header des jeweiligen Git-Aufrufs
  übergeben und nie gespeichert.
- Bei einem Zugriffsfehler versucht die Oberfläche verschiedene Tokenquellen in dieser Reihenfolge:
  aktueller Formular-/Sitzungstoken, Token des angemeldeten Mitarbeiters, zentraler Token und anonymer Zugriff.
  Gleiche Token werden nur einmal versucht.
- Gesucht wird mit `git grep` (Groß-/Kleinschreibung egal, nur Textdateien). Dateien werden nach der Anzahl
  verschiedener Treffer in Inhalt und Pfad gewichtet; Abhängigkeits-, Build-, Binär- und Secret-Dateien
  (`.env`, Schlüssel, Lockfiles, `node_modules` …) werden übersprungen, `.env.example` u. ä. bleiben erlaubt.
  Werte von Passwort-, Token- und Key-Zuweisungen sowie bekannte Token-Formate werden mit `***` maskiert.
- Antwort: `{"ok":true,"branch":"main","commit":"<sha>","copy":"cloned|updated|unchanged","terms":[...],
  "matchedFiles":3,"totalFiles":120,"snippets":[{"path":"src/db.js","startLine":1,"endLine":9,"text":"    2| ...","terms":[...]}]}`
- Fehler: 400 ungültige Eingaben, 403 Repository nicht gefunden oder kein Zugriff, 404 Branch/leeres
  Repository, 502/504 Git- oder Netzwerkfehler.

Genutzt von „Im Code suchen“ bei den Rückfragen im Wissensaufbau: Die KI leitet Suchbegriffe ab und beantwortet
die Frage ausschließlich anhand der Fundstellen, mit Pfad:Zeile als Beleg. Die Antwort wird nur als Entwurf in das
Antwortfeld eingetragen. Abgelehnte Tokens fallen auf den zentralen Token und zuletzt auf anonymen Zugriff zurück.

### KI-Entwicklung (`modules/dev-studio.js`, `dev_workspace.py`)

Alle Endpunkte erfordern eine Admin-Sitzung. Git-Aufrufe erhalten den Token aus `X-GitHub-Token` nur als
HTTP-Header des jeweiligen Befehls; er wird nie gespeichert. Jede Sitzung (`sessionId`, 8–80 Zeichen
`[A-Za-z0-9_-]`) hat eine eigene Arbeitskopie unter `data/dev-workspaces/<sessionId>`.
Bei einem Git-Zugriffsfehler beim Klonen versucht die Oberfläche die verfügbaren Tokenquellen. Ein beim Klonen
erfolgreicher Token wird für diese Sitzung und diesen angemeldeten Mitarbeiter im Browser-Arbeitsspeicher weiterverwendet.
Pushes und Pull Requests werden bei Fehlern nicht automatisch mit einer anderen Identität wiederholt.

| Methode & Pfad | Body / Query | Zweck |
|---|---|---|
| `GET /api/dev/capabilities` | – | `{"checksEnabled":bool,"maxEdits":60,"runtimeEnabled":bool,"browserAvailable":bool,"liveAvailable":bool,"clientVersion":"20261206i"}` – `clientVersion` ist die aktuelle Version von `modules/dev-studio.js` in `app.html` (Erkennung veralteter Tabs) |
| `GET /api/dev/sessions?projectId=` | – | Gespeicherte Sitzungen (Zusammenfassungen, neueste zuerst) |
| `GET /api/dev/session?projectId=&sessionId=` | – | Vollständige Sitzung |
| `POST /api/dev/session` | `{projectId, session}` | Sitzung speichern (max. 8 MB, `data/dev-sessions/`); `session.revision` muss dem Server entsprechen (neu/Altbestand: `0`), Antwort enthält die nächste `revision`, sonst HTTP 409 |
| `POST /api/dev/lease` | `{sessionId, action, leaseId}` | Lauf reservieren (`acquire`), verlängern (`renew`) oder freigeben (`release`); andere Browser-/Gerätesitzungen erhalten HTTP 409 |
| `DELETE /api/dev/session?projectId=&sessionId=` | – | Sitzung und Arbeitskopie löschen (gepushte Branches bleiben) |
| `GET /api/dev/status?sessionId=` | – | Branch, HEAD, Änderungsstatus und Dateibaum der Arbeitskopie |
| `POST /api/dev/workspace` | `{sessionId, projectId, owner, repo, baseBranch?, workBranch?}` | Klonen bzw. wiederverwenden; fehlt der Klon, aber der Arbeits-Branch existiert remote, wird er daraus wiederhergestellt (`action`: `cloned`/`reused`/`resumed`) |
| `POST /api/dev/branch` | `{sessionId, workBranch}` | Arbeits-Branch anlegen/auschecken (muss sich vom Basis-Branch unterscheiden) |
| `POST /api/dev/files` | `{sessionId, paths[], maxChars}` | Dateien für den KI-Kontext lesen (max. 30, Secrets maskiert, Secret-Dateien übersprungen) |
| `POST /api/dev/search` | `{sessionId, terms[], maxBytes}` | Codesuche in der Arbeitskopie (wie `repo-search`) |
| `POST /api/dev/apply` | `{sessionId, edits[]}` | Änderungen anwenden, Antwort mit Diff, `results[].mode` (`exact`, `whitespace`, `indentation`, `fuzzy`, `created`, …) und `syntax[]` (`{path, line, message, excerpt}` für neu entstandene Syntaxfehler in .py/.json/.js); 422 mit `results[]`, wenn eine Änderung nicht passt (dann wird nichts geschrieben; der Fehler nennt die ähnlichste Stelle) |
| `POST /api/dev/diff` / `POST /api/dev/revert` | `{sessionId}` | Diff der Arbeitskopie / nicht committete Änderungen verwerfen |
| `POST /api/dev/syntax` | `{sessionId}` | Syntaxprüfung aller Änderungen der Arbeitskopie gegenüber `HEAD` (.py/.json/.js, nur Parser): `{files[], syntax[]}` |
| `GET /api/dev/copilot/status` | – | GitHub Copilot verfügbar? `{available, login, models[{id,name}], reason, agents[{name,displayName,description,primary[],subagent[],browser,source[]}]}` (Copilot SDK + `gh auth token` des Servers; `agents` = spezialisierte Agents aus `copilot_agents/*.agent.md`) |
| `POST /api/dev/copilot/run` | `{sessionId, prompt, model?, allowShell?, browser?, mode?, followUp?, role?, agents?}` | Copilot-Agent in der Arbeitskopie starten bzw. mit `followUp` die bestehende Copilot-Sitzung (gleicher `mode`) fortsetzen; Shell und lokale Server nur bei `allowShell` und `PROJECT_DASHBOARD_DEV_CHECKS=1`; `browser` (Standard an, nur mit Shell und Playwright) registriert das Werkzeug `browser_check`; `mode: "verify"` sperrt Schreiben in der Arbeitskopie (aktive Prüfung); jeder Lauf erhält ein eigenes Scratch-Verzeichnis unter `data/dev-scratch/`, das beim Beenden gelöscht wird. `role` (`implement`/`fix`; bei `verify` immer `verify`) wählt den führenden Agenten (Implementer/Debugger/Reviewer), ein Folgeauftrag mit anderer Rolle wechselt ihn in derselben Sitzung; `agents: false` nutzt den Standard-Agenten. Antwort `{status, seq, mode, shell, browser, role, agents}`; 409, wenn bereits ein Lauf aktiv ist |
| `GET /api/dev/copilot/job?sessionId=&since=` | – | Laufstatus (`starting`/`running`/`idle`/`error`/`aborted`), neue Ereignisse (`prompt`, `intent`, `reasoning`, `tool`, `tool-result`, `permission`, `message`, `agent` (führender Agent, Start/Ende/Fehler von Subagents mit `phase`, `agent`), `error`, `done`; Werkzeug-Ereignisse mit `id`, `action` (`read`/`search`/`edit`/`create`/`delete`/`shell`/`todo`/`browser`/`agent`/`other`), `target`, Ergebnis mit `diff`, `edits`, `output`, bei `browser` Screenshot `image` als Data-URL), laufende Nachricht (`live`), laufender Gedankengang (`reasoning`), aktuelles Vorhaben (`intent`), Live-Ausgabe laufender Befehle (`running`), bearbeitete Dateien, Token-Verbrauch, Modell, `role` und führender Agent (`agent`); bildet die KI-Live-Ausgabe im Stil von Copilot Chat |
| `POST /api/dev/copilot/abort` / `POST /api/dev/copilot/close` | `{sessionId}` | Laufenden Copilot-Auftrag abbrechen / Copilot-Sitzung beenden |
| `POST /api/dev/check` | `{sessionId, command}` | Prüfbefehl per `bash -c` (Timeout 300 s); nur mit `PROJECT_DASHBOARD_DEV_CHECKS=1`, sonst 403 |
| `POST /api/dev/commit` | `{sessionId, message, authorName?, push?}` | Commit im Arbeits-Branch (optional direkt pushen) |
| `POST /api/dev/push` | `{sessionId}` | `HEAD` nach `refs/heads/<workBranch>` pushen (kein Force-Push) |
| `POST /api/dev/pull-request` | `{sessionId, title, body}` | Pull Request `workBranch → baseBranch`; existiert schon einer, wird er zurückgegeben |
| `POST /api/dev/run` | `{sessionId, taskId, projectId, title, kind, status, percent, label, elapsedSeconds, branch, repo, steps[], logs[], live}` bzw. `{sessionId, finished:true}` | Live-Prozessstatus melden (alle 2,5 s während eines Laufs; Einträge verfallen nach 120 s ohne Aktualisierung) |
| `GET /api/dev/runs` | – | Laufende Entwicklungen für das Dashboard; für alle angemeldeten Rollen |
| `POST /api/dev/runtime/start` | `{sessionId, startCommand, installCommand?, readyPath?, setupCommand?, env?, setupScript?, resetSetup?}` | Anwendung isoliert starten (`$PORT`, Host 127.0.0.1, Umgebung ohne Secrets; max. 3 gleichzeitig, Leerlauf-Stopp 30 min). Vor dem Start wird die Instanz vorbereitet (Zustand `preparing`): fehlende `.env` aus `.env.example` (Platzhalter-Secrets → Zufallswerte), Testvariablen `env` (Objekt oder `KEY=VALUE`-Zeilen), `setupCommand` und `setupScript` (`{language: python|node|bash, content}`) legen Schema, Testdaten und Test-Logins an – einmal je Konfiguration, erneut mit `resetSetup: true`. Erzeugte Dateien werden über `.git/info/exclude` vom Commit ausgenommen; Status liefert `setupState` (`none`/`running`/`done`/`skipped`/`failed`), `setupMs`, `envFile` |
| `GET /api/dev/runtime?sessionId=&since=` | – | Status (`installing`/`starting`/`running`/`failed`/`stopped`), `phase` (zusätzlich `responding`: Port offen, erste Antwort steht aus), Port, `readyStatus`/`readyMs` (HTTP-Status und Dauer bis zur ersten Antwort), Fehler und neue Logzeilen |
| `POST /api/dev/runtime/request` | `{sessionId, method, path, headers?, body?, timeout?}` (Sekunden, Standard 45, max. 60) | HTTP-Anfrage nur an den isolierten Server (relativer Pfad, keine Weiterleitungen); Antwort mit Status, Headern, Body (gekürzt, Secrets maskiert), Dauer |
| `GET /api/dev/testdata?sessionId=&samples=` | – | Testdatenbank der Sitzung: Konfiguration (`target`, `engine` `sqlite`/`command`, `command`), Datensätze, gefundene SQLite-Dateien, Schema (Tabellen, Spalten, Fremdschlüssel, Zeilen); `samples=1` mit Beispielzeilen |
| `POST /api/dev/testdata/upload?sessionId=&name=&mode=&table=` | Dateiinhalt (binär, max. 50 MB) | Testdatensatz hochladen: SQLite bzw. SQL-Dump mit Schema (`mode` `replace` = vollständige Datenbank, Seeds entfallen; `merge` = ergänzen), JSON, CSV (`table`) |
| `POST /api/dev/testdata/script` | `{sessionId, name, content, language?, description?}` | Generator-Skript speichern (erhält `$TESTDB_PATH`) |
| `POST /api/dev/testdata/try` | `{sessionId, content, language?, target?}` | Generator auf einer Kopie der Testdatenbank erproben: Exit-Code, Ausgabe, Tabellen mit hinzugefügten Zeilen (nur mit `PROJECT_DASHBOARD_DEV_CHECKS=1`) |
| `POST /api/dev/testdata/config` | `{sessionId, target?, engine?, command?}` | Zieldatenbank bzw. Import-Befehl festlegen |
| `POST /api/dev/testdata/remove` | `{sessionId, id}` | Testdatensatz entfernen |
| `POST /api/dev/testdata/delete-objects` | `{sessionId, target, objects: [{type: "table" \| "view", name}]}` | Ausgewählte Tabellen und Views der konfigurierten SQLite-Testdatenbank transaktional löschen. Der Prüfserver muss gestoppt sein; der Zielpfad und alle Objekte werden erneut geprüft. Tabellen werden mit ihren Zeilen, Indizes und Triggern entfernt. Gespeicherte Importe und Vorbereitungsskripte bleiben erhalten. |
| `POST /api/dev/testdata/convert` | `{sessionId, id}` | JSON-Datensatz in eine vollständige SQLite-Datenbank umwandeln (ersetzt den JSON-Datensatz, `mode` `replace`). Basis ist die Projekt-Datenbank (Zielpfad bzw. größte gefundene Datei); Schlüssel, die zu Tabellen oder Einträgen der Schlüssel-Wert-Tabelle passen (`projects` → `pd_projects`), werden dort übernommen, alle übrigen werden neue Tabellen (Typen, Primärschlüssel, Untertabellen mit Fremdschlüssel für verschachtelte Listen, Fremdschlüssel für `*Id`-Spalten). Export-Hüllen wie `{"exportedAt", "data": {…}}` werden entpackt. Antwort mit `dataset` und `report` (`strategy` `app`/`generic`/`mixed`, `tables`, `kv`, `kept`, `summary`) |
| `GET /api/dev/testdata/probe?sessionId=` | – | Erzeugt Anfragen an den Prüfserver und beobachtet dabei seine Datenbankzugriffe; Antwort `db` mit `target`, `files`, `remotes`, `systems`, `outside`, `verdict` (`connected`/`other`/`outside`/`remote`/`unconfirmed`/`none`). Dasselbe Objekt liefert `GET /api/dev/runtime` als `db`, `GET /api/dev/testdata` zusätzlich `connection` (konfigurierte URLs ohne Passwort, Fundstellen im Code) |
| `GET /api/dev/testdata/dataset?sessionId=&id=` | – | Inhalt eines Text-Datensatzes (Generator, SQL, JSON, CSV) |
| `GET /api/dev/testdata/export?sessionId=` | – | Aktuelle Testdatenbank als SQLite-Datei herunterladen |
| `GET /api/dev/testdata/download?sessionId=&id=` | – | Gespeicherten Testdatensatz herunterladen (z. B. die aus JSON erstellte Datenbank) |
| `POST /api/dev/runtime/stop` | `{sessionId}` | Prüfserver mit seinem gesamten Prozessbaum stoppen (auch abgelöste Dienste und Prozesse, die den Port noch halten); Antwort `{state, port, portFree, leftoverProcesses}` |
| `POST /api/dev/browser/run` | `{sessionId, steps[], slowMo?, name?}` | Browser-Szenario im Live-Browser der Sitzung ausführen (startet ihn bei Bedarf, sichtbar in der Live-Ansicht); Aktionen `goto`, `click`, `fill`, `press`, `select`, `check`, `waitFor`, `expectText`, `expectVisible`, `expectHidden`, `expectUrl`, `wait` |
| `GET /api/dev/browser?sessionId=&frame=` | – | Stand des Szenarios: Schritte mit Status/Fehler, Konsole, JavaScript- und Netzwerkfehler seit Start; mit `frame=1` aktueller Screenshot und Screenshots fehlgeschlagener Schritte |
| `POST /api/dev/browser/stop` | `{sessionId}` | Szenario abbrechen |
| `POST /api/dev/live/start` | `{sessionId, path?, viewport?}` | Interaktiven Live-Browser auf dem laufenden Prüfserver öffnen (`viewport`: `desktop`, `laptop`, `tablet`, `mobile`; max. 2 gleichzeitig, Leerlauf-Stopp 10 min); läuft er bereits, wird `path` geöffnet |
| `GET /api/dev/live?sessionId=&sinceFrame=&sinceConsole=&sinceNetwork=` | – | Zustand, `phase` (`launching`/`loading`/`ready`/`error`), `pageStatus`, `loadError`, `loadMs`, `navTimeout`, URL, Titel, Ansicht, Screencast-Bild (JPEG, nur wenn neu), neue Konsolen- und geänderte Netzwerkeinträge sowie `runtime` (Kurzstatus des Prüfservers) |
| `POST /api/dev/live/input` | `{sessionId, events[]}` | Eingaben weiterreichen: `down`/`up`/`move` (`x`, `y`, `button`, `clickCount`, `modifiers`), `wheel` (`dx`, `dy`), `key` (`key`, `modifiers`), `text` (`text`) |
| `POST /api/dev/live/command` | `{sessionId, command, args?}` | `goto` (`target`: Pfad der App), `back`, `forward`, `reload` (warten bis 60 s auf die Antwort des Prüfservers), `viewport`, `inspect` (`x`, `y`, `full`), `select` (`selector`), `unhighlight`, `style` (`selector`, `property`, `value`), `evaluate` (`expression`), `network-body` (`id`), `storage`, `element-shot` (`selector`), `clear-console` |
| `POST /api/dev/live/stop` | `{sessionId}` | Live-Browser beenden (auch beim Stoppen des Prüfservers) |
| `POST /api/ai/dev-generate` | `{devPrompt, model?, maxTokens?, contextTokens?, temperature?}` | Ollama-Proxy (Remote-/Tailscale-Betrieb) als NDJSON-Stream `{"type":"delta"|"done"|"error"}`; `num_ctx` 4096–131072 (Standard 32768), Ausgabe bis 16384 Tokens |

Änderungen (`edits[]`): `{"op":"replace","path","search","replace"}` ersetzt genau ein Vorkommen (Fallback:
zeilenweiser Vergleich ohne Rand-Leerraum bzw. Einrückung; leeres `search` legt eine neue Datei an),
`{"op":"write","path","content"}` schreibt eine Datei, `{"op":"delete","path"}` löscht sie. Pfade außerhalb des
Repositories, `.git/`, Abhängigkeitsordner, Symlinks und Secret-Dateien (`.env`, Schlüssel …) werden abgelehnt.

Die Oberfläche serialisiert und bündelt Sitzungsspeicherungen; eine Bestätigung gilt erst
für die letzte vorgemerkte Änderung. HTTP 409 stoppt weitere Speicherungen dieses lokalen
Sitzungsstands bis zum Neuladen. Das Öffnen einer Sitzung markiert fremde Planung oder
Prüfung nicht mehr allein wegen eines fehlenden lokalen Runners als fehlgeschlagen.

Für Entwicklungsläufe sendet jeder Tab seine flüchtige Kennung als `X-Dev-Client`.
`POST /api/dev/lease` reserviert ausschließlich die betreffende `sessionId` für
90 Sekunden; der Runner verlängert alle 20 Sekunden. Seine Folgeaufrufe tragen
zusätzlich `X-Dev-Lease: <leaseId>`. Andere Geräte/Tabs können reservierte Sitzungen
weder ändern noch löschen oder deren Laufzeitumgebung bedienen. Abgelaufene oder
ersetzte Laufkennungen werden abgewiesen; eine verspätete Freigabe beendet keinen
neueren Lauf. Bereits laufende HTTP-Operationen und noch aktive Copilot-Aufträge
verhindern eine fremde Übernahme. Andere `sessionId`s bleiben parallel nutzbar.
Die Reservierungen und Status-Caches gehören zum einzelnen Storage-Server-Prozess;
dies ist kein verteilter Multi-Worker-Lock. Bei Prozessneustart sind alte Laufkennungen
ungültig. Dauerhaft gespeichert wird die Sitzungsrevision, nicht die Reservierung.
Ohne aktiven Runner bleiben manuelle Speicherungen möglich, sofern keine fremde
Reservierung besteht; die Revisionsprüfung gilt unabhängig davon.

Im Browser läuft die KI über `LocalOllama.generate('/api/ai/dev-studio', {devPrompt, maxTokens, contextTokens})`
mit Live-Stream für alle Schnittstellen (lokales Ollama, Tailscale-Proxy, Claude, ChatGPT).

### GitHub-Commits in QuickTask

Im Dialog "Neue Aufgabe" laedt "Neue GitHub-Commits abrufen" alle Seiten der
Historien aller Repository-Branches bis zum Abrufzeitpunkt. Gemeinsame Commits
werden anhand ihrer SHA zusammengefasst; ihre Branches sind in der Vorschau
ueber einen Tooltip und eine einklappbare Anzahl einsehbar.
Fehler beim Laden der Branches oder einer Historie werden angezeigt; unvollstaendige
Ergebnisse werden nicht als vollstaendig ausgegeben. Bereits im Projekt
dokumentierte SHAs aus QuickTask oder AI Conf werden ausgelassen; nicht
ausgewaehlte Commits bleiben fuer einen spaeteren Abruf verfuegbar. Vor der
Uebersetzung zeigt eine Vorschau die Originalnachrichten, Autoren und Zeitpunkte.
Standardmaessig sind die neuesten 20 ausgewaehlt. Mit lokalem Zeitraum und
Anzahl kann die Auswahl neu gesetzt und danach einzeln angepasst werden; eine
leere Anzahl bedeutet alle Treffer. Erst die bestaetigte Auswahl wird uebersetzt.
Nach "Aufgabe entwerfen" durchlaufen die ausgewaehlten Commits dieselbe
thematische Gruppierung wie in AI Conf (geaenderte Codestellen, KI-Zuordnung,
Abgleich, Zusammenfassung und Labelvorschlaege). Jedes Thema, auch ein
einzelnes, wird als eigene neue Aufgabe vorbereitet. Titel und Beschreibung
stammen aus der KI-Zusammenfassung, bei einem nicht zusammengefassten
Einzelcommit aus dessen Uebersetzung; Branch-Namen werden nicht als Titel
verwendet. Thematische Aufgaben hinterlegen keine Branch-Zuordnung und werden
nicht an bestehende Branch-Aufgaben angehaengt, weil gemergte Feature-Branches
die Historie des Standard-Branches enthalten und damit nichts ueber das Thema
aussagen.

Direkt vorbelegte Commits ohne Themenzusammenfassung werden weiterhin als
Teilaufgaben einer gemeinsamen Aufgabe
vorbereitet, unabhaengig von Tag, Autor und Branch. Pro Commit wird der erste
zugehoerige Feature-Branch in der von GitHub gelieferten Reihenfolge verwendet;
bei Commits nur auf dem Standard-Branch wird dieser verwendet. Der erste
Feature-Branch der Auswahl bestimmt den Titel einer neuen Aufgabe. Branch-Zugehoerigkeit
belegt nicht, wo ein Commit urspruenglich erstellt wurde. Spaetere Importe
verwenden eine passende Aufgabe des Projekts und Repositorys wieder. Passen
mehrere Aufgaben, muss eine Zielaufgabe gewaehlt werden; Branch-Zuordnungen
anderer Aufgaben bleiben erhalten. Bestehende Aufgaben behalten Titel und Status,
alte Tagesaufgaben bleiben unveraendert. Ist der Standard-Branch im Projekt
nicht hinterlegt, wird er ueber GitHub ermittelt.
Im Arbeitsfluss sind die zugeordneten Commits an ihren jeweiligen Tagen sichtbar;
ein Commit belegt keine Arbeitsdauer. Ollama
uebersetzt die vollstaendige Nachricht unabhaengig von der Ausgangssprache,
auch aus dem Tuerkischen, nach Deutsch und Englisch. Neue Aufgaben werden als
erledigt angelegt; Commits werden erledigte Teilaufgaben.
Ohne Themenzusammenfassung nutzt der
Titelvorschlag ohne Feature-Branch bis zu zwei verschiedene deutsche
Commit-Titel und verweist gegebenenfalls auf weitere; jede Teilaufgabe muss die
zugehoerige vollstaendige SHA enthalten. Planung, Aufwand, Labels und
hochgeladene Dateien gelten fuer neu angelegte Aufgaben. Vor dem
Speichern muss jeder Commit einem zulaessigen Mitarbeiter zugeordnet werden.
Eine eindeutige Uebereinstimmung zwischen GitHub-Autorenlogin und
GitHub-Benutzername bzw. Profillink im Mitarbeiterprofil wird vorgeschlagen;
bei Commits ohne GitHub-Login wird ein eindeutig hinterlegter GitHub-Alias
exakt mit dem Commit-Autornamen verglichen. Automatisch hinterlegte
Mitarbeiternamen und Benutzernamen gelten dabei nicht als Commit-Aliase.
Commit-Autornamen sind frei waehlbar; Vorschlaege sollten daher geprueft werden.
Fehlende oder mehrdeutige Zuordnungen muessen manuell ausgewaehlt werden.
Im Mitarbeitermodus kann nur der angemeldete Mitarbeiter ausgewaehlt werden.
Die gemeinsame Aufgabe wird allen zugeordneten Autoren zugewiesen, jede
Commit-Teilaufgabe dem jeweils ausgewaehlten Mitarbeiter. Die Beschreibung
enthaelt beide Uebersetzungen und das
Original. Die ausgewaehlten SHAs werden erst beim Erstellen gespeichert.
Der Uebersetzungsverlauf zeigt Batch-Anfragen, einzelne Nachbearbeitungen und
den Fortschritt. Fehlende oder nicht eindeutig zuordenbare Ergebnisse werden
automatisch bis zu zweimal einzeln nachbearbeitet. Bleiben Fehler bestehen,
kann die Auswahl erneut gestartet werden; erfolgreiche Uebersetzungen werden
nicht erneut angefordert. KI-Ausgaben bitte pruefen.

### Erledigte Aufgaben aus GitHub (AI Conf)

Im operativen Assistenten ein mit GitHub verknuepftes Projekt auswaehlen und
"Erledigte Aufgaben aus GitHub" starten. Der Assistent laedt alle Seiten der
Commit-Historien aller Branches bis zum Abrufzeitpunkt und filtert
bereits dokumentierte SHAs aus. Nicht ausgewaehlte oder spaeter hinzugekommene
Commits bleiben dadurch auch bei aelterem Commit-Zeitpunkt verfuegbar. Private Repositories
verwenden den GitHub-Token des angemeldeten Mitarbeiters; der Token wird nicht
an die KI gesendet. Wie in QuickTask erscheint vor der Uebersetzung eine
Vorschau mit Auswahl nach lokalem Zeitraum, Anzahl und einzelnen Commits.
Standardmaessig sind die neuesten 20 ausgewaehlt.
Branch-Filter und Suche begrenzen die Anzeige und die Uebersetzung auf sichtbare
ausgewaehlte Commits; ausgeblendete Auswahlen bleiben fuer einen spaeteren
Filterwechsel erhalten. Dies gilt auch fuer QuickTask.

Ollama uebersetzt jede ausgewaehlte vollstaendige Commit-Nachricht, auch aus dem Tuerkischen,
ins Deutsche und Englische und formuliert jeweils einen kurzen Aufgabentitel.
Die Vorschau zeigt beide Sprachen und das Original; alle Uebersetzungen koennen
vor der Uebernahme korrigiert werden. KI-Ausgaben koennen inhaltlich falsch oder
unvollstaendig sein, besonders mit kleinen Modellen, und muessen geprueft werden.
Wie in QuickTask zeigt ein Fortschrittsbalken den Verlauf einschliesslich
automatischer Einzelversuche. Bleiben fehlende, leere oder nicht eindeutig
zuordenbare Uebersetzungen bestehen, werden die betroffenen SHAs und Fehler
angezeigt. Bei erneutem Versuch werden nur noch offene Commits angefordert.
Erfolgreiche Ergebnisse werden pro Benutzer, Projekt, Repository und SHA lokal
im Browser zwischengespeichert und auch nach Neuladen oder erneutem Oeffnen
wiederverwendet, solange die Commit-Nachricht unveraendert ist. Beim Loeschen
der Browserdaten geht dieser Zwischenspeicher verloren; Aufgaben werden erst
beim Speichern angelegt. Ist der Browserspeicher nicht verfuegbar, erscheint
eine Warnung und die Ergebnisse bleiben nur bis zum Neuladen im Arbeitsspeicher.
Erst nach Pruefung und Auswahl oeffnet sich der vorausgefuellte Dialog
"Neue Aufgabe". Die KI ordnet die ausgewaehlten Commits anhand ihrer Inhalte
themenbezogen zu, auch ueber Autoren, Tage und Branches hinweg. Vorher werden
die geaenderten Dateien jedes Commits geladen. Commits, die deutlich dieselben
Codestellen aendern (gleiche Dateien, Funktionen, CSS-Klassen und Bezeichner;
seltene Bezeichner zaehlen mehr als allgemeine Dateien), werden ohne KI zu
einem Thema zusammengefasst. Die Dateiliste geht zusaetzlich als Hinweis an die
KI. Ist sie fuer einen Commit nicht abrufbar, wird er nur anhand seiner
Nachricht zugeordnet. Massgeblich ist
dasselbe Feature, dieselbe Komponente oder dasselbe Arbeitspaket, nicht nur
exakt dieselbe Aenderung. Spaetere Batches koennen Commits auch einem bisher
einzelnen Commit-Thema zuordnen. Ein zweiter Abgleich fuehrt zusammengehoerige
Themen und Einzelcommits aus verschiedenen Batches zusammen. Themen, deren Titel
gemeinsame Fachbegriffe enthalten (etwa "Graph" und "Graphansicht"), werden
dafuer vorab ohne KI als Kandidaten markiert; die KI prueft diese Hinweise
anhand der Commit-Inhalte. Die KI erstellt
pro Thema einen zusammenfassenden Titel und eine Beschreibung auf Deutsch und
Englisch. Ist der Titel zu knapp (weniger als vier Woerter; Bindestrich-Komposita
wie "Kalender-Graph-Legende" zaehlen nach ihren Teilen) oder liefert die KI
mehrere Eintraege, wird einmal mit dem konkreten Ablehnungsgrund nachgefragt.
Bleibt der Titel danach knapp, wird er mit einem Hinweis uebernommen statt die
Gruppierung abzubrechen. Die Vorschau zeigt die vorgeschlagene Zuordnung; Themen koennen
abgewaehlt und Zusammenfassungen sowie Commit-Uebersetzungen bearbeitet werden.
Eine falsche Zuordnung kann durch eine andere Commit-Auswahl und erneute
Ausfuehrung korrigiert werden. Fuer Commits ohne eindeutiges Thema, etwa bei
fehlenden, widerspruechlichen oder unbekannten KI-Zuordnungen, entsteht jeweils
eine gekennzeichnete Einzelaufgabe mit den bereits uebersetzten Commit-Titeln
und -Nachrichten. Der Commit wird deren erledigte Teilaufgabe. Zusaetzliche
Zuordnungen ohne passenden Commit werden gemeldet und ignoriert. Anfragefehler
oder unvollstaendige Zusammenfassungen werden weiterhin angezeigt; erfolgreiche
Commit-Uebersetzungen bleiben fuer einen erneuten Versuch zwischengespeichert.

Die KI schlaegt pro Aufgabe anhand der Commit-Inhalte Labels vor, darunter
Frontend, Backend, UX und Datastructure sowie vorhandene Labels. Vorschlaege
koennen in der Vorschau und fuer jede Aufgabe im Speicherdialog angepasst
werden. Vorhandene Labels werden unabhaengig von Gross-/Kleinschreibung
wiederverwendet; ausgewaehlte fehlende Standardlabels werden beim Speichern
angelegt. Aufgaben speichern die Label-IDs. Wenn die Label-Speicherung
fehlschlaegt, werden keine Aufgaben angelegt und der Fehler wird angezeigt.

Pro ausgewaehltem Thema entsteht eine neue Aufgabe mit erledigten
Commit-Teilaufgaben (`completed: true`), `status: done` und `progress: 100`.
Auch bei gemeinsamen Branches werden bestehende Aufgaben nicht automatisch
erweitert. Die thematische Zuordnung bezieht sich auf die aktuelle Auswahl;
spaetere Importe erzeugen neue Aufgaben. Titel, Beschreibung und Teilaufgaben
sind vor dem Speichern bearbeitbar. Pro Commit ist ein Mitarbeiter zuzuordnen;
Vorschlaege funktionieren wie bei QuickTask. Jede Teilaufgabe enthaelt beide
Commit-Titel und die vollstaendige SHA. Die Beschreibung enthaelt die
Zusammenfassung, beide uebersetzten Nachrichten und das Original, SHA, Autor,
Zeitpunkt und GitHub-Link. Commits dokumentieren Aenderungen, nicht automatisch
erfolgreiche Tests oder Abnahmen. Bereits gespeicherte Aufgaben werden nicht
umuebersetzt.

`task.githubCommitImport` speichert `repository`, `taskBranches`, `multiDayCommits`,
`shas` und strukturierte `commits`; AI Conf speichert ausserdem den Abrufzeitpunkt
`until`. Thematische AI-Conf-Aufgaben hinterlegen keine Branch-Zielzuordnung,
die Branches einzelner Commits bleiben erhalten. Bei aelteren Importen bleiben
`dailyTaskDate` und `taskBranch` lesbar.
Beim Speichern entsteht pro ausgewaehltem Commit ein
mit der Aufgabe verknuepfter Kalendereintrag fuer den Arbeitsfluss. Datum und
Uhrzeit entsprechen dem GitHub-Committer-Zeitpunkt in der lokalen Zeitzone des
importierenden Browsers und bleiben danach unveraendert. Der Eintrag nennt den
GitHub-Autor und die gewaehlte Mitarbeiterzuordnung und dokumentiert keine
Arbeitsdauer. Im Mitarbeiterfilter erscheint er nur beim zugeordneten
Mitarbeiter. Es werden keine Termineinladungen erzeugt. Eintraege
werden mit der Aufgabe synchronisiert und beim Loeschen der Aufgabe entfernt.
Die Terminansicht und der ICS-Export enthalten keine Commit-Dokumentation.
Aufgaben erscheinen dort nur mit ihren separat gesetzten Terminen
(Zeitraum, Deadline, fester Termin oder umgehend).
Im Arbeitsfluss werden Commits ebenfalls pro Projekt und Commit-Tag gebuendelt
und nach Mitarbeiter gefiltert; die drei neuesten sind direkt sichtbar, weitere
aufklappbar. Die rueckwirkende Dokumentation erzeugt keinen kuenstlichen
Fortschrittsgewinn. Andere Aufgabenaktivitaeten bleiben separat sichtbar.
Kalenderfelder und Detailkarten im Arbeitsfluss zeigen das zugehoerige Projekt
auch fuer andere Aufgaben sichtbar an; nicht zugeordnete Aufgaben sind als
"Ohne Projekt" gekennzeichnet.
Das tatsaechliche Erstellungsdatum der Aufgabe bleibt erhalten. Die
Tagesaufgaben werden gemeinsam gespeichert; ein Speicherfehler wird im
Aufgabendialog angezeigt. Die Aufgaben- und Kalenderdaten sind separate
Speicherschluessel und daher keine gemeinsame Datenbanktransaktion.
Fruehere Importe ohne strukturierte Commit-Daten werden nicht nachgetragen.
Bestehende Import-Aufgaben werden nicht automatisch neu zugeordnet.
Bereits ueber diese Funktion importierte SHAs werden fuer dasselbe Projekt und
Repository beim Abruf und vor der Uebernahme ausgefiltert. Das ist kein
serverseitiger Eindeutigkeitsschutz gegen gleichzeitige Importe mehrerer Nutzer.

Regressionstests: `node --test scripts/test_quicktask_github_commits.js scripts/test_ai_conf_commits.js` und
`python3 -m unittest scripts.test_storage_concurrency.GitHubCommitQueryTest`.
Nach Serveraenderungen den Storage-Server neu starten.

### KI-Aufgaben aus Commits (Toolbar)

Angemeldete Mitarbeiter mit Aufgabenrecht und im Profil hinterlegtem
GitHub-Konto (Benutzername oder Profillink) sehen in der Kopfleiste den Button
"KI-Aufgaben aus Commits". Er oeffnet einen Assistenten fuer ein sichtbares
Projekt mit GitHub-Repository und nutzt denselben Ablauf wie "Erledigte Aufgaben
aus GitHub" (AI Conf): Abruf aller Branches, Ausfiltern dokumentierter SHAs,
Auswahl, KI-Uebersetzung, thematische Gruppierung mit Labelvorschlaegen und
Speichern ueber den vorausgefuellten Dialog "Neue Aufgabe".

Der Dialog zeigt oben eine kompakte Schrittleiste mit sechs Prozessschritten
(erledigt, laeuft, Eingabe noetig, Fehler), den Gesamtfortschritt mit dem
Fortschritt des laufenden Schritts und einen farbigen Hinweis: "Bitte warten"
waehrend automatischer Schritte, "Ihre Aktion" mit Sprung zum passenden Button,
wenn der Nutzer etwas tun muss, sowie Fehler mit Handlungsempfehlung. Dieser
Statusbereich bleibt beim Scrollen sichtbar. Das zeitgestempelte
Ablaufprotokoll ist eingeklappt und zeigt die letzte Meldung. Laufende
KI-Anfragen koennen gestoppt werden; erfolgreiche Uebersetzungen bleiben
zwischengespeichert. Wird der Dialog geschlossen, laeuft der Ablauf weiter und
der Button zeigt den Zustand an; ein nicht gespeicherter Entwurf kann ueber
den Button fortgesetzt werden. Im Mitarbeitermodus werden nur Commits
angeboten, die eindeutig dem angemeldeten Mitarbeiter zugeordnet sind
(GitHub-Login bzw. Commit-Alias); Admins und Management koennen diesen Filter
abwaehlen.

### Modellrouting

"Auswahl & Fallback" wird als JSON im zentralen Key `pd_ai_configuration`
gespeichert. Der Client wartet auf `DataLayer.ready`, bevor er die Modellauswahl
liest. Primaer- und Fallbackmodell werden pro Schnittstelle getrennt gespeichert;
alte Modellwerte werden fuer Ollama uebernommen. Ollama sendet das ausgewaehlte
Modell sowohl in `model` als auch in `promptConfig.model` an den Server.
Der Modus `fixed` erzwingt ausschliesslich das Primaermodell; die anderen Modi
duerfen das konfigurierte Fallback verwenden, wenn das Primaermodell fehlt oder
keine Textgenerierung unterstuetzt. Bei leerer Auswahl wird ein Modell aus der
aktuell geladenen Liste verwendet.

Ollama wird bei lokalem Dashboard direkt ueber Loopback angesprochen, bei
Remote-Zugriff ueber die konfigurierte Ollama-Instanz des Storage-Servers. Die
automatische Auswahl und die Modell-Selects schliessen reine Embedding-Modelle
aus (Ollama-Capabilities, bei aelteren Metadaten bekannte Embedding-Modellnamen).
Fuer Claude und ChatGPT laedt der Browser die Modellliste direkt vom jeweiligen
Anbieter mit dem API-Schluessel des angemeldeten Mitarbeiters. Claude-Seiten
werden vollstaendig abgerufen. Der Verbindungsstatus zeigt API- und
Netzwerkfehler an; die Modellabfrage bestaetigt keine erfolgreiche Generierung.
Die OpenAI-Modellliste enthaelt auch Modelle ohne Chat-Unterstuetzung, da die
Liste keine entsprechenden Faehigkeiten ausweist. Bei solchen Modellen zeigt die
Generierung den API-Fehler an. Fuer Claude ab 4.7 und Mythos sowie fuer OpenAI
GPT-5- und o-Modelle wird die nicht unterstuetzte Temperatureinstellung nicht
gesendet. Externe KI-Anbieter erhalten bei der Generierung
die jeweiligen Eingaben; sensible Inhalte vorher pruefen.
Ein alter Speicherwert `[object Object]` enthaelt keine rekonstruierbaren
Modellnamen: Auswahl nach dem Update einmal erneut waehlen und speichern.

Regressionstests: `node --test scripts/test_local_ollama.js scripts/test_ai_conf_commits.js`.
