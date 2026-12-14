/**
 * Runs `load` every `intervalMs` while the page is visible. While the tab is hidden
 * (another tab, phone screen off, app in the background) nothing is requested; on
 * coming back, `load` runs at once if a refresh was missed, then the interval resumes.
 * Returns a stop function. `doc`/`timers` are injectable for tests.
 */
export function startVisiblePolling(load, intervalMs, { doc = typeof document !== 'undefined' ? document : null, timers = globalThis, now = Date.now } = {}) {
  let id = null;
  let last = now();
  const run = () => {
    last = now();
    load();
  };
  const start = () => {
    if (id === null) id = timers.setInterval(run, intervalMs);
  };
  const pause = () => {
    if (id !== null) timers.clearInterval(id);
    id = null;
  };
  const onVisibility = () => {
    if (doc.visibilityState === 'hidden') return pause();
    if (now() - last >= intervalMs) run();
    start();
  };
  if (!doc || doc.visibilityState !== 'hidden') start();
  doc?.addEventListener('visibilitychange', onVisibility);
  return () => {
    pause();
    doc?.removeEventListener('visibilitychange', onVisibility);
  };
}
