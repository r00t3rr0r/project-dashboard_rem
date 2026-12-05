# KI-Entwicklung: Scroll-Position und Bereich nach Seiten-Reload wiederherstellen

- Projekt: Projekt-Dashboard
- Repository: r00t3rr0r/project-dashboard_rem
- Branch: `ki/20261205-scroll-position-und-bereich-nach-seiten-9xb6h` (Basis: `main`)
- Gestartet: 2026-12-05T14:37:17.146Z
- KI-Schnittstelle: ChatGPT · Modell gpt-4.1
- Beauftragt von: Dieter

## Auftrag

Wenn ich auf der Projektseite in einem Projekt Wissen oder anderen Bereich eines Projekts arbeite und die Seite sich erneuert, muss ich immer wieder zu dem Projekt herunter scrollen und mein Abteil finden. Bitte ändere das damit nach Seiten Reload man immer wieder an der gleichen Stelle landet, an der man vorher war.

## Analyse

Nach einem Seiten-Reload (z.B. F5) soll die Projektseite den Nutzer automatisch wieder an die vorherige Scroll-Position oder in den zuletzt bearbeiteten Bereich bringen, sodass kein erneutes Suchen und Scrollen nötig ist. Dies betrifft insbesondere die Navigation innerhalb von Projektbereichen wie Wissen oder andere Sektionen. Die Lösung muss im Vanilla-JS-Stack umgesetzt werden und darf keine externen Frameworks nutzen.

## Vorgehen

Nach einem Seiten-Reload soll der Nutzer automatisch an die vorherige Scroll-Position und in den zuletzt bearbeiteten Bereich eines Projekts (z.B. Wissen) zurückgeführt werden. Dazu wird beim Navigieren und Scrollen die aktuelle Position und der aktive Bereich pro Projekt und Bereich in localStorage gespeichert. Beim erneuten Laden der Seite wird diese Information ausgelesen und nach vollständigem Rendern die Ansicht entsprechend wiederhergestellt. Die Lösung funktioniert ohne externe Frameworks und ist robust gegenüber dynamisch nachgeladenen Inhalten.

## Ziele

- Nach Seiten-Reload landet der Nutzer automatisch an der zuletzt bearbeiteten Stelle eines Projekts
- Scroll-Position und aktiver Bereich/Tab werden pro Projekt und Bereich gespeichert und wiederhergestellt
- Lösung funktioniert für alle relevanten Projektbereiche (z.B. Wissen, Aufgaben)
- Keine Beeinträchtigung anderer Navigations- oder Speicherfunktionen

## Annahmen

- Scroll-Position und Bereich werden pro Projekt und Bereich (z.B. Wissen) separat gespeichert
- Die Anwendung ist eine SPA und lädt Inhalte ggf. dynamisch nach
- localStorage steht zur Verfügung
- Die bestehenden Module können um Vanilla-JS-Logik erweitert werden

## Risiken

- Dynamisch nachgeladene Inhalte verzögern das Setzen der Scroll-Position –> Mit setTimeout/MutationObserver abfangen
- localStorage ist voll oder nicht verfügbar –> Fehlerbehandlung und Fallbacks einbauen
- Seitenstruktur ändert sich, IDs oder Bereiche werden nicht gefunden –> Defensive Checks und Logging

## Umsetzungsschritte

| # | Schritt | Typ | Status | Commit |
|---|---|---|---|---|
| 1 | Hilfsfunktionen zum Speichern/Laden der Scroll-Position und Bereichsauswahl implementieren | feature | erledigt | `406bba4` |
| 2 | Scroll-Position und Bereichsauswahl beim Navigieren und Scrollen speichern | feature | erledigt | `b0c1398` |
| 3 | Scroll-Position und Bereichsauswahl nach Seiten-Reload wiederherstellen | feature | erledigt | `56bd6df` |
| 4 | Integration und Initialisierung im App-Router sicherstellen | feature | erledigt | `3a5cc9a` |
| 5 | Qualitätssicherung: Manuelle und automatisierte Tests für Scroll-Position-Feature | test | erledigt | `c5ac78b` |

### 1. Hilfsfunktionen zum Speichern/Laden der Scroll-Position und Bereichsauswahl implementieren

Implementiere in modules/projects.js Hilfsfunktionen, die die aktuelle Scroll-Position und den aktiven Bereich/Tab pro Projekt und Bereich in localStorage speichern und laden können. Die Schlüsselstruktur ist eindeutig pro Projekt und Bereich.

