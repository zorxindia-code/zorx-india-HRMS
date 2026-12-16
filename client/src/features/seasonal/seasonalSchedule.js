/**
 * The ONE activation rule for the temporary Christmas / New Year themes.
 *
 * Inclusive local dates, in the viewer's configured time zone:
 *   christmas    16–30 Dec 2026
 *   newYearsEve  31 Dec 2026
 *   newYear       1 Jan 2027
 * From 2 Jan 2027 seasonFor() returns null forever, so every decoration,
 * greeting and colour override disappears with no deployment.
 */
export const SEASONS = Object.freeze({
  christmas: { start: '2026-12-16', end: '2026-12-30' },
  newYearsEve: { start: '2026-12-31', end: '2026-12-31' },
  newYear: { start: '2027-01-01', end: '2027-01-01' },
});

export const DEFAULT_TIME_ZONE = 'Asia/Kolkata';

// Same people as server/src/config/employeeTimeZones.js (by Employee _id, never
// by name). The auth payload carries no time zone, and this theme is frontend-only,
// so the two UAE-office employees are mirrored here for the seasonal clock only.
const EMPLOYEE_TIME_ZONES = Object.freeze({
  '6adf17303c9ddd5f303eef7a': 'Asia/Dubai', // MUHAMMED RIFAN
  '6b20078451cae0be11eaf4ac': 'Asia/Dubai', // NIDAL ALI NAJEEB
});

/** Asia/Dubai for the UAE office, Asia/Kolkata for everyone else (admins and signed-out included). */
export function timeZoneForUser(user) {
  const id = user?.employee?._id || user?.employee?.id;
  return (id && EMPLOYEE_TIME_ZONES[String(id)]) || DEFAULT_TIME_ZONE;
}

/** "YYYY-MM-DD" of an instant in `timeZone`, independent of the device's own zone. */
export function dateKeyIn(timeZone, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** 'christmas' | 'newYearsEve' | 'newYear' | null for a "YYYY-MM-DD" key. */
export function seasonFor(dateKey) {
  if (typeof dateKey !== 'string') return null;
  for (const [name, { start, end }] of Object.entries(SEASONS)) {
    if (dateKey >= start && dateKey <= end) return name;
  }
  return null;
}

/** Minutes `timeZone` is ahead of UTC at instant `ms` (Asia/Kolkata → 330, Asia/Dubai → 240). */
function offsetMinutes(timeZone, ms) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, Number(x.value)])
  );
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000) / 60000);
}

/** Epoch ms of local midnight that starts `dateKey` in `timeZone`. */
export function midnightIn(timeZone, dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  return guess - offsetMinutes(timeZone, guess) * 60000;
}

/** 1 Jan 2027 00:00 in the viewer's zone — the New Year's Eve countdown target. */
export function newYearInstant(timeZone) {
  return midnightIn(timeZone, SEASONS.newYear.start);
}

/** Milliseconds until the next local midnight in `timeZone` (when the season can change). */
export function msUntilNextMidnight(timeZone, now = new Date()) {
  const today = dateKeyIn(timeZone, now);
  const [y, m, d] = today.split('-').map(Number);
  const tomorrow = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  return Math.max(1000, midnightIn(timeZone, tomorrow) - now.getTime());
}

/**
 * Dev/test-only preview: `?season=christmas|newYearsEve|newYear|none` or
 * `?seasonDate=YYYY-MM-DD` (also window.__SEASON_TEST_DATE__). Never read by a
 * production build, so production always follows the real date.
 */
export function previewOverride(isProduction = import.meta.env?.MODE === 'production') {
  if (isProduction || typeof window === 'undefined') return null;
  const q = new URLSearchParams(window.location.search);
  const season = q.get('season');
  if (season === 'none') return { season: null };
  if (season && SEASONS[season]) return { season };
  const date = q.get('seasonDate') || window.__SEASON_TEST_DATE__;
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) return { season: seasonFor(date), dateKey: date };
  return null;
}

/** The season shown right now to a viewer in `timeZone`. */
export function currentSeason(timeZone, now = new Date(), override = previewOverride()) {
  if (override) return override.season;
  return seasonFor(dateKeyIn(timeZone, now));
}

const EFFECTS_KEY = 'zorx_seasonal_effects_off';

/** The viewer's "turn off festive effects" choice (a display preference only, no personal data). */
export function effectsDisabled() {
  try {
    return localStorage.getItem(EFFECTS_KEY) === '1';
  } catch {
    return false;
  }
}

export function setEffectsDisabled(off) {
  try {
    if (off) localStorage.setItem(EFFECTS_KEY, '1');
    else localStorage.removeItem(EFFECTS_KEY);
  } catch {
    // storage blocked: the choice lasts for this page only
  }
}

/** Phones with very little memory or CPU, or Data Saver on: static decorations only. */
export function isLowPowerDevice(nav = typeof navigator !== 'undefined' ? navigator : {}) {
  if (nav.connection?.saveData) return true;
  if (typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 2) return true;
  if (typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency <= 2) return true;
  return false;
}

const CELEBRATED_PREFIX = 'zorx_newyear_celebrated_';

/** The 1 Jan celebration plays once per browser for that day, never on later route changes. */
export function shouldCelebrate(dateKey) {
  try {
    return localStorage.getItem(CELEBRATED_PREFIX + dateKey) !== '1';
  } catch {
    return false; // storage blocked: skip rather than replay on every page
  }
}

export function markCelebrated(dateKey) {
  try {
    localStorage.setItem(CELEBRATED_PREFIX + dateKey, '1');
  } catch {
    // ignore
  }
}

/** "00d 05h 07m 09s" parts until `target`, clamped at zero. */
export function countdownParts(target, now = Date.now()) {
  const total = Math.max(0, Math.floor((target - now) / 1000));
  return {
    done: total === 0,
    hours: Math.floor(total / 3600),
    minutes: Math.floor((total % 3600) / 60),
    seconds: total % 60,
  };
}
