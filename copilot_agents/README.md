# Copilot-Agents der KI-Entwicklung

Spezialisierte Agents, die `dev_copilot.py` jeder Copilot-Sitzung der KI-Entwicklung als Custom Agents mitgibt.
Sie sind an das Dashboard angepasste Fassungen von Community-Agents aus
[github/awesome-copilot](https://github.com/github/awesome-copilot) (MIT, siehe `LICENSE.awesome-copilot`); die genaue
Quelle mit Commit steht im Feld `source` jeder Datei. Übernommen wurde die Methodik; entfernt wurde, was mit dem
Dashboard kollidiert (Orchestrator-Handoff, JSON-Ausgabe, eigene Berichtsdateien, Git, Issues).

| Datei | Hauptagent in Phase | Subagent in Phase |
|---|---|---|
| `implementer.agent.md` | Umsetzung (`implement`) | – |
| `debugger.agent.md` | Korrektur (`fix`) | Umsetzung, Korrektur |
| `reviewer.agent.md` | Aktive Prüfung (`verify`) | Umsetzung, Korrektur |
| `browser-tester.agent.md` | – | alle (nur mit `browser_check`) |
| `security-reviewer.agent.md` | – | alle |

## Format

```markdown
---
name: dashboard-<rolle>          # eindeutiger Agent-Name
display_name: Anzeigename
description: Wofür der Agent da ist (Copilot wählt Subagents danach aus)
primary: implement | fix | verify  # Phase(n), in denen er die Sitzung führt
subagent: implement, fix, verify   # Phase(n), in denen der Hauptagent ihn beauftragen kann
tools: view, glob, grep          # optional: erlaubte Werkzeuge (fehlt = alle)
browser: required                # optional: nur wenn browser_check verfügbar ist
source: URL(s) der Vorlage
---
Prompt (Markdown)
```

Unabhängig vom Agenten gilt für jede Werkzeugnutzung die Freigaberegel `decide_permission` (Arbeitskopie,
Prüfmodus schreibgeschützt, kein Git, keine Secrets). Neue `*.agent.md`-Dateien werden beim nächsten Copilot-Lauf geladen.