**Ergebnis:** Es werden in modules/projects.js Hilfsfunktionen implementiert, um Scroll-Position und Bereichsauswahl pro Projekt und Bereich in localStorage zu speichern und zu laden.

**Akzeptanzkriterien:**

- Scroll-Position und Bereichsauswahl werden beim Navigieren und Scrollen gespeichert
- localStorage enthält pro Projekt und Bereich einen Eintrag mit Scroll-Position und Bereich

**Geänderte Dateien:** `modules/projects.js` (+61/−0)

### 2. Scroll-Position und Bereichsauswahl beim Navigieren und Scrollen speichern

Erweitere die Event-Handler in modules/projects.js, sodass beim Wechseln des Bereichs (z.B. Tab-Wechsel) und beim Scrollen die aktuelle Position und Auswahl gespeichert werden. Achte auf Performance (Debounce beim Scrollen).

**Ergebnis:** Es werden Event-Handler in modules/projects.js ergänzt, die beim Tab-Wechsel und Scrollen die aktuelle Scroll-Position und den aktiven Bereich pro Projekt+Bereich performant (mit Debounce) in localStorage speichern.

**Akzeptanzkriterien:**

- Scroll-Position und Bereich werden bei jedem Wechsel und Scrollen gespeichert
- Kein spürbarer Performanceverlust beim Scrollen

**Geänderte Dateien:** `modules/projects.js` (+70/−0)

### 3. Scroll-Position und Bereichsauswahl nach Seiten-Reload wiederherstellen

Beim Initialisieren des Projektbereichs wird geprüft, ob eine gespeicherte Scroll-Position und Bereichsauswahl existieren. Falls ja, wird nach vollständigem Rendern dorthin gescrollt und der Bereich aktiviert. Bei dynamisch nachgeladenen Inhalten ggf. mit setTimeout oder MutationObserver nachsteuern.

**Ergebnis:** Beim Initialisieren eines Projektbereichs wird geprüft, ob eine gespeicherte Scroll-Position und Bereichsauswahl existieren, und nach vollständigem Rendern dorthin gescrollt und der Bereich aktiviert (inkl. Handling für dynamisch nachgeladene Inhalte).

**Akzeptanzkriterien:**

- Nach Seiten-Reload wird der Nutzer automatisch an die zuletzt gespeicherte Stelle und in den Bereich geführt
- Funktioniert auch bei dynamisch nachgeladenen Inhalten

**Geänderte Dateien:** `modules/projects.js` (+95/−1)

### 4. Integration und Initialisierung im App-Router sicherstellen

Stelle in app.js sicher, dass beim Navigieren zu einem Projekt die Wiederherstellung der Scroll-Position und Bereichsauswahl korrekt initialisiert wird. Prüfe, ob ggf. ein Hook oder Callback nach dem Rendern des Projektbereichs notwendig ist.

**Ergebnis:** Die Wiederherstellung von Scroll-Position und Bereichsauswahl beim Navigieren zu einem Projekt wird im App-Router (app.js) integriert und initialisiert.

**Akzeptanzkriterien:**

- Wiederherstellung funktioniert auch beim direkten Seitenaufruf und bei Navigation aus anderen Bereichen

**Geänderte Dateien:** `app.js` (+113/−0)

### 5. Qualitätssicherung: Manuelle und automatisierte Tests für Scroll-Position-Feature

Erstelle (wo möglich) automatisierte Tests (z.B. in scripts/test_dashboard_project_knowledge.js) und eine manuelle Testanleitung, um das Verhalten bei Seiten-Reload, Bereichswechsel und Scrollen zu prüfen. Die Anleitung zur manuellen Qualitätssicherung wird als separate Datei (MANUAL_SCROLL_QA.md) abgelegt.

**Ergebnis:** Es werden automatisierte Tests für das Scroll-Position-Feature vorbereitet und eine ausführliche Anleitung zur manuellen Qualitätssicherung als neue Datei MANUAL_SCROLL_QA.md hinzugefügt.

**Akzeptanzkriterien:**

- Automatisierte Tests prüfen das Speichern und Wiederherstellen der Scroll-Position
- MANUAL_SCROLL_QA.md enthält eine kurze Anleitung zum manuellen Test

**Geänderte Dateien:** `MANUAL_SCROLL_QA.md` (+85/−0)

