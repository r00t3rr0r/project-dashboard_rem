# Projekt-Dashboard

Modernes SPA fuer Projektsteuerung mit modularem Vanilla-JS-Stack, lokalem Data-Layer, umfangreicher Feature-Abdeckung und neuem Designsystem.

## Stand der Anwendung

Die Anwendung wurde umfassend modernisiert:

- Komplettes UI-Redesign mit neuer Sidebar-, Toolbar- und Section-Architektur
- Einheitliche Icon-Sprache ueber Material Symbols Rounded
- Erweiterte Typografie mit IBM Plex Sans, Space Grotesk und JetBrains Mono
- Dark Mode als Standard; eine gespeicherte Light-Mode-Auswahl bleibt erhalten
- Designsystem-Layer ueber [theme-override.css](theme-override.css)
- Konsolidierte Modal- und Komponenten-Styles in mehreren Modulen
- Theme-Token-Dokumentation in [THEME-TOKENS-DARK.md](THEME-TOKENS-DARK.md)

Bei Aufgaben mit Teilaufgaben wird der Aufgabenfortschritt automatisch aus dem Anteil der erledigten Teilaufgaben berechnet. Die Bereiche „Aufgabenverteilung“ und „Projekt-Fortschritt“ zeigen für Aufgaben in Bearbeitung die aktuell bearbeitete und die nächste offene Teilaufgabe; weitere offene Teilaufgaben lassen sich darunter aufklappen. Unter „Heute erledigt“ erscheinen alle Aufgaben, die der Mitarbeiter heute abgeschlossen hat (Statuswechsel auf „Erledigt“ bzw. bei GitHub-Commit-Dokumentation das Commit-Datum), sowie heute abgehakte Teilaufgaben weiterer Aufgaben. Abschlusszeitpunkt und damalige Zuordnung werden in der Aufgabe gespeichert: Auch nach erneutem Öffnen, Zurücksetzen einer Teilaufgabe oder Umzuweisen bleibt der Eintrag am jeweiligen lokalen Kalendertag sichtbar; wieder geöffnete Aufgaben werden entsprechend gekennzeichnet. Beim Löschen der Aufgabe wird auch ihr Protokoll entfernt. Ältere, nicht gespeicherte Abschlüsse können nicht rekonstruiert werden. Zu jeder Aufgabe werden die heutigen Entwicklungsschritte (GitHub-Commits mit Uhrzeit, Kurz-SHA und Link sowie abgehakte Teilaufgaben) aufgelistet; heutige Commits aus dem GitHub-Cache eines Projekts, die noch keiner Aufgabe zugeordnet sind, erscheinen unter „Commits ohne Aufgabe“ (Zuordnung über GitHub-Benutzername bzw. Aliase des Mitarbeiters). Ein Klick auf eine erledigte Aufgabe, Teilaufgabe oder einen Commit öffnet die komplette Aufgabe in der Detailansicht (inklusive aller Teilaufgaben und GitHub-Commits, der angeklickte Schritt wird hervorgehoben); Commits ohne Aufgabe öffnen eine Commit-Detailansicht. Mitarbeiter mit heute erledigten Aufgaben werden auch ohne aktive Aufgabe angezeigt. Der Aufgabenstatus wird dadurch nicht automatisch geändert. Ohne Teilaufgaben bleibt der Fortschritt manuell einstellbar.

Im „Projekt-Fortschritt“ erscheinen Aufgaben mit mehreren Projektzuordnungen einmal gesammelt unter „Projektübergreifende Aufgaben“, jeweils mit den verknüpften Projekten. Aufgaben ohne Projekt bleiben separat unter „Ohne Projekt“ sichtbar.
Projekt, Aufgabe und Teilaufgaben sind dort als getrennte Ebenen gekennzeichnet. Bei Aufgaben mit importierten GitHub-Commits werden die neuesten zugeordneten Commits angezeigt; weitere lassen sich aufklappen und öffnen die jeweilige Aufgabendetailansicht. Die Statusanimation berücksichtigt die Systemeinstellung für reduzierte Bewegung.
Projektkarten mit aktiven Aufgaben und ihre Fortschrittsfelder zeigen einen umlaufenden Lichtimpuls; bei reduzierter Bewegung bleibt die Kennzeichnung statisch.

Das Blocker-Register trennt Grund, Projekt und verursachenden Blocker optisch. Bei aktiven Blockern läuft die Dauer sekundengenau seit Beginn; bei aufgelösten Einträgen zeigt sie die abgeschlossene Dauer. Fehlt ein gültiger Zeitpunkt, wird die Dauer als nicht verfügbar gekennzeichnet. Filter und Sortierung stehen ab zwei aktiven Blockern zur Verfügung; bei nur einem aktiven Blocker wird dieser unabhängig von gespeicherten Filtern angezeigt.

## Repository-Verwaltung (Projekte-Seite)

Die Projekte-Seite ist die zentrale Stelle zum Administrieren der Projekte und ihrer GitHub-Repositories. Über den Button „Repositories" öffnet sich die Repository-Verwaltung:

- **Zentraler GitHub-Token**: Token eines Accounts, der in allen Projekt-Repositories Contributor ist (z. B. `r3vm4y`). Er wird serverseitig im KV-Store gespeichert (`pd_github_central_token_v1`), gilt damit für alle Clients und dient als Fallback für alle Commit- und Repository-Abrufe, wenn der angemeldete Mitarbeiter keinen eigenen Token hinterlegt hat. So lassen sich Commits aus Repositories verschiedener GitHub-Accounts (auch private) abrufen.
- **Repository-Übersicht**: Alle Projekte mit verknüpftem Repository inklusive Sichtbarkeit, Commit-Cache, letztem Commit und letztem Sync.
- **Synchronisation**: Commits pro Repository oder über „Alle Repositories synchronisieren" für sämtliche Projekte auf einmal (sequentiell, um das GitHub-Rate-Limit zu schonen). Fehler einzelner Repositories stoppen den Gesamtlauf nicht.

Token-Auflösung bei GitHub-Abrufen: Formularfeld → Session → Token des angemeldeten Mitarbeiters → zentraler Token.
Lehnt GitHub einen Token mit 401 ab, versuchen Repository- und Commit-Abrufe die übrigen Token-Quellen und zuletzt anonymen Zugriff für öffentliche Repositories. Eine abgelaufene Dashboard-Anmeldung wird nicht umgangen; sie erfordert eine erneute Anmeldung.

Beim Import von GitHub-Commits wird ein vorhandener GitHub-Login zugeordnet. Fehlt der Login, wird ein eindeutiger Commit-Alias vorgeschlagen; dieser darf auch dem Mitarbeiternamen entsprechen. Mehrdeutige oder unbekannte Autoren müssen manuell zugewiesen werden.

## Startvorlagen planen

In der Projektzentrale öffnet **Startvorlage planen** für noch nicht gestartete Projekte den Zeitstrahl und den Kalender. Aufgaben, Termine und Meilensteine lassen sich anlegen, bearbeiten und terminieren. Beim Verschieben werden verknüpfte Nachfolger mit demselben Tagesabstand verschoben; die Änderung muss vor dem Speichern bestätigt werden. Einträge ohne Datum behalten ihren unterminierten Zustand, bis ein Datum festgelegt wird.

Aufgaben in der Startvorlage unterstützen Priorität, Dringlichkeit, Aufwand, Terminlogik, Labels, Notizen und mehrere zuständige Mitarbeiter. Teilaufgaben können einzeln bearbeitet und Mitarbeitern zugewiesen werden. Diese Daten werden beim Projektstart in die regulären Aufgaben übernommen.

Termine und Meilensteine unterstützen Teilnehmer, Uhrzeiten und mehrtägige Zeiträume. Nur zugewiesene Teilnehmer können bei der Konfliktprüfung berücksichtigt werden.

Pro Eintrag kann ein Vorgänger in der Startvorlage gewählt werden. Beim Projektstart werden Verknüpfungen zwischen Aufgaben als Aufgabenabhängigkeiten übernommen; Verknüpfungen zu Terminen und Meilensteinen gelten nur innerhalb der Startvorlage. KI-Terminierung schlägt Daten für unterminierte Aufgaben vor, KI-Meilensteine erstellt neue Meilensteinvorschläge. Beide benötigen eine konfigurierte KI und müssen vor der Übernahme geprüft werden.

Zeitstrahl und Kalender zeigen Vorgänger, Mitarbeiter, Aufwand und bekannte Kalenderbelegung. Die Kapazitätsübersicht trennt geschätzten Aufwand von erfasster Aufgabenzeit; gemeinsam zugewiesene Aufgabenzeiten werden nicht einer einzelnen Person zugerechnet. **Parallel planen** erstellt einen prüfbaren Vorschlag für unterminierte Aufgaben und berücksichtigt ausgewählte Mitarbeiter, bestehende Zuweisungen, geschätzten Aufwand, Vorgänger, bekannte Abwesenheiten und Termine. Als Näherung gelten Montag bis Freitag und die gewählte einheitliche Tageskapazität; Aufwände werden gleichmäßig verteilt. Fehlende Aufwände, ungeklärte Teilaufgaben-Zuweisungen oder unbekannte Belegungen können eine automatische Einplanung verhindern. Fähigkeiten, Feiertage und ungeplante Ausfälle sind nicht garantiert abgedeckt und müssen geprüft werden.

Einzelzuständigkeiten mit abhängigen Folgeeinträgen werden als mögliche Ausfall-Engpässe gekennzeichnet. Die Anzeige ersetzt keine Vertretungs- oder Kompetenzplanung.

Im Team-Kalender blendet **Startvorlagen** die datierten Entwürfe sichtbarer Projekte zusätzlich zu echten Einträgen ein. Die Konfliktprüfung berücksichtigt bekannte Termine, Abwesenheiten und geschätzte Kapazität mit acht Stunden pro Arbeitstag. Bei fehlenden Teilnehmern, Daten, Zeitangaben oder Aufwänden ist die Prüfung eingeschränkt. Bis zu drei Vorschläge innerhalb der folgenden 45 Tage werden vor der Übernahme erneut auf Datenstand und Berechtigung geprüft und verschieben verknüpfte Folgeeinträge mit; unprüfbare Fälle bleiben zur manuellen Bearbeitung offen. Startvorlagen werden nicht als echte Termine gespeichert oder in iCal exportiert.

Für die KI-Terminierung werden freie Kapazitäten mit anonymisierten Mitarbeiterkennungen übertragen, jedoch keine Kalendertitel oder Abwesenheitsgründe. Die Zuordnung kann anhand des Aufgabeninhalts dennoch Rückschlüsse ermöglichen; die Nutzung des konfigurierten KI-Anbieters ist zu beachten.

## Quickstart

### Empfohlen: Storage-Server (All-in-One)

Voraussetzungen:

- Python 3.10+
- Port `8766` frei (oder alternativen Port setzen)

macOS / Linux (LAN-ready, mit auto-konfigurierten Trusted Origins):

```bash
cd /Users/DNS/Projects/projekt-dashboard
./scripts/start-lan-server.sh
```

Optional mit eigenen Werten:

```bash
PROJECT_DASHBOARD_STORAGE_HOST=0.0.0.0 PROJECT_DASHBOARD_STORAGE_PORT=8766 ./scripts/start-lan-server.sh
```

Direktstart (ohne Skript):

```bash
cd /Users/DNS/Projects/projekt-dashboard
python3 storage_server.py
```

Danach im Browser:

