# Changelog

Alle bedeutenden Änderungen an diesem Projekt werden in dieser Datei dokumentiert.

Das Format orientiert sich an [Keep a Changelog](https://keepachangelog.com/de/1.1.0/),
die Versionierung folgt [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

### Changed
- Wissensaufbau: Lange KI-Antworten werden nicht mehr abgeschnitten gespeichert. Erreicht eine Antwort das Ausgabelimit oder endet sie ohne die Blöcke ===STATUS=== und ===RÜCKFRAGEN===, bleiben alle vollständigen Zeilen erhalten. Die KI setzt die Antwort dann in weiteren Teilen genau an dieser Stelle fort. Dafür bekommt sie die bereits fertigen Abschnitte und das Ende der bisherigen Ausgabe, innerhalb des Kontextbudgets. Die Teile werden ohne wiederholte Zeilen zusammengefügt, bis die Antwort vollständig ist (höchstens 20 Teile). Nur wenn eine Fortsetzung keinen Fortschritt bringt, werden wie bisher nur vollständige Abschnitte übernommen. Beim Einmischen in ein bestehendes Dokument gelten nur Abschnitte als gesehen, die in allen Teilen vollständig mitgesendet wurden (`modules/projects.js`)
- KI-Aufgaben aus GitHub-Commits: Das Speichern der erzeugten Aufgaben ist rund fünfmal schneller (gemessen mit 5 Aufgaben und 2 neuen Labels: ca. 1,1 s → 0,2 s). Fehlende Labels werden jetzt gemeinsam angelegt und mit einer einzigen Serverbestätigung gespeichert statt nacheinander. Bisher löste jedes Label eine eigene Bestätigung und ein komplettes Neuzeichnen aus. Die GitHub-Matrix der Projektkarten wird zwischengespeichert, solange sich Commits und Tag nicht ändern, statt bei jeder Datenänderung die gesamte Commit-Historie neu zu berechnen (`modules/quicktask.js`, `modules/projects.js`)
- Wissensaufbau: Bereichsdokumente verlieren beim erneuten Bearbeiten keinen Inhalt mehr. Bisher wurde das vorhandene Dokument im KI-Auftrag in der Mitte gekürzt, und die KI-Antwort ersetzte anschließend die ganze Datei, sodass der gekürzte Teil verloren ging. Jetzt werden ganze Abschnitte mitgesendet (vorrangig "Offene Punkte"); was nicht ins Kontextbudget passt, erscheint nur als Überschrift. Die KI liefert nur neue oder geänderte Abschnitte, und diese werden in das bestehende Dokument eingemischt: Vollständig gesehene Abschnitte werden ersetzt, nur als Überschrift gesehene Abschnitte bekommen lediglich neue Zeilen, nicht erwähnte Abschnitte bleiben unverändert. Schrumpft ein Abschnitt auf weniger als die Hälfte, wird er ergänzt statt ersetzt. Erreicht eine Antwort das Ausgabelimit, werden ihre vollständigen Abschnitte übernommen und der Schritt bleibt "in Arbeit", statt abzubrechen. Für Claude und ChatGPT steigt das Ausgabelimit von 4096 auf 6000 Tokens. Der Ablauf zeigt, wie viel vom bisherigen Dokument mitgesendet wurde und wie viele Abschnitte aktualisiert, neu, ergänzt oder unverändert sind (`modules/projects.js`)
- Wissensaufbau: "Fortschritt speichern" bricht nicht mehr wegen einer fehlenden Serverbestätigung ab. Index-Dokument und Fortschritt werden in einem einzigen Projekt-Schreibvorgang gespeichert statt in zwei. Schreibvorgänge desselben Schlüssels laufen nacheinander, und Änderungen während einer laufenden Übertragung werden zu einem Folge-Schreibvorgang mit dem neuesten Stand zusammengefasst. Das Zeitlimit wächst mit der Datenmenge (45 s + 1 s je 50 KB). Bleibt die Bestätigung aus, prüft das Dashboard zuerst, ob der Server den Stand schon hat, und sendet sonst bis zu zweimal erneut (`DataLayer.confirmProjectSave`). Fehlermeldungen nennen jetzt den konkreten Grund (`data.js`, `modules/projects.js`)
- Wissensaufbau: Der Ablauf zeigt je Phase ein Protokoll mit Zeitstempeln: Auftragsgröße, erste KI-Ausgabe, Übertragungsgröße und Zeitlimit, Prüfungen und Wiederholungsversuche. Dauert eine Phase ungewöhnlich lange, erscheint ein Hinweis, was gerade passiert, etwa dass das Modell lädt oder das gesamte Projekt übertragen wird (`modules/projects.js`, `styles.css`)
- Projektwissen KI erzeugen: inkrementelle Aktualisierung — Chunk-Grenzen hängen nur noch vom stabilen Datenpfad ab (Commits per SHA, Aufgaben/Einträge per ID statt Listenindex), Dateigrößen werden nicht mehr übertragen und der Server-Zwischenstand nutzt kompakte Hash-Schlüssel. Ein neuer Commit oder eine neue Datei erzeugt dadurch nur noch die betroffenen Abschnitte neu; alle unveränderten Abschnitte werden ohne KI-Aufruf wiederverwendet (Protokoll zeigt neu/wiederverwendet). Bestehende Zwischenstände werden beim ersten Lauf einmalig neu aufgebaut (`modules/projects.js`)
- Projektkarte: das Aktionsmenü (…) sitzt jetzt im Projektkopf rechts neben Titel und Kennzahlen, mit deckendem Menühintergrund (`modules/projects.js`, `styles.css`)
- Projektkarte: "Projektdetails" im Stil von Projektwissen und Hosting — standardmäßig eingeklappt, Kopfzeile mit Status, Fortschritt und Aufgaben (überfällige rot), Reiter Übersicht, Ablauf & Fortschritt, Aufgaben, GitHub (inkl. letzter Commits), Blocker und Meeting; die doppelte Projektwissen-Kennzahlenkachel entfällt (`modules/projects.js`, `styles.css`)
- Projektkarten (Projektseite und Dashboard): der Aufklapp-Button "Weitere Informationen anzeigen" entfällt, alle Kartenbereiche inklusive "Projektdetails" werden immer angezeigt; Projektwissen und Hosting & Live-Status bleiben einzeln aufklappbar (`modules/projects.js`, `modules/dashboard.js`, `styles.css`)
- Projektkarte: Bereich "Hosting & Live-Status" im Stil des Projektwissens — Kopfzeile mit Erreichbarkeit, SSL-Restlaufzeit und Terminen, Reiter (Übersicht, Live-Status, Server, Domain & DNS, SSL / TLS, Vertrag, Termine, Bearbeiten) mit Übersichtskacheln und Schnelllinks; Projektwissen und Hosting stehen gemeinsam oben in der Karte (die bisherige KI-Kurzinfo und der "Verwalten"-Link entfallen). Im Dashboard bleiben die Hosting-Reiter lesbar, der Bearbeiten-Reiter entfällt. URL-Eingabefelder übernehmen jetzt das einheitliche Eingabe-Design (`modules/projects.js`, `modules/dashboard.js`, `styles.css`, `theme-override.css`)
- Dashboard-Projektübersicht: Bereich "Projektwissen" wird direkt unter dem Kartenkopf angezeigt und ist dort wie auf der Projektseite bedienbar (Dateien, Links, Notizen, Schmierzettel, Sensible Daten, .env); der Reiter "KI-Wissen" zum Bearbeiten des KI-Projektwissens erscheint nur für Administratoren. "Verwalten" in der Karte springt zum Projektwissen statt einen Lesedialog zu öffnen (`modules/dashboard.js`, `modules/projects.js`)
- Projektkarte: Bereich "Projektwissen" neu gegliedert — kompakte Kopfzeile mit Kennzahlen, Reiter (Übersicht, Dateien, Links, Notizen, Schmierzettel, Sensible Daten, .env, KI-Wissen) statt einer langen Kartenliste, Übersichtskacheln mit Kurzstatus, einheitliche Einträge mit Icon-Aktionen, Datei-Dropzone mit Speicherbalken, Formulare unterhalb der Listen und ein gegliederter KI-Bereich (Wissensdatei, Verbindung, einklappbarer Datenschutz-/Kontext-Hinweis); zuletzt gewählter Reiter bleibt pro Projekt erhalten (`modules/projects.js`, `styles.css`)

### Added
- Wissensaufbau: neuer "Verbesserungsdurchlauf" (Button im Fortschritt-Panel) läuft alle 10 Bereiche erneut durch. Rückfragen halten ihn nicht an. Pro Bereich schließt er Lücken: Grundlage sind Pflichtpunkte ohne eigenen Abschnitt und die Einträge unter "Offene Punkte". Bisher ungenutzte Quellen werden bevorzugt, und die KI bekommt die Gliederung der anderen Bereichsdokumente, um unter "## Querverweise" auf passende Abschnitte zu verweisen und Widersprüche als offene Punkte festzuhalten. Antworten werden verlustfrei eingemischt. Für einzelne Bereiche gibt es dasselbe über "Lücken schließen & verknüpfen". Anzahl und Zeitpunkt der Durchläufe werden gespeichert und im Index-Dokument angezeigt; der Ablauf zeigt die neue Phase "Lücken & Querverweise prüfen" (`modules/projects.js`)
- Wissensaufbau: vorhandenes Wissen wird automatisch den 10 Bereichen zugeordnet — Quellen sind Rohprojektwissen (abschnittsweise), KI-Dokumente und Textanhänge, Notizen/Schmierzettel, App-Daten (Projekt, Team, Aufgaben, Termine, Releases, Hosting, Links, Meeting-Konzept/-Plan/-Protokoll, Blocker, GitHub-Commits, .env-Schlüsselnamen) sowie das GitHub-Repository (Dateibaum und Wissensdateien wie AGENTS.md, CLAUDE.md, copilot-instructions, README, Manifeste, CI-Workflows, `.env.example` nur mit Schlüsselnamen). Neuer Button "Vorhandenes Wissen zuordnen" bearbeitet alle offenen Bereiche nacheinander; die je Bereich genutzten Quellen werden angezeigt und im Index-Dokument aufgeführt (`modules/projects.js`, `styles.css`)
- KI-Projektwissen-Editor: neuer Modus "Wissensaufbau" — die KI arbeitet das Projektwissen in 10 Bereichen (Projektziel, Architektur, Code-Struktur, Datenmodell, Schnittstellen, Setup, Deployment, Tests, Roadmap, Arbeitsanleitung für KI-Agenten) Schritt für Schritt auf, legt je Bereich ein KI-Dokument `Wissensbasis-NN-….md` sowie einen Index `Wissensbasis-00-Index.md` an, stellt bei fehlenden Informationen Rückfragen an den Nutzer und fährt optional automatisch mit dem nächsten Bereich fort. Fortschritt, Antworten und Verlauf werden unter `aiKnowledge.buildout` im Projekt gespeichert, sodass der Modus beim nächsten Öffnen dort weitermacht; Einstieg auch über "Wissensaufbau (x/10)" im Reiter KI-Wissen (`modules/projects.js`, `styles.css`)
- KI-Projektwissen-Editor: neue "KI-Werkbank" — Kontextdateien auswaehlen (textbasierte Anhaenge, KI-Dokumente, Notizen, Schmierzettel, Links sowie lokale Dateien nur fuer die Sitzung; Sensible Daten und .env werden nie uebertragen), freie Auftraege mit Vorlagen auf Editorinhalt, Markierung oder vorheriger KI-Antwort ausfuehren, Antworten versioniert weiterbearbeiten (Weiter bearbeiten, Zurueck/Vor) und direkt ablegen als KI-Dokument, Dateianhang, Notiz, Schmierzettel, Links (URLs), .env (KEY=VALUE-Zusammenfuehrung), Sensible Daten oder im Editor; "Erkenntnisse einsortieren" laesst die KI Inhalte den Ablagen zuordnen, die vor dem Speichern geprueft und ausgewaehlt werden (Secrets standardmaessig abgewaehlt). Dialogantworten lassen sich in die Werkbank uebernehmen (`modules/projects.js`)
- Projekte-Seite: Schalter "Auf Dashboard anzeigen" je Projektkarte legt fest, welche Projekte in der Dashboard-Projektübersicht erscheinen (Feld `showOnDashboard`, standardmäßig sichtbar; nur mit Bearbeitungsrecht änderbar)
- Toolbar-Button "KI-Aufgaben aus Commits" fuer angemeldete Mitarbeiter mit hinterlegtem GitHub-Konto: Popup-Assistent erstellt per KI erledigte Aufgaben aus neuen Commits eines Projekt-Repositorys und zeigt alle sechs Prozessschritte in einer kompakten Schrittleiste mit Gesamt- und Schrittfortschritt, einem eindeutigen Hinweis "Bitte warten" bzw. "Ihre Aktion" (inkl. Sprung zum Button) und einklappbarem, zeitgestempeltem Ablaufprotokoll; KI-Arbeit ist stoppbar, Mitarbeiter sehen nur eigene Commits (`modules/commit-ai.js`)
- Commit-Auswahl (Toolbar-Assistent, AI Conf, QuickTask): einzeilige Commit-Zeilen ohne doppelte Nachricht (Beschreibung einklappbar), hervorgehobene Auswahl, Suche und Branch-Filter oben, Zeitraum/Anzahl einklappbar, feste Aktionsleiste mit Zaehler im Uebersetzen-Button
- Admin-Header: Button "Version / Update" zeigt Version, Commit, Branch, Repository, Datenbank und Serverstart und aktualisiert das Dashboard aus dem GitHub-Repo (`/api/system/version`, `/api/system/update/check|apply`): nur Admins, nur Fast-Forward, DB-Backup und Syntaxpruefung vorab sowie Server-Neustart. Konfiguration ueber `PROJECT_DASHBOARD_UPDATE_REMOTE`/`PROJECT_DASHBOARD_UPDATE_BRANCH` (Standard `origin`/`main`)
- GitHub-Commit-Dokumentation (QuickTask "Neue GitHub-Commits abrufen" und AI-Conf "Erledigte Aufgaben aus GitHub"): Tagesaufgaben werden jetzt pro Mitarbeiter und Tag erstellt und automatisch dem jeweiligen Commit-Autor zugewiesen (Vorschlag ueber GitHub-Login bzw. hinterlegte Aliase); beim Aendern einer Commit-Zuordnung werden die Aufgabenentwuerfe live pro Mitarbeiter neu gruppiert (Titel, Beschreibung, Teilaufgaben und Anhaenge je Mitarbeiter)
- Projekte-Seite: Repository-Verwaltung als zentrale Stelle fuer alle Projekt-Repositories — Uebersicht aller verknuepften Repos (Account, Sichtbarkeit, Commit-Cache, letzter Commit/Sync), Einzel-Sync je Repository und "Alle Repositories synchronisieren" (sequentiell, fehlertolerant)
- Zentraler GitHub-Token (`pd_github_central_token_v1`, serverseitig im KV-Store): Fallback fuer alle Commit- und Repository-Abrufe, damit Commits aus Repositories unterschiedlicher GitHub-Accounts (auch private) ueber einen gemeinsamen Contributor-Account (z. B. r3vm4y) abrufbar sind
- Team-Kalender: Terminbestaetigung (RSVP) mit Zusagen/Vielleicht/Absagen je Teilnehmer, Bestaetigungsuebersicht pro Termin und Panel "Offene Termineinladungen" mit Schnellantwort
- Team-Kalender: Teilnehmer-Checklisten-Auswahl im Termin-Editor mit Schnellaktionen (Projektteam uebernehmen, Alle auswaehlen, Auswahl leeren)
- Team-Kalender: Neue Terminarten "Schulung" und "Sonstiges", klickbare Typ-Legende mit Monatszaehlern zum Ein-/Ausblenden einzelner Terminarten, "Heute"-Button
- Team-Kalender: Organisatoren koennen Erinnerungen an Teilnehmer mit ausstehender Antwort senden; Benachrichtigungen bei Einladung und Antwort
- Sprint Management Page (sprint.html) mit Sprint-Erstellung, Backlog-Anzeige und Retrospective-Feld
- Public API Referenz in `API.md` — alle `window.DataLayer`-Funktionen dokumentiert

### Fixed
- KI-Uebersetzung der GitHub-Commits bricht nicht mehr komplett ab, wenn ein Uebersetzungs-Batch unvollstaendig oder mit falscher SHA antwortet — fehlende Commits werden automatisch einzeln nachuebersetzt
- QuickTask "Neue GitHub-Commits abrufen" und AI-Conf-Commit-Import: Bei ungueltigem/abgelaufenem GitHub-Token wird jetzt automatisch auf den zentralen Token und zuletzt auf einen unauthentifizierten Abruf (oeffentliche Repositories) zurueckgefallen statt mit 401 abzubrechen; fehlende Dashboard-Anmeldung wird klar gemeldet
- Batch 3b: Leichte Fallback-Struktur für die Sprint-Seite implementiert

### Improved
- Team-Kalender: Professionellere Termindarstellung mit Typ-Icons, Ganztagskennzeichnung und Bestaetigungsindikator direkt in der Monatsansicht
- Team-Kalender: iCal-Export mit Uhrzeiten, Ort, Beschreibung, Teilnehmern und korrektem Escaping; exportiert die aktuell gefilterte Ansicht
- Konsistente CSS-Klassen (`.stat-card`, `.progress-bar-fill`, `.badge`) über alle Seiten hinweg
- Kompakte Dateistruktur — max. ~200 Zeilen pro Datei

---

## [1.0.0] — 2026-07-30

### Added
- Projekt-Dashboard Kernanwendung mit lokalem localStorage-Backend
- Kanban Board mit Drag & Drop Spalten (Backlog → To Do → In Progress → Review → Done)
- Team-Kalender mit Ereignisverwaltung
- Analytics-Dashboard mit Fortschrittsbalken und Statistiken
- Mitarbeiterverwaltung (CRUD)
- Label-System für Tasks
- QuickTask — Schnellaufgaben-Erstellung
- Sprint-Timeline auf der Timeline-Seite
- Release-Management (CRUD)
- Daily Standup-Module mit Eintragsverwaltung
- Dokumentenverwaltung und Vorlagen-System
- Benachrichtigungen mit Lese-Status
- Sharing & Freigabe-Funktionen
- Integrationen-Dashboard
- Gesundheits-Check für das System
- Export/Import als JSON-Dateien
- Dark/Light Theme Toggle (localStorage-gespeichert)
- Responsive Sidebar mit Mobile-Menü
- Event Bus (pub/sub) für Datenänderungen
