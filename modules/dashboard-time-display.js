/**
 * Module: Dashboard Time Display
 *
 * Implementiert die Anzeige der aktuellen Uhrzeit in der Sidebar-Footer-Position.
 *
 * @module dashboard-time-display
 */

import { formatTime } from './dashboard.js';

/**
 * Konfiguration für die Uhrzeit-Anzeige
 *
 * @typedef {Object} TimeDisplayConfig
 * @property {string} format - Format der Zeit (z.B. "HH:MM Uhr" oder "HH:MM")
 * @property {string} timezone - Zeitzone (z.B. "Europe/Berlin")
 * @property {boolean} showSeconds - Ob Sekunden angezeigt werden (false für Standard)
 */

/**
 * Haupt-Export für die Uhrzeit-UI
 *
 * @returns {HTMLElement} Der DOM-Element für die Uhrzeit-Anzeige
 */
export function createDashboardTimeDisplay(config = {}) {
  const {
    format = 'HH:MM Uhr',
    timezone = 'Europe/Berlin',
    showSeconds = false,
  } = config;

  // Hilfsfunktion: Zeitzone-Offset berechnen
  const getOffset = () => {
    const now = new Date();
    const offset = now.getTimezoneOffset() * 60000;
    return offset;
  };

  // Hilfsfunktion: Formatieren der Zeit
  const formatTimeString = (date) => {
    const hours = date.getHours();
    const minutes = date.getMinutes();
    const seconds = date.getSeconds();

    if (showSeconds) {
      return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
    }

    const hour = hours % 12 || 12;
    const minutes = minutes.toString().padStart(2, '0');

    return `${hour}:${minutes}`;
  };

  // Hilfsfunktion: HTML-Generierung
  const generateHTML = () => {
    const now = new Date();
    const timeString = formatTimeString(now);

    // HTML-Struktur
    return `
      <div class="dashboard-time-display">
        <span class="time-display-value">${timeString}</span>
        <span class="time-display-label">${format}</span>
      </div>
    `;
  };

  // DOM-Element erstellen
  const timeDisplayElement = document.createElement('div');
  timeDisplayElement.className = 'dashboard-time-display';
  timeDisplayElement.innerHTML = generateHTML();

  // Event Listener für Zeitänderung
  now.addEventListener('change', () => {
    const newTimeString = formatTimeString(now);
    const newTimeLabel = formatTimeString(now);

    // Update DOM
    timeDisplayElement.querySelector('.time-display-value').textContent = newTimeString;
    timeDisplayElement.querySelector('.time-display-label').textContent = newTimeLabel;
  });

  return timeDisplayElement;
}

export default createDashboardTimeDisplay;
