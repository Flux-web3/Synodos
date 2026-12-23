// Installable-app (PWA) activation. The capability is implemented (ADR-017) but is NOT part of the current
// MVP release scope (DEC-016; owner decision pending), so it is OFF unless PWA_ENABLED=true is set on the
// web runtime. When off: no manifest link, no service-worker registration, PWA files answer 404, and any
// worker left by an earlier activated build is unregistered and its caches cleared. Offline refusal of
// paper actions and the offline banner are safety behaviour of the web app and stay on in both modes.
export const pwaEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.PWA_ENABLED === 'true';

/** Files that exist only for the installable app (icons stay: they double as the favicon). */
export const PWA_ONLY_FILES = ['/sw.js', '/manifest.webmanifest', '/offline.html', '/offline.css'];
