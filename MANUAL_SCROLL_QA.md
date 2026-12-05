# Manuelle Qualitätssicherung: Scroll-Position und Bereichsauswahl nach Seiten-Reload

Diese Anleitung beschreibt, wie das Feature zur Wiederherstellung der Scroll-Position und des zuletzt aktiven Bereichs nach einem Seiten-Reload im Projekt-Dashboard getestet wird.

## Testumgebung

- Lokale Entwicklungsumgebung oder Staging-Server mit aktiviertem Scroll-Position-Feature
- Moderner Browser (Chrome, Firefox, Edge oder Safari)
- Zugriff auf ein Projekt mit mehreren Bereichen (z.B. Wissen, Aufgaben, Dateien)

---

## Testfälle

### 1. Scroll-Position nach Seiten-Reload

**Schritte:**
1. Öffne das Projekt-Dashboard und wähle ein beliebiges Projekt aus.
2. Scrolle in der Projektansicht (z.B. im Bereich "Wissen" oder "Aufgaben") deutlich nach unten, so dass ein Abschnitt nicht mehr im sichtbaren Bereich ist.
3. Merke dir die sichtbare Überschrift oder den Abschnitt.
4. Führe einen Seiten-Reload (F5 oder Strg+R) durch.
5. Beobachte, ob nach dem Reload die Seite automatisch wieder an die vorherige Scroll-Position springt.

**Erwartetes Ergebnis:**  
Die Seite scrollt nach dem Reload automatisch zu dem Abschnitt, der vor dem Reload sichtbar war.

---

### 2. Bereichsauswahl nach Seiten-Reload

**Schritte:**
1. Öffne ein Projekt und wechsle in einen anderen Bereich, z.B. von "Wissen" zu "Aufgaben" oder "Dateien".
2. Scrolle ggf. im neuen Bereich nach unten.
3. Führe einen Seiten-Reload durch.
4. Beobachte, ob nach dem Reload der gleiche Bereich (z.B. "Aufgaben") wieder aktiv ist und die Scroll-Position erhalten bleibt.

**Erwartetes Ergebnis:**  
Nach dem Reload ist derselbe Bereich wie vor dem Reload aktiv und die Scroll-Position stimmt mit der vorherigen überein.

---

### 3. Wechsel zwischen verschiedenen Projekten

**Schritte:**
1. Öffne Projekt A, scrolle in einem Bereich nach unten.
2. Wechsle zu Projekt B, scrolle dort ebenfalls in einem Bereich nach unten.
3. Wechsle zurück zu Projekt A.
4. Führe einen Seiten-Reload durch.
5. Beobachte, ob die Scroll-Position und der Bereich von Projekt A wiederhergestellt werden.

**Erwartetes Ergebnis:**  
Die Scroll-Position und der aktive Bereich werden pro Projekt korrekt gespeichert und wiederhergestellt.

---

### 4. Verhalten bei deaktiviertem LocalStorage

**Schritte:**
1. Öffne die Entwicklertools des Browsers und deaktiviere LocalStorage (z.B. im privaten Modus oder durch gezielte Einstellungen).
2. Wiederhole die Schritte aus Testfall 1 und 2.

**Erwartetes Ergebnis:**  
Die Seite startet nach Reload immer oben und im Standardbereich. Es treten keine Fehler oder Abstürze auf.

---

### 5. Grenzfälle

- **Sehr schnelles Scrollen und Reload:**  
  Scrolle sehr schnell und führe sofort einen Reload durch. Die Position sollte trotzdem möglichst genau wiederhergestellt werden.
- **Bereich mit dynamisch nachgeladenen Inhalten:**  
  Teste das Verhalten in Bereichen, die nachträglich Inhalte laden (z.B. große Listen). Die Scroll-Position sollte nach vollständigem Laden wiederhergestellt werden.

---

## Hinweise zur Fehlerdokumentation

- Notiere Abweichungen vom erwarteten Verhalten, inklusive Browser, Betriebssystem und ggf. Konsolen-Fehlermeldungen.
- Bei Problemen mit der Wiederherstellung der Scroll-Position prüfe, ob dynamische Inhalte vollständig geladen wurden, bevor gescrollt wird.

---

## Abschluss

Wenn alle Tests erfolgreich sind, ist das Feature zur Wiederherstellung der Scroll-Position und Bereichsauswahl korrekt implementiert.
