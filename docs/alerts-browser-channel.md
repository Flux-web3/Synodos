# Browser alert channel — permission lifecycle and delivery states (Build 4)

**Scope:** optional browser notifications through the **Notification API while a SYNODOS page is open**.
This is not Web Push: there is no push service, subscription, service-worker push handler, email or SMS.
Alerts are SYNTHETIC research alerts; nothing here places or suggests a real order.

## Four separate facts
| Fact | Where it lives | What it means |
| --- | --- | --- |
| **Eligible** | server, `alerts` row (`status = DELIVERED`) | The in-app alert exists for this user. Always the source of truth |
| **Queued** | job `alert:deliver` (outbox) | Delivery is pending; duplicate jobs create one alert (`dedupe_key`) |
| **API invoked** | `browser_status = API_INVOKED` | One client called `new Notification(...)` without an exception. **It does not mean the user saw it**; browsers and the OS may suppress it |
| **Denied / unavailable / skipped** | terminal `browser_status` values | No notification was requested, with the reason |

Unknown (`ATTEMPTING`) is shown as "outcome unknown", never as delivered.

## State model (migration 0014)
```
NOT_ATTEMPTED ──claim──▶ ATTEMPTING ──▶ API_INVOKED | FAILED
       └──────────────▶ PERMISSION_DENIED | PERMISSION_NOT_GRANTED | UNSUPPORTED
                        | SKIPPED_EXPIRED | SKIPPED_OPTED_OUT | SKIPPED_QUIET
                        | SKIPPED_RIGHTS | SKIPPED_SUPERSEDED
```
- The trigger `alerts_browser_status_guard` refuses every other transition (SQLSTATE 23514), so a later
  "granted" report cannot reopen an alert and nothing can move backwards.
- The Build 3 `SHOWN` value was retired and migrated to `API_INVOKED` (it overstated what is known).

## Protocol
1. `AlertNotifier` (mounted in the app shell) polls every 30 s, on `visibilitychange` and on
   `synodos:check-alerts`. It considers only alerts that arrived after the page loaded.
2. Immediately before display it re-reads `Notification.permission` and sends it:
   `POST /alerts/:id/browser-attempt {permission}`.
3. The server re-checks, in order: ownership (404 otherwise) → already decided → permission → expiry →
   in-app opt-out (all alerts or this kind) → quiet hours → superseded signal version → current source
   rights for the ALERT purpose. Only if all pass does a conditional
   `UPDATE … WHERE browser_status = 'NOT_ATTEMPTED'` grant `{invoke: true}` — to exactly one tab or device.
4. The client re-reads permission once more, calls the API, and reports `API_INVOKED` or `FAILED`
   (`POST /alerts/:id/browser-status`, accepted only from `ATTEMPTING`).

**Prompting:** `Notification.requestPermission()` runs only from the explicit "Allow browser notifications"
button. Nothing prompts on load, on a timer or after a denial.

**Permission refresh:** Permissions API `change` (where supported), `visibilitychange`, `focus`,
`pageshow`, and the read before every display. Browsers that do not fire `change` are still safe because of
the pre-display read.

## Evidence
| Layer | File | Covers |
| --- | --- | --- |
| API/DB | `apps/api/test/alerts-browser.test.ts` (13) | permission states and forward-only rule; DB guard; FAILED; 10-way race → one invoker; expiry; opt-out; quiet hours; rights revoked and restricted source; superseded version; cross-tenant 404; 6 concurrent delivery jobs → one alert |
| Browser | `apps/web/e2e/alerts-permissions.spec.ts` (14) | default/no prompt; grant by click; deny; revoke while open (change event); silent revoke; navigate away and back; reopen; unsupported; repeated changes; two tabs → one notification; opt-out; expired; quiet hours; real Chromium `grantPermissions`/`clearPermissions` |
| Mutation | [build4-hardening.md](build4-hardening.md) mutation log | MC1–MC5 (API) and WC1–WC4 (web) all killed |

Tests 1–13 use a deterministic fake `Notification`/`Permissions` installed before page scripts, because
headless Chromium cannot simulate a user changing site settings. Test 14 uses the real browser API.
They run in CI in the `web e2e` job.

## Not covered (manual)
Real OS-level suppression (Focus/Do Not Disturb), Safari/Firefox permission UIs, and mobile browsers.


## Known reliability follow-up — 27 November 2026

A code review after Build 4 identified a client retry gap that is **not fixed in Build 4**: `AlertNotifier` adds a new alert ID to its in-memory `seen` set before the `/alerts/:id/browser-attempt` request has returned. If that request fails before the server commits `NOT_ATTEMPTED → ATTEMPTING`, later polls in the same page session skip the alert, even though the server still considers it eligible. This can suppress a browser notification after a transient pre-commit failure.

The server-side conditional claim remains the cross-tab/device at-most-once control. A response lost after the server committed `ATTEMPTING` is ambiguous: a retry must not cause a second `Notification` invocation, and `ATTEMPTING` must not be automatically reset. A successful Notification API call followed by a failed status-report request also remains outcome-unknown and must never be invoked a second time. The initial page-load baseline remains intentional.

This gap is tracked for the next bounded reliability change and requires deterministic E2E coverage for pre-commit failure, post-commit response loss, status-report failure, permission change and concurrent tabs. No Web Push, retry queue or automatic `ATTEMPTING` takeover is introduced by this note.