- [http://127.0.0.1:8766/app.html](http://127.0.0.1:8766/app.html)

Aus dem lokalen Netzwerk:

- Beispiel: http://192.168.1.50:8766/app.html

### Aufgaben per Sprachnachricht

Mitarbeiter gelangen nach der Anmeldung zum Spracheingang. Dort können sie eine Aufnahme
(maximal fünf Minuten bzw. 12 MB) vorhören und absenden. Management und Admins können
die Aufnahme und das Transkript prüfen, Vorschläge bearbeiten, ein Projekt und optional
einen Mitarbeiter zuweisen und die Aufgaben übernehmen. Die Aufnahme erzeugt vor der
Freigabe keine Aufgaben. Den Verarbeitungsstatus ihrer eigenen Aufnahmen sehen die
Aufnehmenden im Spracheingang. Bei einem Fehler kann die Verarbeitung im Prüfeingang erneut
gestartet werden.

Der Storage-Server benötigt `ffmpeg`, `whisper-cli` (whisper.cpp) und ein lokal vorhandenes,
deutschsprachiges Whisper-Modell. Vor dem Serverstart folgende Umgebungsvariablen setzen:

- `PROJECT_DASHBOARD_WHISPER_MODEL`: absoluter Pfad zur lokalen GGML-Modelldatei.
- `ANTHROPIC_API_KEY`: zentraler Claude-API-Schlüssel; ausschließlich serverseitig konfigurieren.
- `PROJECT_DASHBOARD_CLAUDE_MODEL`: verfügbare Claude-Modellkennung.

Für den Mikrofonzugriff ist HTTPS (oder localhost) erforderlich. Das Audio wird lokal
transkribiert; Transkript und Projektkennungen/-namen werden an Anthropic gesendet.
Die separate Datei `data/voice-inbox.sqlite` ist nicht Bestandteil des regulären
Dashboard-Backups. Audio, Transkript und Entwürfe werden nach 30 Tagen nicht mehr
ausgeliefert und bei laufendem Server spätestens beim nächsten stündlichen Bereinigungslauf
gelöscht; nach einem Serverstillstand erfolgt die Bereinigung beim nächsten Start.
Während der Transkription entstehen lokale temporäre Dateien unter `data/voice-scratch/`;
nach einem Absturz werden sie beim Serverstart entfernt. Externe Backups und deren
Aufbewahrungsfristen müssen gesondert verwaltet werden. Übernommene Aufgaben bleiben bestehen.

### Live-URL-Screenshots

Für die eigene Screenshot-Funktion muss Docker auf dem Storage-Server laufen und das Image einmal sowie nach Änderungen an `scripts/screenshot` erneut gebaut werden:

```bash
docker build -t project-dashboard-screenshot:1 scripts/screenshot
```

Anschließend den Storage-Server neu starten. Sein Benutzer benötigt Zugriff auf Docker; dieser Zugriff gewährt weitreichende Rechte auf dem Host. Beim ersten Öffnen einer Projektkarte erstellt ein bearbeitungsberechtigter Benutzer automatisch eine Vorschau, die sich auch manuell aktualisieren und per Maus oder Klick vergrößern lässt. Der Screenshot wird zusammen mit der aktuellen Live-URL in SQLite gespeichert und ist im SQLite-Backup enthalten.

Der Browser läuft ohne eigenes Netzwerk. Der Relay erlaubt nur öffentliche IP-Adressen und Anfragen an den Host der Live-URL; externe Ressourcen, Weiterleitungen auf andere Hosts, private Adressen und Seiten mit Anmeldung können daher fehlen oder nicht funktionieren. Bei nicht laufendem Docker oder fehlendem Image erscheint ein Fehler in der Projektkarte.

## Internetbetrieb (Mehrere Mitarbeiter gleichzeitig)

Empfohlene Struktur fuer den produktiven Betrieb:

1. Zentraler Storage-Server (Single Source of Truth)
2. Reverse Proxy mit TLS (z. B. Nginx/Caddy)
3. Feste Trusted Origins ueber `PROJECT_DASHBOARD_TRUSTED_ORIGINS`
4. Geschuetzter API-Zugriff per Mitarbeiterlogin und HttpOnly-Sitzungscookie
5. Clients mit periodischem Remote-Sync (automatisches Nachladen)

Damit koennen mehrere Mitarbeiter parallel arbeiten: jede Aenderung wird zentral in `data/projekt-dashboard.sqlite` gespeichert und andere Clients laden Aenderungen automatisch nach. Der Server bestaetigt KV-Schreibvorgaenge erst nach einem voll synchronisierten SQLite-Commit, WAL-Checkpoint und atomar aktualisierten SQLite-/JSON-Backups.

## Server-Setup (Linux, produktionsnah)

Die folgenden Schritte setzen einen Linux-Server mit `systemd` und `nginx` voraus.

### 1) Projekt auf den Server legen

```bash
sudo mkdir -p /opt/projekt-dashboard
sudo rsync -a --delete ./ /opt/projekt-dashboard/
sudo chown -R www-data:www-data /opt/projekt-dashboard
```

### 2) Runtime-Umgebung setzen

```bash
sudo tee /etc/projekt-dashboard.env >/dev/null <<'EOF'
PROJECT_DASHBOARD_STORAGE_HOST=127.0.0.1
PROJECT_DASHBOARD_STORAGE_PORT=8766
PROJECT_DASHBOARD_TRUSTED_ORIGINS=https://dashboard.example.com
EOF
```

Hinweise:

- `PROJECT_DASHBOARD_STORAGE_HOST=127.0.0.1` bindet den App-Server nur lokal.
- Den Zugriff aus dem Internet uebernimmt danach ausschließlich Nginx auf Port 443.
- Fuer Team/LAN ohne Reverse Proxy kann `0.0.0.0` verwendet werden.

### 3) systemd-Service erstellen

```bash
sudo tee /etc/systemd/system/projekt-dashboard.service >/dev/null <<'EOF'
[Unit]
Description=Projekt Dashboard Storage Server
After=network.target

[Service]
Type=simple
User=www-data
Group=www-data
WorkingDirectory=/opt/projekt-dashboard
EnvironmentFile=/etc/projekt-dashboard.env
ExecStart=/usr/bin/python3 /opt/projekt-dashboard/storage_server.py
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now projekt-dashboard
sudo systemctl status projekt-dashboard
```

### 4) Nginx Reverse Proxy + TLS

```bash
sudo tee /etc/nginx/sites-available/projekt-dashboard.conf >/dev/null <<'EOF'
server {
	listen 80;
	server_name dashboard.example.com;
	return 301 https://$host$request_uri;
}

server {
	listen 443 ssl http2;
	server_name dashboard.example.com;

	ssl_certificate /etc/letsencrypt/live/dashboard.example.com/fullchain.pem;
	ssl_certificate_key /etc/letsencrypt/live/dashboard.example.com/privkey.pem;

	location / {
		proxy_pass http://127.0.0.1:8766;
		proxy_set_header Host $host;
		proxy_set_header X-Real-IP $remote_addr;
		proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
		proxy_set_header X-Forwarded-Proto $scheme;
	}
}
EOF

sudo ln -s /etc/nginx/sites-available/projekt-dashboard.conf /etc/nginx/sites-enabled/projekt-dashboard.conf
sudo nginx -t
sudo systemctl reload nginx
```

Danach ist die App erreichbar unter:

- https://dashboard.example.com/app.html

### 5) Funktionstest

Health-Check:

```bash
curl -sS http://127.0.0.1:8766/api/health
```

Gesicherter KV-Endpunkt (ohne angemeldete Sitzung -> 401):

```bash
curl -i http://127.0.0.1:8766/api/kv
```

### 6) Update-Routine

```bash
sudo rsync -a --delete ./ /opt/projekt-dashboard/
sudo systemctl restart projekt-dashboard
sudo systemctl status projekt-dashboard
```

### Git-Selbstupdate im Admin-Bereich

Das Selbstupdate benoetigt einen sauberen Git-Checkout auf dem konfigurierten
Branch und Schreibrechte des Dienstbenutzers auf Checkout und `.git`. Der
Dienstbenutzer kann damit Anwendungscode veraendern; diese Rechte nur vergeben,
wenn das Risiko bewusst akzeptiert wird. `data/` bleibt unversioniert und muss
unabhaengig vom Checkout erhalten bleiben. Das Repository muss fuer den
Dienstbenutzer ohne interaktive Anmeldung erreichbar sein.

Admins koennen im Header unter "Version / Update" nach Updates suchen und ein
Fast-Forward-Update bestaetigen. Lokale Aenderungen, abweichende lokale
Commits, eine ungueltige Serverdatei oder ein fehlgeschlagenes
Datenbank-Backup verhindern die Installation. Vor dem Fast-Forward wird die
Serverdatei des Ziel-Commits auf Syntax geprueft und ein Datenbank-Backup
erstellt; danach startet der Server neu. Der Browser wartet auf den Neustart
mit dem neuen Commit. Der Admin-Dialog zeigt den Fortschritt anhand
abgeschlossener Schritte und ein Aktionsprotokoll; 100 % werden erst nach dem
bestaetigten Neustart erreicht. Danach kann das Dashboard neu geladen werden.
Der Fortschritt ist waehrend des Updates ueber den nur fuer Admins zugaenglichen
Endpunkt `GET /api/system/update/progress` abrufbar und bleibt bis zum Neustart
im Serverspeicher; der geoeffnete Dialog behaelt sein Protokoll anschliessend bei.
Konfiguration: `PROJECT_DASHBOARD_UPDATE_REMOTE`
(Standard `origin`) und `PROJECT_DASHBOARD_UPDATE_BRANCH` (Standard `main`).

### Sicherheits-Gate beim Oeffnen

Ohne gueltige Sitzung erscheint ausschliesslich das Loginformular. Mitarbeiter werden aus einem Dropdown ausgewaehlt und melden sich mit ihrem Passwort an. Dashboard und geschuetzte API-Endpunkte bleiben bis dahin gesperrt.

- `GET /api/auth/users` liefert ausschliesslich Namen und Benutzernamen freigeschalteter Konten fuer das Dropdown.
- `POST /api/auth/login` prueft Benutzername und Passwort auf dem Server und setzt ein HttpOnly-Cookie.
- Ohne "Angemeldet bleiben" gilt das Cookie fuer die Browsersitzung, maximal acht Stunden.
- Mit "Angemeldet bleiben" bleibt die Sitzung bis zu 30 Tage gespeichert, auch nach Browser- und Serverneustart.
- `GET /api/auth/session` prueft eine bestehende Sitzung; `POST /api/auth/logout` widerruft sie.
- Mehrere Geraete koennen gleichzeitig mit demselben Konto angemeldet sein; das Abmelden widerruft nur das jeweilige Sitzungscookie.
- Passwortwechsel und deaktivierte Logins machen bestehende Sitzungen ungueltig. Die Admin-PIN entfaellt.
- Unabhaengige gleichzeitige Datenaenderungen werden soweit eindeutig zusammengefuehrt. Bei einem Konflikt bleibt der lokale Stand nur im betroffenen Tab, wird als ungespeichert angezeigt und muss vor dem Neuladen manuell gesichert und mit dem Serverstand abgeglichen werden.

Beispiel Start mit expliziten Origins:

```bash
PROJECT_DASHBOARD_TRUSTED_ORIGINS="https://dashboard.example.com,http://127.0.0.1:8766" \
PROJECT_DASHBOARD_STORAGE_HOST=0.0.0.0 \
PROJECT_DASHBOARD_STORAGE_PORT=8766 \
python3 storage_server.py
```

### Empfehlung fuer die Internet-Freigabe

1. Nur den Reverse Proxy ins Internet exponieren (Port 443).
2. Storage-Server intern binden oder per Firewall auf Proxy-Host beschraenken.
3. `PROJECT_DASHBOARD_TRUSTED_ORIGINS` nur auf echte Frontend-Domains setzen.
4. Individuelle Mitarbeiterkonten mit sicheren Passwoertern verwenden und ausgeschiedene Konten deaktivieren.
5. Backups in `data/` pruefen und zusaetzlich extern sichern.

Beim Start werden automatisch vorbereitet:

- KV-Datenbank (`data/projekt-dashboard.sqlite`)
- bei jeder KV-Aenderung atomar aktualisierte Backups (`data/projekt-dashboard.backup.sqlite` + `data/projekt-dashboard.backup.json`)
- automatische Wiederherstellung aus Backup, falls die KV-DB leer ist
- keine serverseitige KI; Ollama wird ausschliesslich im Browser ueber die Loopback-Adresse des Besuchers angesprochen

Aufgaben-Dateianhaenge werden separat unter `data/task-attachments/` gespeichert. Dieses Verzeichnis muss zusammen mit der Datenbank extern gesichert und bei einer Migration wiederhergestellt werden; SQLite-/JSON-Backups und der JSON-Export enthalten nur die Verweise auf diese Dateien. Bereits eingebettete Alt-Anhaenge bleiben im JSON enthalten. Die mitgelieferte Nginx-Konfiguration erlaubt fuer den Upload-Endpunkt unbegrenzte Anfragegroessen; andere Proxys muessen entsprechend konfiguriert werden. Verfuegbarer Speicherplatz und Infrastruktur setzen weiterhin praktische Grenzen.

Beim Erstellen oder Bearbeiten einer Aufgabe kann eine verpflichtende Antwort als Text, Auswahl, Datei oder Termin vorgegeben werden. Eine Antwort pro Aufgabe ist vor dem Abschluss erforderlich und wird in der Aufgaben-Detailansicht abgegeben. Eine Terminantwort erstellt ein Meeting im Teamkalender und lädt die zugewiesenen Mitarbeitenden ein; dafür ist die Berechtigung zum Anlegen von Kalenderterminen erforderlich. Dateiantworten werden wie Aufgabenanhänge separat gesichert. Nach einer Antwort bleibt die Vorgabe unveränderlich, die Antwort kann aktualisiert werden.

### Alternative: separater Static-Server

```bash
python -m http.server 8080
```

Hinweis: Fuer volle Funktion (Persistenz, KI, GitHub-Proxy) muss trotzdem `storage_server.py` laufen.

### Direkter Datei-Start

Datei [app.html](app.html) kann direkt geoeffnet werden, aber bei manchen Browsern fuehrt file:// zu Modul- oder CORS-Einschraenkungen. Fuer stabile Nutzung HTTP-Server verwenden.

### Aufgaben prüfen

Unter `#page=tasks` wechselt der Ansichtsumschalter zwischen allen Aufgaben, der Review-Warteschlange und erledigten Aufgaben. Die Karten zeigen Projekt, Zuweisung und Abschluss auf einen Blick. Über den Pfeil lassen sich Details und Verlauf öffnen; Review, Nacharbeit und Wiedereröffnung werden direkt in der Karte bestätigt.

### Dashboard-Neuerungen

Administratoren können unter „Version / Update“ Claude oder ChatGPT auswählen; der passende API-Schlüssel muss im eigenen Mitarbeiterprofil hinterlegt sein. Nach „Commits laden“ lassen sich die heutigen Commits lokal prüfen. Für jeden gewünschten Commit wird eine nicht vertrauliche Beschreibung ohne Quellcode oder Zugangsdaten eingegeben und ausdrücklich zur Übermittlung freigegeben.

Die KI analysiert ausschließlich diese freigegebenen Beschreibungen; Commit-Nachrichten, Dateinamen und Code-Diffs werden nicht automatisch an den Anbieter übertragen. Beschreibungen sind auf 3.000 Zeichen begrenzt; ausgewählte Themen werden in begrenzten Gruppen verarbeitet, damit die Anfragen nicht zu groß werden. Vor der Veröffentlichung können Themen ausgewählt oder manuell ergänzt und Zielgruppe, Sprache, Detailgrad, Commit-Bezug und Hinweise festgelegt werden. Die ausgewählten Themen und Hinweise müssen vor der zweiten KI-Anfrage ebenfalls geprüft und freigegeben werden. Die KI kann Änderungen nur anhand der eingegebenen Beschreibungen erfassen und kann sie übersehen oder falsch einordnen.

Die letzte erfolgreich gespeicherte Übersicht erscheint für angemeldete Mitarbeitende auf dem Dashboard und bleibt auch an späteren Tagen sichtbar. Bei fehlenden Commits, Abbruch oder Fehler bleibt die vorherige Übersicht erhalten. KI-Ergebnisse können ungenau sein und sollten vor der Weiterverwendung geprüft werden.

### Team-Kalender

Über „Eintrag anlegen“ oder einen Doppelklick auf einen Kalendertag lassen sich Termine sowie Urlaub, Krankmeldungen und Homeoffice für ausgewählte Mitarbeiter erfassen. Ein optionales Enddatum ist einschließlich; mehrtägige Einträge sind ganztägig. Mitarbeiterstatus benötigen keine Teilnahmebestätigung und erscheinen an jedem Tag des Zeitraums sowie im iCal-Export. Bestehende Urlaubstermine ohne Statuskennzeichnung behalten ihre Einladungen.

Der Arbeitsfluss und die Zeitleiste werden aus der gespeicherten Aufgabenhistorie aufgebaut. Neue Historieneinträge bleiben ohne bisherige Begrenzung auf 200 Einträge erhalten; die damaligen Mitarbeiterzuordnungen und gespeicherte Aufgabenabschlüsse bleiben auch nach Umzuweisung oder Wiederöffnung sichtbar. Die Ansicht zeigt die letzte Aktivität pro Aufgabe und Tag sowie gegebenenfalls einen zusätzlichen Abschluss. Beim Löschen einer Aufgabe wird auch ihre Historie gelöscht; bereits früher entfernte Historieneinträge lassen sich nur anhand noch gespeicherter Abschlussereignisse teilweise rekonstruieren.

Im Arbeitsfluss sind die Tageseinträge nach primärem Projekt gruppiert. Projektgruppen lassen sich auf- und zuklappen; weitere Projektzuordnungen stehen am Aufgabeneintrag. Linien verbinden sichtbare Aktivitäten derselben Aufgabe innerhalb einer Kalenderwoche, gestrichelte Pfeile zeigen hinterlegte Abhängigkeiten zwischen sichtbaren Einträgen an verschiedenen Tagen. Eingeklappte oder durch die Tagesbegrenzung verborgene Einträge werden nicht verbunden. Bei Wochenwechseln helfen die Aktivitätsmarkierungen und der Aufgabenverlauf; auf kleinen Bildschirmen steht der Graph unter dem Kalender zur Verfügung. Mauszeiger oder Tastaturfokus heben zusammengehörige Einträge und Linien hervor.

Beim Hervorheben zeigen Beschriftungen auf den Verbindungslinien den dokumentierten Fortschritt oder die Abhängigkeit. Das Informationsfeld oberhalb des Kalenders zeigt die gespeicherte Aufgabenhistorie, Abschlüsse und Commits chronologisch über alle Monate hinweg sowie getrennt den aktuellen Stand. Die letzte Auswahl bleibt zum Lesen sichtbar; das Aufgabenfeld lässt sich waagerecht und das Informationsfeld senkrecht scrollen. Die Historie kann nur gespeicherte Ereignisse darstellen. Zusätzlich zeigt das Feld Zeitpunkte und Kalenderabstände der sichtbaren verbundenen Aktivitäten; diese Abstände sind keine erfasste Arbeitszeit. Gespeicherte Arbeitszeit wird, soweit vorhanden, getrennt für die gesamte Aufgabe am ausgewählten Tag angezeigt; laufende Timer sind darin nicht enthalten. Nicht zugehörige Einträge werden abgeblendet, direkt abhängige Aufgaben bleiben erkennbar. Abhängigkeiten entsprechen dem aktuellen Aufgabenstand, nicht zwingend dem historischen Stand.

Im Graphen zeigt eine eigene Spur den zeitlichen Verlauf einer Aufgabe; ein Klick auf die Zeile oder den Knoten öffnet die Aufgabe beziehungsweise das Ereignis. Auch Enter und Leertaste öffnen den Eintrag. Beim Fokussieren oder Überfahren erscheint die Auswahl für Zusammenhänge, mit der sich sichtbare Einträge nach Aufgabe, Projekt, Mitarbeiter oder Tag hervorheben lassen. Die Zeilen zeigen bei Bedarf den aktuellen Stand der Teilaufgaben, Kettenzugehörigkeit, Voraussetzungen, Folgeaufgaben und Blockierungen. Diese Angaben beschreiben den heutigen Aufgabenstand, nicht den historischen Stand am Aktivitätstag. Die Projektzuordnungen umfassen zusätzliche, aktuell an der Aufgabe gespeicherte Projekte; Mitarbeiterzuordnungen beziehen sich auf die jeweilige historische Aktivität. Filter begrenzen weiterhin die berücksichtigten Einträge.

Aus Aufgabenplanungen erzeugte Kalenderkarten bieten „Aufgabe löschen“ an. Nach Bestätigung wird die gesamte Aufgabe mit allen zugehörigen Kalendereinträgen gelöscht; hierfür ist die Berechtigung zum Bearbeiten der Aufgabe erforderlich.

Krankmeldungen sind für alle angemeldeten Nutzer in den gemeinsamen Kalenderdaten sichtbar; eine serverseitige Einschränkung auf einzelne Personen besteht nicht. Keine Diagnosen oder medizinischen Details erfassen. Der Kalender ersetzt keinen vertraulichen Melde- oder Genehmigungsprozess.

## Feature-Uebersicht (18 Bereiche)

1. Dashboard
2. Projekte
3. Kanban Board
4. Team-Kalender
5. Analytics
6. Mitarbeiter
7. Labels
8. QuickTask
9. Gesundheits-Check
10. Timeline
11. Releases
12. Standup
13. Dokumentation
14. Benachrichtigungen
15. Vorlagen
16. Sharing
17. Integrationen
18. Sprints

## Designsystem und Theming

### Layering-Strategie

- Basis-Styles liegen in [styles.css](styles.css)
- Redesign-Overrides liegen in [theme-override.css](theme-override.css)
- Reihenfolge in [app.html](app.html) ist absichtlich: erst Basis, dann Override

### Theme-Tokens

Kompakte Token-Referenz fuer Dark Theme:

- [THEME-TOKENS-DARK.md](THEME-TOKENS-DARK.md)

Diese Datei definiert:

- Typografie-Tokens
- Surface-/Text-/Border-/Accent-Tokens
- Semantisches Mapping fuer Komponenten
- Guardrails fuer neue Module

## Wichtige Neuerungen im Frontend

- Neue Shell mit klarer Navigation, Metadaten-Kicker und Bereichstiteln
- Konsistente Section-Header in zentralen Bereichen
- Ueberarbeitete Projektseite als Control-Center
- Vereinheitlichte Karten, Badges, Buttons und Form-Surfaces
- Modul-Modale auf Theme-Variablen umgestellt (inklusive Employees, Labels, Templates)
- Verbleibende Inline-Styles in den genannten Modulen weitgehend in semantische Klassen ueberfuehrt

## KI-Funktion (Projektwissen)

Die Anwendung erzeugt pro GitHub-Projekt eine Markdown-Wissensdatei. KI-Projektwissen, Projektkontext-Dateien und die zugehörigen KI-Aktionen auf der Projektseite sowie deren reguläre Speicher-/Lese-APIs sind Administratoren vorbehalten. Die nachstehende Dashboard-Anzeige ist für alle angemeldeten Nutzer lesbar. In der Projektkarte kann Ollama, Claude oder ChatGPT gewählt werden. Claude und ChatGPT verwenden den API-Schlüssel aus dem Mitarbeiterprofil und senden Projektkontext, Commit-Nachrichten und Repository-Dateinamen an den jeweiligen externen Dienst. Der Verbindungscheck ruft dessen Modellliste ab; die Modellwahl erfolgt unter AI Conf. Vor der Nutzung insbesondere Notizen, Links und Commit-Nachrichten auf sensible Inhalte prüfen. Secret-Werte und .env-Werte aus den vorgesehenen Feldern werden nicht übertragen.

Im Dashboard-Element „Projekt-Fortschritt“ sehen alle angemeldeten Nutzer laufende Projektwissen-Erzeugungen und Wissensaufbau-Prozesse mit Projekt, Prozessschritten, Laufzeit und Fortschritt – auch aus anderen Browsern. Beim Wissensaufbau werden der aktuelle Bereich und dessen Prozessphasen angezeigt; offene Rückfragen der KI sowie die zuletzt gegebenen Antworten erscheinen direkt beim aktiven Lauf. Die Vorschau zeigt zunächst die laufende KI-Antwort und anschließend das Bereichsdokument. Ohne Aktivität bleibt der Bereich mit einem entsprechenden Hinweis sichtbar. Sind die Projektdaten im Browser noch nicht geladen, wird die Aktivität vorübergehend mit ihrer Projektkennung angezeigt. Während der KI-Abschnitte der Projektwissen-Erzeugung zeigt der Balken das Verhältnis abgeschlossener zu allen Abschnitten; in den übrigen Schritten den Fortschritt über die Prozessschritte. Durch nachträgliche Teilung eines Abschnitts kann der Abschnittsfortschritt sinken. Ablaufprotokoll, Live-Vorschau und Frage-Antwort-Verlauf können sensible Projektinformationen enthalten. Der Status einschließlich dieser Inhalte liegt nur vorübergehend im Arbeitsspeicher des Servers und wird bei KI-Läufen etwa alle fünf Sekunden aktualisiert; ohne Meldung verfällt er nach zwei Minuten. Die Vorschau ist auf die letzten 10 MiB und das Protokoll auf 256 KiB begrenzt; bei der Projektwissen-Erzeugung außerdem auf 500 Einträge. Kürzungen werden angezeigt. Nur Projekte mit laufendem Prozess oder geöffnetem Wissenseditor erscheinen; ihre Farben entsprechen der Team-Kalenderlegende. Aufklappbare Details zeigen je aktivem Projekt Rohdateigröße, zuletzt erfasste Faktenzahl und Zusammenfassungen der Wissensaufbau-Phasen. Die heutigen Änderungen zeigen einen Zeilenvergleich der ersten und letzten heute gesicherten Version von Rohdatei und KI-Dokumenten (bei nur einer heutigen Version mit dem vorherigen Stand). Für diesen Vergleich sind die archivierten Versionen aktiver Projekte über den Dashboard-Historienzugriff für alle angemeldeten Nutzer lesbar. Erfasst werden auch archivierte Dokumentversionen; die Dokumenthistorie wird bereits vor dem Bestätigen der Projektänderung angelegt. Die Anzeige umfasst höchstens 30 Zeilen pro Seite des Vergleichs; sie ist keine semantische Faktenerkennung und kann nicht vorhandene ältere Historie nicht rekonstruieren.

Auch ein geöffneter Wissenseditor bzw. Wissensaufbau erscheint unabhängig von KI-Läufen als „Arbeit am Projektwissen“, inklusive aktuellem Bereich, erledigten Wissensbereichen und letzter Aktion. Jede Aktivität nennt den Mitarbeiter („Bearbeitet von“ bzw. bei KI-Läufen „Gestartet von“); der Name stammt aus der angemeldeten Sitzung und wird nicht vom Browser übernommen. Im Element „Aufgabenverteilung“ erscheint dieselbe Tätigkeit auf der Karte des Mitarbeiters unter „Arbeitet gerade“ (Art der Tätigkeit, Projekt, Fortschritt, aktueller Bereich bzw. letzte Aktion und Zahl offener bzw. bereits ausgefüllter Rückfragen); der Mitarbeiter wird dadurch auch ohne aktive Aufgabe angezeigt. Bei Rückfragen zeigt das Dashboard, wie viele Felder ausgefüllt sind und welche Antworten noch nicht gesendet wurden; deren Entwurfstexte werden nicht übertragen. Bereits gegebene Antworten und Fragen sind wie bei KI-Läufen für alle angemeldeten Nutzer sichtbar. Der Editor meldet seinen Status etwa alle 15 Sekunden und entfernt ihn beim Schließen; bei Verbindungsverlust oder geschlossenem Browser verfällt er nach zwei Minuten. Solange der Editor geöffnet ist, gilt das Projekt auch für den oben beschriebenen Dashboard-Historienzugriff als aktiv.

Sobald ein Wissensaufbau-Bereich erledigt ist (durch die KI oder „Als erledigt markieren“), werden die dafür gesendeten Antworten auf Rückfragen der KI als erledigte Aufgabe des antwortenden Mitarbeiters im Projekt angelegt: Titel „Projektwissen „<Bereich>“: Rückfragen der KI beantwortet“, jede Frage als erledigte Teilaufgabe (mit Antwortzeitpunkt und Antwort), Beschreibung mit allen Fragen und Antworten, Label „Projektwissen“. Frage, Antwort, Zeitpunkt und Mitarbeiter liegen zusätzlich strukturiert in `knowledgeQuestions` der Aufgabe. Die Aufgabe erscheint dadurch in der „Aufgabenverteilung“ unter „Heute erledigt“. Antworten, die bereits einer Aufgabe zugeordnet sind, werden bei einem erneuten Abschluss des Bereichs nicht doppelt erfasst; spätere neue Antworten ergeben eine weitere Aufgabe. Antworten aus der Zeit vor dieser Funktion enthalten keinen Mitarbeiter und werden dem Mitarbeiter zugeordnet, der den Bereich abschließt.

Beim Start der Erzeugung oder eines Wissensaufbau-Durchlaufs entsteht zusätzlich die dem startenden Mitarbeiter zugewiesene Aufgabe „Projektwissen "<Projektname>"“. Ihre Teilaufgaben zeigen die Erzeugungsschritte, Wissensbereiche und ausgeführten Prozessphasen; die Beschreibung hält den aktuellen Stand, Rückfragen und Fehler fest. Bestätigte Index- und Bereichsdokumente werden als Aufgabenanhänge übernommen und bei Änderungen aktualisiert. Die Rohdatei ist als Verweis auf die aktuelle Datei angehängt: Ihr Abruf bleibt auf Administratoren beschränkt, da Aufgaben für angemeldete Nutzer sichtbar sind. Eine offene Prozessaufgabe desselben Mitarbeiters und Projekts wird fortgesetzt; andere Mitarbeiter erhalten eigene Aufgaben. Erst wenn Erzeugung und alle Wissensbereiche erledigt sind, wird die Aufgabe abgeschlossen. Bei einer bereits vorhandenen Rohdatei gelten die Erzeugungsschritte beim späteren Einstieg in den Wissensaufbau als erledigt.

Wichtige abgeschlossene Erzeugungsschritte, gespeicherte Bereichsdokumente und bestätigte Wissensaufbau-Stände werden mit Zeitpunkt und Mitarbeiter dauerhaft in der Prozessaufgabe protokolliert. „Heute erledigt“ zeigt sie auch bei noch laufender Aufgabe, nach Projekt gruppiert und mit den neuesten Schritten zuerst; erneute Durchläufe bleiben separat sichtbar. Übersprungene und fehlgeschlagene Phasen gelten nicht als erledigt. Für ältere Aufgaben ohne Prozessprotokoll werden vorhandene Abschlusszeitpunkte wichtiger Teilaufgaben verwendet; nicht gespeicherte frühere Durchläufe lassen sich nicht rekonstruieren. Aufgaben und diese Prozessdetails sind für angemeldete Nutzer sichtbar.

Der Prozessablauf erscheint wie im KI-Projektwissen-Dialog als kompakte vertikale Phasenliste mit Bereich und Gesamtlaufzeit. Beim Wissensaufbau zeigt jede Phase ihren Status, Detailtext und gegebenenfalls ihre Laufzeit, Wartehinweise und die letzten acht Ablaufmeldungen. Meldungen abgeschlossener Phasen sind aufklappbar und bleiben beim Aktualisieren geöffnet.

Passen die ausgewählten Quellen und Antworten eines Wissensbereichs nicht gemeinsam in das Kontextbudget, verarbeitet der Wissensaufbau sie in aufeinanderfolgenden Portionen und führt das jeweilige Bereichsdokument weiter. Lange Quellen erhalten überlappenden Kontext; nicht vollständig übertragene Dokumentabschnitte bleiben beim Zusammenführen erhalten. Meldet das Modell ein kleineres Kontextfenster, werden die Portionen verkleinert und erneut angefordert. Bei Fehlern bleiben bereits gespeicherte Stände erhalten; Rohdaten gelten erst nach vollständiger Verarbeitung als eingearbeitet. Sehr kleine Modellfenster oder unvollständige KI-Antworten können weiterhin einen sichtbaren Abbruch erfordern. Die Zusammenhänge und Ergebnisse sollten geprüft werden, da die KI auch bei portionsweiser Verarbeitung Informationen übersehen kann.

Admins können die Wissensdatei im Markdown-Editor ergänzen oder die KI einen Entwurf für Weiterprogrammierung, Aufgaben und Planung, Systemlogik, Fehleranalyse oder Sonstiges erstellen lassen. KI-Entwürfe werden nicht automatisch gespeichert: Der Admin prüft und speichert sie ausdrücklich. Für diese Entwürfe wird ein begrenzter Auszug der Wissensdatei an den gewählten Anbieter übertragen.

Das Rohprojektwissen ist die fortlaufende Grundlage pro Projekt. Es muss vor dem Anlegen separater KI-Dokumente gespeichert werden. Beim Speichern werden Stände der Rohdatei und der separaten KI-Dokumente serverseitig in getrennten Historien gesichert; ein früherer Stand kann im Editor geöffnet und ausdrücklich wiederhergestellt werden. Vorhandene Dateien erhalten ihre bisherigen Pfade, auch nach Umbenennung des Projekts. Zwischenzeitliche Änderungen an der Rohdatei verhindern das Überschreiben. Separate KI-Dokumente bleiben getrennt und können die Rohdatei nicht mit deren Speicherknopf ersetzen. Beim Wechsel oder Schließen warnt der Editor vor ungespeicherten Änderungen; die Dokumentspeicherung wird erst nach Bestätigung durch den Datenspeicher als erfolgreich angezeigt. Beim Entfernen eines KI-Dokuments wird zunächst eine Sicherung angelegt, die im Editor als neues Dokument wiederhergestellt werden kann.

Die Rohdateien und die Historien liegen unter `data/project-knowledge/`. Sie sind **nicht** Bestandteil der SQLite- oder JSON-KV-Backups und müssen zusammen mit diesen regelmäßig extern gesichert werden. Die Historie beginnt erst beim Speichern nach Aktivierung dieser Funktion; frühere, nicht anderweitig gesicherte Stände lassen sich nicht nachträglich herstellen. Die aktuellen separaten KI-Dokumente liegen in den Projektdaten und sind in den KV-Backups enthalten. Die Historie ersetzt keine externe Sicherung gegen Datenträgerverlust.

Im Editor können Admins Fragen zum aktuellen Editorinhalt stellen und Anschlussfragen besprechen. Auch ungespeicherte Änderungen oder ein geladenes Dokument sind Teil dieses Stands. Die Datei wird abschnittsweise vollständig an den gewählten Anbieter übertragen; Claude und ChatGPT sind externe Dienste. Antworten zeigen überprüfte wörtliche Zitate mit Zeilennummern, deren inhaltliche Aussagekraft dennoch manuell geprüft werden muss. Die KI kann Informationen übersehen oder Zusammenhänge falsch ableiten; bei großen Dateien können Zusammenhänge zwischen Abschnitten fehlen. Der Dialog bleibt nur bis zum Schließen im Browser erhalten. Nach Änderungen am Editorinhalt ist für weitere Fragen ein neues Gespräch nötig.

Der GitHub-Standardbranch wird auf einen Commit festgelegt und der vollständige Dateibaum geladen; bei gekürzten GitHub-Antworten werden Verzeichnisse einzeln nachgeladen. Für den Projektkontext werden ausschließlich Commits aus `main` über alle Seiten abgerufen und die 25 neuesten nach Committer-Datum aufgenommen; der gespeicherte Commit-Sync wird dabei nicht verändert. Fehlt `main` oder schlägt der Abruf fehl, wird keine Wissensdatei erzeugt. Projektkontext und Dateibaum werden abschnittsweise verarbeitet. Ein Popup zeigt Arbeitsschritt, Laufzeit, abgeschlossene Chunks, Debug-Log und gestreamtes Markdown, auch bei Läufen über 30 Sekunden. Die Vorschau scrollt bei neuem Inhalt automatisch mit. Unvollständige Antworten werden aus der Vorschau entfernt und nicht gespeichert; interne Gedankengänge werden nicht angezeigt. Die Erstellung lässt sich abbrechen; bereits laufende serverseitige Berechnungen können trotzdem noch auslaufen. Aufgaben werden erst über die separate Schaltfläche abgeleitet.

Ist bereits eine Wissensdatei vorhanden, bleibt deren Inhalt erhalten. Der automatisch erzeugte Projektstand steht in einem markierten Bereich und wird bei späteren Läufen aktualisiert, statt jedes Mal angehängt zu werden. Manuelle Änderungen innerhalb dieses Bereichs bleiben als bisheriger Stand erhalten; ein neuer automatischer Bereich wird ergänzt. Ältere Dateien ohne Markierungen bleiben vollständig erhalten und erhalten einen zusätzlichen automatischen Bereich. Unveränderte Datenabschnitte werden bei gleichem Anbieter, Modell und Repository aus dem serverseitigen Zwischenstand wiederverwendet; veränderte Abschnitte verarbeitet die KI erneut. Wird eine Erzeugung pausiert oder bricht sie ab, setzt „Fortsetzen“ (oder ein erneuter Start mit gleichem Anbieter, Modell und Repository) nahtlos beim unterbrochenen Abschnitt fort: Dateibaum, GitHub-Commits und Repository-Dateien werden nicht erneut geladen, die vorbereiteten Abschnitte bleiben unverändert und bereits fertige Abschnitte werden ohne KI-Aufruf übernommen. Abschnitte, die zuvor wegen des Antwort- oder Kontextlimits geteilt werden mussten, werden direkt geteilt. Die Fortsetzung verwendet daher den Repository- und Dashboard-Stand vom ersten Start; erst nach dem erfolgreichen Speichern wird dieser Stand verworfen, und der nächste Lauf berücksichtigt neue Commits. Das vorhandene Wissen wird dabei nicht automatisch mit den neuen Aussagen abgeglichen. Vor dem Speichern wird auf zwischenzeitliche Änderungen geprüft. Bei Lesefehlern oder beschädigten Markierungen wird nicht gespeichert.

Auch lange Beschreibungen, Aufgabenlisten und Unicode-Texte werden ohne Abschneiden in kleine Chunks zerlegt (höchstens 16 Datensätze beziehungsweise 2200 UTF-8-Bytes Nutzdaten). Pro Anfrage ist ein konservatives Arbeitsfenster von 8192 Tokens vorgesehen: 4096 für die Antwort, 1024 Reserve und die UTF-8-Bytezahl des Prompts als obere Eingabeabschätzung. Dieses eigene Antwortbudget bleibt unabhängig vom globalen Budget; es ist keine exakte Tokenizer-Messung oder automatische Erkennung des Modellfensters. Ollama erhält `num_ctx=8192`. Bei Antwort- oder Kontextlimits wird nur der betroffene Chunk halbiert und erneut bearbeitet (höchstens vier Teilungsstufen); sonst wird der Fehler sichtbar gemeldet. Logs enthalten Metadaten, keine API-Schlüssel oder vollständigen Prompts.

Die Datei enthält den vollständigen Dateibaum, den Commit und Hinweise auf nicht belegte Informationen. Gelesen werden nur ausgewählte Wissens- und Konfigurationsdateien: README, Manifeste wie `package.json`, Build-/Deploy-Dateien, CI-Workflows, Dokumentation sowie `.env.example` nur mit Schlüsselnamen. Werte von Secret-Schlüsseln werden vor dem Senden maskiert. Daraus und aus Dateibaum und Projektdaten entsteht je Wissensaufbau-Bereich 2–7 ein Abschnitt `## <Bereichstitel>` mit belegten Fakten, den der Wissensaufbau direkt diesem Bereich zuordnet. **Übrige Dateiinhalte werden nicht gelesen oder analysiert**: Implementierungsdetails können daher nicht vollständig belegt werden und müssen am Quellcode überprüft werden. Eine fehlgeschlagene oder weiterhin abgeschnittene Erstellung ersetzt die bisherige Datei nicht. Der angemeldete Storage-Server speichert das Ergebnis unter `data/project-knowledge/`.

### KI-Entwicklung (Projekte mit KI weiterentwickeln)

Administratoren starten über den Button **KI-Entwicklung** (Projektkarte, Kartenmenü oder KI-Bereich der InfoHub)
ein Entwicklungsfenster für das Projekt. Ablauf:

1. **Auftrag** – im Klartext beschreiben, was getan werden soll, und die **Auftragsart** wählen; Basis-/Arbeits-Branch,
   Push, Pull Request, Entwicklungsprotokoll, optionaler Prüfbefehl und KI-Budget einstellen. Auftragsarten:
   - *Automatisch erkennen* (Standard) – die KI-Analyse ordnet den Auftrag einer der folgenden Arten zu.
   - *Direkte Änderung* – kurze, klar umrissene Änderung oder Korrektur: Die Analyse legt direkt einen
     Umsetzungsschritt fest (kein Feature-Plan, kein zusätzlicher Planungsaufruf); die Umsetzung startet ohne
     Planfreigabe (abschaltbar: „Direkte Änderungen ohne Freigabe sofort umsetzen“).
   - *Feature / größere Entwicklung* – Implementierungsplan mit so wenigen Schritten wie sinnvoll zur Freigabe.
   - *Prüfen / Überarbeiten* – die KI prüft den relevanten Code und liefert Befunde (Schwere, Datei, Empfehlung);
     verlangt der Auftrag eine Überarbeitung, schlägt sie Umsetzungsschritte vor. Befunde lassen sich als Schritte
     übernehmen oder die Prüfung wird ohne Code-Änderungen abgeschlossen (Bericht mit Befunden).
2. **Analyse** – die KI liest Projektdaten, Projektwissen (Rohdatei und Wissensbereiche), den Dateibaum
   und relevanten Code einer eigenen Arbeitskopie, ordnet den Auftrag ein und erstellt je nach Art Änderung, Plan
   oder Prüfergebnis. Jede Phase zeigt live, welche Dateien und wie viel Kontext verwendet werden.
3. **Plan / Änderung / Befunde prüfen** – Titel, Vorgehen, Ziele, Annahmen, Risiken und Schritte (Dateien,
   Akzeptanzkriterien, Commit-Nachricht) bearbeiten, umsortieren, ergänzen oder mit KI überarbeiten; Erkenntnisse
   notieren.
4. **Umsetzung** – je Schritt: Kontext laden, Code mit KI erzeugen (SEARCH/REPLACE-Blöcke), atomar anwenden,
   optional prüfen, committen und pushen. Nicht anwendbare Änderungen, fehlgeschlagene Prüfungen und abgeschnittene
   Antworten werden automatisch korrigiert (einstellbare Versuche). Pausieren, Stoppen, Wiederholen, Überspringen.
5. **Prüfung** – Nach der Umsetzung startet die Anwendung automatisch isoliert aus der Arbeitskopie (eigene
   Prozessgruppe, freier Port auf 127.0.0.1, Umgebung ohne Secrets und Dashboard-Variablen, Stopp bei Leerlauf oder
   Serverende) und öffnet sich im **Live-Browser**: Ein Chromium auf dem Server zeigt die App als Live-Bild, Maus,
   Mausrad und Tastatur werden weitergereicht – die umgesetzte Funktion lässt sich wie in einem normalen
   Browserfenster ausprobieren (Adresszeile, Zurück/Vor/Neu laden, Geräteansichten Desktop bis Smartphone).
   Daneben liegen Entwicklerwerkzeuge wie im Web-Inspektor: Der **Inspektor** hebt Elemente beim Überfahren mit
   Margin/Border/Padding hervor und wählt sie per Klick (oder per CSS-Selektor) aus; **Elemente** zeigt Pfad,
   Selektor, Box-Modell, Attribute, berechnete Stile (Inline-Stile live änderbar), Kindelemente und HTML;
   **Konsole** listet Logs, Warnungen und JavaScript-Fehler und führt JavaScript im Seitenkontext aus (mit `await`
   und Verlauf); **Netzwerk** zeigt alle Anfragen mit Status, Dauer, Größe, Headern und Body; **Speicher** zeigt
   localStorage, sessionStorage und Cookies. Ausgewählte Elemente lassen sich mit einer Notiz **markieren**; auf
   Wunsch erstellt die KI daraus Korrekturvorschläge (Code zu den Markierungen wird gesucht), die wie Befunde
   freigegeben, committet und gepusht werden – danach öffnet sich der Live-Browser auf dem neu gestarteten Server.
   Der Prüfserver startet immer das **gesamte Projekt** aus dem Wurzelverzeichnis (Backend/API und Oberfläche),
   nicht nur den geänderten Teil: Der Startbefehl wird von der KI vorgeschlagen, gegen den Dateibaum geprüft
   (Manifest-Dateien, `$PORT`) und sonst abgeleitet (`Procfile`, `package.json`-Skripte, `manage.py` oder ein
   Server-Einstiegspunkt wie `storage_server.py`; eigene Port-/Host-Variablen des Servers werden auf `$PORT` und
   127.0.0.1 gesetzt). Ein Start, der nur statische Dateien ausliefert (`http.server`, `serve`) oder nur ein
   Teilpaket startet (`cd apps/web && …`, `--workspace`), wird bei Projekten mit eigenem Server durch den Gesamtstart
   ersetzt. Startfehler werden anhand des Server-Logs korrigiert. Eine Prüfrunde nutzt einen laufenden Server nur
   weiter, wenn er mit dem aktuellen Commit und derselben Startkonfiguration läuft, sonst startet sie ihn neu.
   Stoppen beendet den gesamten Prozessbaum (auch abgelöste Dienste und Prozesse, die den Port noch halten); wird eine
   Prüfrunde gestoppt oder wird der Server nicht bereit, wird er sofort beendet. Der Live-Browser erreicht nur
   die geprüfte App und öffentliche Adressen, keine internen Dienste.
   Die **Verbindungsprüfung** über dem Live-Browser zeigt Schritt für Schritt, wo der Start steht: Startkonfiguration →
   Prüfserver gestartet → Prüfserver antwortet (HTTP-Status und Dauer) → Live-Browser verbunden → Seite geladen
   (HTTP-Status, Ladezeit) → Live-Bild übertragen; ein fehlgeschlagener Schritt nennt den Grund. Langsame Antworten
   werden abgewartet: Sobald der Port offen ist, bekommt die erste Antwort bis zu 30 s zusätzlich, Seitenaufrufe im
   Live-Browser bis zu 60 s (mit Hinweis und Sekundenanzeige). Stürzt der Prüfserver ab oder bricht die Verbindung
   ab, zeigt der Live-Browser das sofort mit „Neu starten“ an. Die Grenzen zwischen Hauptbereich und Protokoll,
   KI-Live-Ausgabe und Protokoll, Live-Ansicht und Entwicklerwerkzeugen sowie die Fenstergröße (Griff oben links)
   lassen sich ziehen (Pfeiltasten, Doppelklick setzt zurück); die Größen bleiben gespeichert.
   **Testzugänge & Vorbereitung:** Damit die Prüfinstanz ohne Produktivdaten benutzbar ist, ermittelt die KI beim ersten
   Start aus `.env.example`, Seeds, Migrationen, README und dem Anmelde-Code, was sie braucht: einen Vorbereitungsbefehl
   (Migrationen/Seeds des Projekts), Testvariablen, bei Bedarf ein wiederholbares Testdaten-Skript (legt Logins im
   Format der Anwendung an), Test-Logins je Rolle und optionale Anfragen nach dem Start (z. B. Registrierung). Ohne KI
   werden Migrationen/Seeds aus dem Dateibaum abgeleitet. Vor dem Start erzeugt der Prüfserver eine fehlende `.env` aus
   der Vorlage (Platzhalter-Secrets erhalten Zufallswerte) und führt die Vorbereitung einmal je Konfiguration aus
   („Neu anlegen“ wiederholt sie). Vorschläge mit erfundenen Skripten, fremden Pfaden, eigenen Ports oder
   unbekannten Endpunkten werden bereinigt; nach dem Start meldet sich das Dashboard mit jedem Test-Login an (Spalte
   „Geprüft“) und lässt fehlschlagende Zugänge von der KI korrigieren. Schlägt die Vorbereitung fehl, korrigiert die KI sie anhand der Ausgabe (bis zu zwei
   Versuche), sonst startet die Instanz ohne Testdaten und nennt den Grund. Alle dabei und beim Start erzeugten Dateien
   werden nie committet. Die
   Test-Logins stehen mit Kopierknöpfen und „Zum Login“ am Live-Browser, werden an Prüfplan, Browser-Szenario und
   Copilot übergeben und im Protokoll maskiert; alles ist unter „Bearbeiten“ anpassbar.
   **Testdatenbank:** Für komplexe Testdaten lässt sich eine Datei hochladen (SQLite zum Ersetzen oder Zusammenführen,
   SQL-Dump, JSON `{"tabelle": [zeilen]}`, CSV) oder von der KI ein Generator erstellen, der Schema, Beispielzeilen und
   Datenmodell-Code kennt und vor dem Speichern auf einer Kopie erprobt wird. Eine vollständige Datenbank wird komplett
   übernommen (Seeds der Vorbereitung entfallen, nur Test-Logins werden ergänzt, eine Vollständigkeitskontrolle meldet
   veränderte oder fehlende Daten). Aus einer JSON-Datei entsteht auf Wunsch (Modus „Vollständige Datenbank“ oder
   Datenbank-Symbol am Datensatz) eine komplette SQLite-Datenbank: Basis ist die Datenbank des Projekts; passende
   Schlüssel füllen gleichnamige Tabellen bzw. Einträge der Schlüssel-Wert-Tabelle (z. B. `projects` → `pd_projects`
   in `kv_store`), alles Übrige wird zu neuen Tabellen mit Spaltentypen, Primärschlüsseln, Untertabellen für
   verschachtelte Listen und Fremdschlüsseln; die erzeugte Datei lässt sich herunterladen. Die Daten werden bei der Vorbereitung in
   die Testdatenbank der Prüfinstanz eingespielt (Pfad der SQLite-Datei bzw. Import-Befehl für andere Datenbanken),
   die Karte zeigt Tabellen und Zeilen und exportiert die Testdatenbank; sie wird nie committet. Unter „Aktueller Inhalt“
   können einzelne oder alle Tabellen und Views markiert werden. Zum Löschen nach Bestätigung muss der Prüfserver
   gestoppt und SQLite als Zieldatenbank ausgewählt sein; entsprechende Schritte werden direkt angezeigt.
   Für eine externe Datenbank muss unter „Zieldatenbank“ ein Import-Befehl hinterlegt sein; für eine SQLite-Datei
   stattdessen SQLite auswählen und den Prüfserver nach einer Änderung erneut starten.
   Gespeicherte Importe und Vorbereitungsskripte bleiben erhalten und können die Daten beim nächsten Start wieder anlegen.
   Ob der Prüfserver
   wirklich die Testdatenbank nutzt, weist eine Datenbank-Sonde in der Anwendung nach (geöffnete Dateien bzw.
   Verbindungen mit Host, Port und System); andere Dateien, entfernte Datenbanken und Datenbanken außerhalb der
   Arbeitskopie werden als Fehler gemeldet. Schema und Beispielzeilen werden nach jedem Start neu gelesen und an alle
   KI-Schritte übergeben.
   Optional gibt es weiterhin die **automatische KI-Prüfung**: Die KI erstellt aus Auftrag und Diffs HTTP-
   Funktionstests und ein Browser-Szenario, wertet Fehler aus und schlägt Befunde mit Korrekturen vor (Schwere,
   Beleg, bearbeitbarer Code); nach freigegebenen Korrekturen prüft eine neue Runde erneut. Das Browser-Szenario läuft
   sichtbar im Live-Browser (Hinweis mit aktuellem Schritt); Prüfrunde, Szenario-Schritte und Funktionstests stehen
   rechts über KI-Live-Ausgabe und Protokoll. Eine Anfrage-Konsole
   erlaubt eigene HTTP-Requests. „Prüfung abschließen“ führt zum Abschluss. Die Prüfung bleibt nach der Umsetzung
   jederzeit über den Stepper erreichbar, auch nach dem Abschluss („Erneut prüfen“). Erfordert `PROJECT_DASHBOARD_DEV_CHECKS=1`;
   der Live-Browser zusätzlich das Python-Paket: `pip install playwright` und
   `PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright python3 -m playwright install --with-deps chromium`
   (`PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright` auch in `/etc/projekt-dashboard.env`, damit der Dienst-User den
   Browser findet). Nicht die Ubuntu-CLI `/usr/bin/playwright` (Paket `node-playwright`) verwenden – sie ist
   veraltet und bricht mit `TypeError: … is not a function` ab.
6. **Abschluss** – Kennzahlen, Commits, Branch-Vergleich, Pull Request und Entwicklungsprotokoll
   (`docs/ki-entwicklung/<datum>-<titel>.md` im Branch). Zusätzlich vergleicht die KI die umgesetzten Änderungen
   mit dem Projektwissen (Rohdatei und Wissensbereiche) und schlägt je Dokument und Abschnitt vor, Fakten zu
   ergänzen, zu aktualisieren, zu entfernen oder zu erwähnen. Jeder Vorschlag zeigt Begründung, bisherigen und neuen
   Text; der neue Text ist bearbeitbar. Vorschläge werden einzeln oder gesammelt übernommen bzw. abgelehnt und mit
   „Entscheidungen anwenden“ gespeichert – über die bestehenden Speicherwege mit Versionsverlauf. Geladen werden
   nur betroffene Dokumente; Rohdatei und Versionssicherungen laufen parallel, danach folgt ein einziger
   Projekt-Speichervorgang mit Server-Bestätigung. Eine Fortschrittsanzeige zeigt Phase, Zähler und Laufzeit und
   weist nach 5 Sekunden darauf hin, dass das Speichern länger dauert. „Neu prüfen“ wiederholt die Prüfung.

Zu jeder Entwicklung wird automatisch eine Aufgabe im Projekt angelegt und laufend aktualisiert: Analyse,
jeder Planschritt (mit wichtigen Dateien und Commit) und der Abschluss sind Teilaufgaben; dazu kommen Labels
(„KI-Entwicklung“ plus Schritt-Typen wie Feature/Tests), Aufwand aus den Schätzungen, Links zu Branch, Vergleich,
Commits, Pull Request und Protokoll sowie Hinweise (Plan, Fehler, Erkenntnisse). Die Aufgabe ist „In Arbeit“,
solange geplant oder umgesetzt wird bzw. die Umsetzung pausiert/fehlgeschlagen ist, „To Do“ bei wartendem Plan
und am Ende „Review“ (mit Pull Request) oder „Erledigt“. Im Dashboard unter „Projekt-Fortschritt“ zeigt die
Aufgabe den laufenden Prozess live (Phase/Schritt, Prozent, Laufzeit, Schrittliste, letzte Protokollzeilen) für
alle angemeldeten Nutzer, ohne Lauf den Grund (pausiert, Fehler mit Schritt, Plan wartet auf Freigabe).

Agentische Umsetzung (wie bei Copilot): Jeder Schritt arbeitet iterativ auf dem aktuellen Stand der Arbeitskopie.
Fehlt der KI der Inhalt einer Datei, fordert sie ihn an („BENÖTIGE DATEIEN: …“, bis zu zweimal je Schritt, nur
existierende Pfade), statt zu raten. Nicht passende SEARCH-Blöcke werden zuerst ohne Rücksicht auf Leerzeichen bzw.
Einrückung zugeordnet (der Ersatz wird an die Einrückung der Datei angepasst), dann über eine eindeutige, nahezu
identische Stelle (≥ 95 %). Passt nichts, nennt die Fehlermeldung die ähnlichste Stelle mit Zeilennummern. Schlagen
nur einzelne Blöcke fehl, werden die übrigen angewendet und die KI korrigiert nur die fehlgeschlagenen. Nach jedem
Anwenden werden geänderte Python-, JSON- und JavaScript-Dateien auf Syntaxfehler geprüft (nur Parser bzw.
`node --check`, es wird nichts ausgeführt; bereits vorher vorhandene Fehler werden ignoriert). Syntaxfehler und
fehlgeschlagene Prüfbefehle behebt die KI gezielt auf dem aktuellen Stand, ohne den Schritt neu zu generieren.
Standardmäßig sind 3 Korrekturversuche je Schritt erlaubt.

Fokussierte Prompts: Das Projektwissen wird beim Planen in Abschnitte zerlegt (doppelte Abschnitte der Rohdatei nur
einmal). Jeder Umsetzungsschritt erhält nur die Abschnitte, die zu seinen Dateien, Bezeichnern und Fachbegriffen
passen. Seltene, spezifische Begriffe zählen mehr als allgemeine, deutsche Komposita werden erkannt, lange Abschnitte
auf die passenden Zeilen reduziert, dazu höchstens ein kurzer Abschnitt mit Code-Konventionen (Standard: bis
ca. 2.800 Zeichen statt eines festen Auszugs des gesamten Wissens). Betrifft kein Abschnitt den Schritt, wird kein
Projektwissen mitgesendet. Das Protokoll nennt je Schritt die gewählten Abschnitte. Analyse, Plan und
Plan-Überarbeitung nutzen dieselbe Auswahl bezogen auf Auftrag bzw. Änderungswunsch; der Gesamtauftrag erscheint in
Schritt-Prompts nur gekürzt als Hintergrund.

Robuste KI-Antworten: Jeder KI-Aufruf hat ein Kontextbudget (Ausgabe höchstens 45 % des eingestellten
Kontextfensters, Rest für den Prompt). Zu lange Prompts werden vor dem Senden abschnittsweise gekürzt (die längsten
Abschnitte zuerst, die Ausgabe-Anweisungen bleiben immer erhalten). Passen die Dateien eines Schritts nicht gemeinsam
in den Kontext, wird der Schritt in Teile mit eigenen Dateigruppen zerlegt. Der Antwortstrom wird laufend auf
Wiederholungsschleifen geprüft (gleiche Zeile, gleicher Block, gleicher Abschnitt) und bei einer Schleife sofort
abgebrochen. Abgeschnittene oder abgebrochene Antworten werden in Teilen fortgesetzt: Vollständige Änderungsblöcke
bleiben erhalten, die Fortsetzung erhält die Liste der bereits gelieferten Änderungen und liefert nur den Rest
(bis zu 6 Teile, Abbruch ohne Fortschritt). Abweichende Antwortformate werden toleriert: Code-Fences, Dateipfade ohne „DATEI:“ (z. B. als Überschrift oder
auf der Folgezeile), andere Markierungswörter (ORIGINAL/UPDATED), fehlende Endmarkierungen am Ende einer
vollständigen Antwort, Unified-Diffs und Code-Blöcke für neue Dateien. Enthält eine Antwort trotzdem keine
Änderungsblöcke, überträgt die KI sie zuerst in einem kurzen Formatkorrektur-Aufruf (Temperatur 0) in das
Änderungsformat; erst danach wird der Schritt neu generiert, dann mit den Formatregeln am Ende des Prompts.
Leere oder reine <think>-Antworten werden einmal direkt wiederholt.
Doppelte Änderungen werden zusammengeführt, identische fehlerhafte
Antworten nicht erneut angewendet. Meldet das Modell eine Kontextüberschreitung, wird der Prompt verkleinert und
erneut gesendet. Alle Eingriffe stehen im Protokoll.

Das Fenster lässt sich minimieren: Läufe arbeiten im Hintergrund weiter, eine Leiste unten rechts zeigt Phase und
Fortschritt. Sitzungen (Auftrag, Analyse, Plan, Notizen, vollständiges Protokoll) werden automatisch unter
`data/dev-sessions/` gespeichert und lassen sich über „Gespeicherte Entwicklungen“ wieder öffnen und fortsetzen.
Das Protokoll ist nach KI/Git/Dateien/Problemen filterbar, „Verbose“ zeigt vollständige Prompts und KI-Antworten.

**GitHub Copilot als Umsetzungs-KI:** Im Auftrag lässt sich unter „Umsetzung durch“ statt der Dashboard-KI
„GitHub Copilot“ wählen (Modell, „Copilot darf auf dem Server Befehle ausführen und aktiv prüfen“ – standardmäßig an).
Dann setzt der Copilot-Agent jeden
Planschritt selbst in der Arbeitskopie um: Er liest, durchsucht und bearbeitet Dateien wie in Copilot CLI. Studio
und Protokoll zeigen live jeden Werkzeugaufruf, jede Freigabe oder Ablehnung und seine Nachrichten. Anschließend
prüft das Dashboard Diff, Syntax und den optionalen Prüfbefehl; Fehler gehen als Folgeauftrag an dieselbe
Copilot-Sitzung. Commit, Push, Prüfung, Projektwissen-Abgleich und Abschluss bleiben beim Dashboard, Analyse und
Planung bei der Dashboard-KI.

Mit freigegebenen Befehlen prüft Copilot aktiv: Er führt Tests, Build und Linter aus, startet bei Bedarf lokale Server
(127.0.0.1, freier Port) und öffnet Oberflächen mit dem Werkzeug `browser_check` (Headless-Chromium auf dem Server:
Screenshot, sichtbarer Text, Konsolen-/JavaScript-/Netzwerkfehler). Temporäre Dateien wie Vorschauseiten legt er in
einem eigenen Scratch-Verzeichnis pro Lauf an (`data/dev-scratch/`, wird danach gelöscht, nie committet). In der
**Prüfung** kommt die Phase „Aktive Prüfung (Copilot)“ hinzu: Copilot prüft die laufende Anwendung des Prüfservers
mit Befehlen, HTTP-Anfragen und Browser, ohne Dateien der Arbeitskopie zu ändern (Schreiben dort ist gesperrt;
dennoch per Befehl veränderte Dateien werden zurückgesetzt), und liefert Befunde mit Schwere und Beleg. Freigegebene
Befunde ohne Korrekturblock behebt Copilot selbst („Von Copilot beheben“); das Dashboard prüft Syntax, committet und
startet die nächste Runde. Screenshots und Befehlsausgaben erscheinen in der KI-Live-Ausgabe.

**Spezialisierte Copilot-Agents** („Spezialisierte Agents einsetzen“, standardmäßig an): Jede Copilot-Phase führt ein
eigener Agent aus [`copilot_agents/`](copilot_agents/README.md) – angepasste Fassungen von Community-Agents aus
[github/awesome-copilot](https://github.com/github/awesome-copilot). Die **Umsetzung** übernimmt der Implementer
(SPEC → CODE → GATE → VERIFY, minimal-invasiv); schlagen Syntax oder Prüfbefehl fehl, wechselt dieselbe Sitzung zum
**Debugger** (reproduzieren, Ursache finden, gezielt beheben), der auch freigegebene Befunde korrigiert. Die
**aktive Prüfung** leitet der Reviewer (unabhängig, jeder Befund mit Beleg). Als Subagents kann der jeweilige
Hauptagent Debugger, Reviewer, einen Security-Reviewer (OWASP/LLM Top 10, nur lesend) und – mit `browser_check` – einen
Browser-Tester beauftragen; Start und Ergebnis erscheinen in der KI-Live-Ausgabe. Die Freigaberegeln unten gelten für
alle Agents gleichermaßen. Voraussetzungen auf dem Server:

- `pip install microsoft-copilot-sdk` (lädt beim ersten Start die Copilot-Laufzeit; vorab: `python3 -m copilot download-runtime`)
- GitHub CLI angemeldet (`gh auth login`) mit einem Konto mit Copilot-Abo; verwendet wird `gh auth token`
  (klassische `ghp_`-Tokens unterstützt Copilot nicht). Der Token verlässt den Server nicht.

Jede Copilot-Aktion läuft durch eine Freigaberegel: Lesen und Schreiben nur in der Arbeitskopie (nicht in `.git`,
keine `.env`-/Schlüsseldateien; in der Prüfung nur lesen, Schreiben nur im Scratch-Verzeichnis), Shell-Befehle nur
mit `PROJECT_DASHBOARD_DEV_CHECKS=1` und aktivierter Option, niemals verändernde Git-Befehle oder `sudo`; Webzugriffe
nur auf selbst gestartete lokale Server (nicht auf den Dashboard-Port), MCP-Server (auch der GitHub-MCP-Server) und das
Copilot-Gedächtnis sind gesperrt. Die Laufzeit erhält eine Umgebung ohne Secrets und Dashboard-Variablen und
speichert ihre Daten unter `data/copilot-home/`.

Jede Sitzung arbeitet in einem eigenen Klon unter `data/dev-workspaces/<sitzung>`. Commits landen ausschließlich
im separaten Arbeits-Branch, nie im Basis-Branch. Für Push und Pull Request wird ein GitHub Token benötigt
(Projekt, Mitarbeiterprofil oder zentraler Token). Prüfbefehle führen KI-generierten Code auf dem Server aus und
sind deshalb im Server standardmäßig aus; freischalten mit `PROJECT_DASHBOARD_DEV_CHECKS=1`. Das lokale Startskript
`scripts/start-lan-server.sh` setzt die Variable standardmäßig auf `1` (abschalten mit `PROJECT_DASHBOARD_DEV_CHECKS=0`).

### Projektwissen und Hosting

Auf dem Dashboard und der Projektseite zeigt jede Projektkarte bereits geschlossen Titel, Beschreibung, Planung, Aufgabenübersicht, Ansprechpartner, Fortschritt und Termine samt Wochenkalender sowie gegebenenfalls Branches und GitHub-Matrix. Bei genügend Platz stehen die Termine neben der Projektübersicht, sonst darunter. „Weitere Informationen anzeigen“ öffnet die zugehörigen Funktionen; der Bereich „Projektdetails“ ist zunächst geschlossen und lässt sich separat aufklappen. Das Dashboard bleibt dabei eine Leseansicht, Änderungen erfolgen auf der Projektseite.

In den Projektdetails sind Planung, Bewertung und Team sowie Umfang, Fristen, Aufwand und Aufgabenstatus getrennt gruppiert. Die Aufgabenliste lässt sich darunter öffnen; Aufgaben, Termine, Meilensteine und Fristen verwenden die entsprechenden Farben des Teamkalenders.

Im rechten Bereich der Projektkarte führen Verwalten-Schaltfläche und Projektinformationen direkt zu den übrigen Projektinformationen. Im Dashboard öffnet die Schaltfläche eine Leseansicht mit Anhängen, Secrets, Notizen, Links, Schmierzettel und .env-Inhalt; sensible Werte werden erst auf Wunsch angezeigt. Die Bearbeitung dieser Projektinformationen und der Hosting-Daten erfolgt auf der Projektseite. Hosting-Daten sind nach Server, Domain und DNS, SSL sowie Vertrag und Abrechnung gegliedert. Dort lassen sich unter anderem Anbieter, Tarif, Umgebung, Server, Registrar, Nameserver, DNS-Hinweise, Zertifikatsanbieter, Verlängerung, bezahlter Zeitraum, Rechnungsdatum, Betrag und Intervall manuell hinterlegen. Manuelle Termine werden innerhalb von 30 Tagen und nach Ablauf hervorgehoben.

Der Storage-Server prüft hinterlegte Live-URLs automatisch ungefähr alle fünf Minuten, solange er läuft. Angezeigt werden HTTP-Status, Antwortzeit, Zeitpunkt und die letzten Prüfungen; Fehler und veraltete Prüfungen erscheinen als Warnung. Bei erfolgreicher HTTPS-Zertifikatsprüfung werden Aussteller, Name, Gültigkeit und TLS-Version angezeigt; bei Prüfungsfehlern sind diese Angaben nicht verfügbar. Nur öffentliche HTTP(S)-Ziele ohne Zugangsdaten sind zulässig; private IP-Adressen und Weiterleitungen werden nicht angefragt. Ein Weiterleitungsstatus bedeutet nicht, dass das Ziel erreichbar ist. Der Verlauf umfasst höchstens 48 Prüfungen je Projekt und wird in SQLite gespeichert; JSON-Exporte und die Wiederherstellung nur des KV-Speichers enthalten diesen Verlauf nicht.

Die Projektauswahl auf Projektseite und Dashboard zeigt für jedes Projekt den Ansprechpartner, den Fortschritt sowie Live-Überwachung, Domain, DNS und SSL / TLS als kompakte Statusanzeigen. Fehlende oder veraltete Prüfungen sind entsprechend gekennzeichnet; ein aus der Live-URL abgeleiteter Host wird nicht als registrierte Domain ausgegeben.
Die Karten verwenden dieselben Projektfarben wie die Teamkalender-Legende; bei mehr Projekten als Legendenfarben wiederholen sich die Farben.

Sobald ein geprüfter öffentlicher Host vorliegt, ermittelt ein separater Hintergrundprozess automatisch DNS-Einträge des Hosts (A, AAAA, CNAME, MX, TXT, CAA), die zuständige DNS-Zone und Nameserver sowie Reverse-DNS für bis zu vier aufgelöste IP-Adressen. Dafür muss `dig` auf dem Storage-Server installiert sein. Für Registrierung und Registrar werden die IANA-RDAP-Zuordnung und die zuständige öffentliche RDAP-Registrierungsstelle abgefragt; bekannte Subdomains stammen aus den DNS-Antworten und aus Zertifikatstransparenz bei crt.sh. Dabei werden Host bzw. registrierte Domain an diese öffentlichen Dienste übermittelt. Zertifikatsnamen können veraltet sein und sind nicht auf DNS-Auflösung geprüft; Wildcard-Namen bleiben als solche gekennzeichnet. Die Listen sind auf jeweils 100 Namen begrenzt und keine vollständige Subdomain- oder Zonenliste. Der DNS-Anbieter wird nur bei bekannten Nameservern vermutet. Fehler und unvollständige Ergebnisse werden angezeigt; bei vorübergehendem Ausfall von RDAP oder Zertifikatstransparenz bleiben frühere Ergebnisse mit entsprechendem Hinweis erhalten. Die Ergebnisse werden in SQLite projekt- und URL-bezogen getrennt von manuellen Angaben gespeichert, nach 24 Stunden beziehungsweise bei Fehlern nach einer Stunde erneut abgefragt und bei URL-Wechsel nicht weiter angezeigt. JSON-Exporte und die Wiederherstellung nur des KV-Speichers enthalten sie nicht.

Die Kachel „Domain & DNS“ in der Hosting-Übersicht zeigt verfügbare manuelle oder automatisch ermittelte Angaben auch dann, wenn die Registrierung nicht ermittelt werden konnte; die vollständigen Ergebnisse und Fehler stehen im Bereich „Domain & DNS“.

Die Kacheln „Hosting & Server“ und „SSL / TLS“ zeigen die ermittelte IP beziehungsweise den Zertifikatsablauf direkt mit Prüfzeitpunkt an. Im Dashboard enthält „Hosting & Server“ außerdem Live-Status, Prüfverlauf, Screenshot und die verfügbaren Links; der Screenshot lässt sich vergrößern. Die DNS-IP kann zu einem Proxy oder CDN gehören und muss nicht die IP des Ursprungsservers sein. Manuell hinterlegte Server- und Zertifikatsdaten bleiben separat erhalten und werden nicht automatisch überschrieben.

Die bestehende Secret- und .env-Verwaltung speichert Inhalte unverschlüsselt, auch in Backups. Sie ist kein Passworttresor. Passwörter und Zugangsdaten sollten dort oder in URLs nicht hinterlegt werden; ein verschlüsselter Tresor erfordert eine HTTPS-Bereitstellung.

### 1) Ollama auf jedem Besucher-Rechner

„Ollama (lokal)“ prüft und nutzt ausschließlich `http://127.0.0.1:11434` beziehungsweise `http://localhost:11434` auf dem Rechner, auf dem der Browser läuft – nicht den Dashboard-Server. Der Browser ruft Ollama direkt auf und verarbeitet die Ergebnisse im Dashboard; Ollama muss dafür weder aus dem Internet noch vom Server erreichbar sein. Kein Zugriff oder eine Browser-Blockade wird als offline angezeigt; es erfolgt kein Server-Fallback.
In einem unsicheren Browser-Kontext (öffentliches HTTP) unterbleiben lokale Verbindungsversuche einschließlich der regelmäßigen Statusabfragen; stattdessen wird der HTTPS-Hinweis angezeigt. Tailscale-Instanzen bleiben unabhängig davon über den Dashboard-Server nutzbar.

Das Fragezeichen neben „KI-Schnittstelle“ (bei „Ollama (lokal)“) bzw. „Einrichtung & Prüfung“ in AI Conf öffnet den Dialog „Lokales Ollama einrichten“. Er prüft die folgenden Voraussetzungen automatisch auf dem aktuellen Gerät, kann die Browser-Berechtigung (erneut) anfragen und zeigt die Anleitung für `OLLAMA_ORIGINS` passend zum Betriebssystem mit der aktuellen Dashboard-Adresse.

Voraussetzungen je Endgerät:

1. **Dashboard über HTTPS öffnen:** `https://178.105.213.50/app.html`. Browser blockieren den Zugriff von `http://`-Seiten auf `127.0.0.1` grundsätzlich; über `http://` erscheint daher ein entsprechender Hinweis.
2. **Zertifikat einmalig als vertrauenswürdig installieren** (siehe unten).
3. **Browser:** Chrome, Edge oder Firefox. Beim ersten Zugriff fragt der Browser nach dem Zugriff auf Geräte im lokalen Netzwerk; diesen erlauben. Safari blockiert HTTP-Aufrufe an `127.0.0.1` von HTTPS-Seiten und wird für lokales Ollama nicht unterstützt.
4. **Ollama mit erlaubter Dashboard-Origin starten:** `OLLAMA_ORIGINS` muss die genaue Origin enthalten (Protokoll und gegebenenfalls Port, mehrere Werte kommasepariert). Sonst lehnt Ollama die Anfragen mit 403 ab.

```bash
ollama pull hf.co/HauhauCS/Qwen3.6-35B-A3B-Uncensored-HauhauCS-Aggressive:Q4_K_M
OLLAMA_ORIGINS="https://178.105.213.50" ollama serve
```

Ollama-App unter macOS (danach die App vollständig beenden und neu starten):

```bash
launchctl setenv OLLAMA_ORIGINS "https://178.105.213.50"
```

Windows (PowerShell; danach Ollama über das Tray-Symbol beenden und neu starten):

```powershell
setx OLLAMA_ORIGINS "https://178.105.213.50"
```

Die Modellkonfiguration wird zentral gespeichert. Im Routing-Modus „Automatisch nach Aufgabe“ verwendet lokales Ollama ein verfügbares Textmodell des aktuellen Endgeräts, wenn die zentral gewählten Modelle dort fehlen. Bei erzwungenem Primärmodell oder explizitem Fallback müssen die ausgewählten Modelle auf dem jeweiligen Gerät vorhanden sein.

#### HTTPS mit selbst signiertem Zertifikat

Auf dem Live-Server terminiert nginx HTTPS auf Port 443 (`/etc/nginx/conf.d/projekt-dashboard.conf`, gemeinsame Proxy-Regeln in `/etc/nginx/snippets/projekt-dashboard-locations.conf`); HTTP auf Port 80 und 8766 bleibt unverändert erreichbar. Das Zertifikat liegt unter `/etc/nginx/tls/` (privater Schlüssel nur für root lesbar), gilt für `178.105.213.50` und `100.115.87.89` und ist bis März 2029 gültig. Es ist ein reines Server-Zertifikat (`CA:FALSE`) und kann daher keine Zertifikate für andere Seiten ausstellen.

Installation auf einem Endgerät:

1. `http://178.105.213.50/projekt-dashboard.crt` herunterladen.
2. SHA-256-Fingerprint prüfen; er muss lauten:
   `31:5E:A7:F5:8A:3E:47:FC:34:D0:A8:D8:6D:CB:EE:87:90:AE:1C:A8:87:ED:20:6E:40:AA:0D:11:0E:32:47:CF`
   - macOS: `openssl x509 -in ~/Downloads/projekt-dashboard.crt -noout -fingerprint -sha256`
   - Windows (PowerShell): `(Get-PfxCertificate "$HOME\Downloads\projekt-dashboard.crt").GetCertHashString('SHA256')`
3. Als vertrauenswürdig installieren:
   - macOS: `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain ~/Downloads/projekt-dashboard.crt`
   - Windows (PowerShell als Administrator): `Import-Certificate -FilePath "$HOME\Downloads\projekt-dashboard.crt" -CertStoreLocation Cert:\LocalMachine\Root`
4. Browser vollständig neu starten und `https://178.105.213.50/app.html` öffnen; es darf keine Zertifikatswarnung erscheinen. Firefox übernimmt das Zertifikat unter macOS und Windows aus dem Systemspeicher.

Eine bloß weggeklickte Zertifikatswarnung reicht nicht zuverlässig, da Browser auf Seiten mit Zertifikatsfehlern Berechtigungen einschränken können. Wird das Zertifikat erneuert, ändert sich der Fingerprint, und es muss auf allen Geräten neu installiert werden. Die Session-Cookies erhalten bei Anmeldung über HTTPS automatisch das Flag `Secure`.

#### Ollama-Instanzen im Tailscale-VPN

Unter „KI-Schnittstelle" (AI Conf, Projektkarte, Aufgabendialog) können zusätzlich „Ollama (Tailscale 100.68.192.31)" und „Ollama (Tailscale 100.95.253.36)" gewählt werden. KI-Aufgaben laufen dann immer über den Storage-Server (Header `X-Ollama-Instance: tailscale` bzw. `tailscale-2`), der sie an `OLLAMA_TAILSCALE_URLS` (Standard `http://100.68.192.31:11434`) bzw. `OLLAMA_TAILSCALE_2_URLS` (Standard `http://100.95.253.36:11434`) weiterleitet (jeweils kommasepariert für Fallbacks). Voraussetzungen: Der Server-Rechner ist im Tailscale-Netz, und Ollama auf den Tailscale-Maschinen lauscht nicht nur auf Loopback (`OLLAMA_HOST=0.0.0.0:11434 ollama serve`). Modelle werden unter AI Conf je Instanz getrennt ausgewählt.

Die Auswahllisten und AI Conf prüfen die Instanzen alle 15 Sekunden. Die lokale Instanz zeigt „erreichbar“ oder „offline“, die Tailscale-Instanzen „frei“, „belegt (n aktiv)“ oder „offline“; AI Conf nennt zusätzlich, soweit abrufbar, die geladenen Modelle. „Belegt“ zählt die KI-Anfragen, die der Storage-Server gerade an die Tailscale-Instanz weiterleitet. Anfragen, die nicht über diesen Server laufen (z. B. direkt in Ollama oder über einen anderen Dashboard-Server), sind darin nicht enthalten.
### 2) Storage-Server starten

```bash
cd /Users/DNS/Projects/projekt-dashboard
python3 storage_server.py
```

Standard-Port ist 8766 (konfigurierbar ueber PROJECT_DASHBOARD_STORAGE_PORT).

Der Storage-Server stellt die KI-Endpunkte bereit und kann Anfragen an das konfigurierte Ollama weiterleiten. Bei lokal geöffnetem Dashboard spricht der Browser Ollama direkt an.

### 3) UI oeffnen

Beispiel:

- [http://127.0.0.1:8766/app.html](http://127.0.0.1:8766/app.html)

Bei lokalen Ollama-Anfragen erfolgt die Generierung im Browser; bei Remote-Zugriff kann sie über den Server weitergeleitet werden. Die fertige Wissensdatei wird unabhängig vom Anbieter auf dem Storage-Server gespeichert.

## Projektstruktur

```text
projekt-dashboard/
|- app.html
|- data.js
|- styles.css
|- theme-override.css
|- THEME-TOKENS-DARK.md
|- storage_server.py
|- dev_workspace.py
|- dev_runtime.py
|- dev_browser.py
|- modules/
|  |- app.js
|  |- analytics.js
|  |- calendar.js
|  |- dashboard.js
|  |- documentation.js
|  |- employees.js
|  |- healthcheck.js
|  |- integrations.js
|  |- kanban.js
|  |- labels.js
|  |- notifications.js
|  |- projects.js
|  |- dev-studio.js
|  |- quicktask.js
|  |- releases.js
|  |- search.js
|  |- sharing.js
|  |- sprint.js
|  |- standup.js
|  |- templates.js
|  |- timeline.js
|- data/
|  |- project-data.json
|  |- project-knowledge/
```

## Datenhaltung

- Primar ueber den Storage-Server (`/api/kv`) in `data/projekt-dashboard.sqlite`
- Data-Layer in [data.js](data.js) mit lokalem Spiegel und Remote-Snapshot
- Zusaetzlicher nativer Browser-LocalStorage-Mirror fuer Offline-/Ausfall-Faelle
- Automatischer API-Fallback fuer KV-Endpunkt (`/api/kv`, `127.0.0.1:8766`, `localhost:8766`)
- Automatische Restore-Fallbacks aus `data/projekt-dashboard.backup.json` bei leerem Datenbestand
- Export/Import als JSON direkt aus der Toolbar

Reset aller Daten ueber Browser-Konsole:

```js
window.DataLayer.resetAll()
```

## Technischer Stack

- HTML, CSS, Vanilla JavaScript (modular)
- Keine Build-Pipeline notwendig
- SQL.js wird fuer DB-bezogene Workflows eingebunden

## Verwandte Doku

- API: [API.md](API.md)
- Architektur: [ARCHITECTURE.md](ARCHITECTURE.md)
- Build-Hinweise: [BUILD.md](BUILD.md)
- Schema: [SCHEMA.md](SCHEMA.md)
- Changelog: [Changelog.md](Changelog.md)

## Lizenz

Eigenes Projekt, alle Rechte beim Autor.
