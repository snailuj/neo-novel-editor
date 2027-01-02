/**
 * Runs `keep` each time the page may be about to go for good: NEO's window closing, and a phone's
 * browser going behind another app, which is the last it may tell of.
 */
export function onLeaving(keep: () => void): void {
  window.addEventListener('beforeunload', keep);
  window.addEventListener('pagehide', keep);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') keep(); });
}
