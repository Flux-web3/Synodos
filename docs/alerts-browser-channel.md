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

## Protocol (corrected in Build 5)
1. `AlertNotifier` (mounted in the app shell) checks every 30 s, on `visibilitychange` and on
   `synodos:check-alerts`.
   - Alerts already present when the page loads are its **baseline** and are never notified by that page.
   - Only alerts that arrive afterwards get a first attempt.
2. For a new alert it reads `Notification.permission` **for this attempt** and sends it:
   `POST /alerts/:id/browser-attempt {permission}`.
3. The server re-checks, in order:
   1. ownership (404 otherwise);
   2. already decided;
   3. permission;
   4. expiry;
   5. in-app opt-out (all alerts or this kind);
   6. quiet hours;
   7. superseded signal version;
   8. current source rights for the ALERT purpose.

   Only if all pass does a conditional `UPDATE … WHERE browser_status = 'NOT_ATTEMPTED'` grant
   `{invoke: true}`, to exactly one tab or device.
4. The client re-reads the permission once more, calls the Notification API, and reports `API_INVOKED` or
   `FAILED` (`POST /alerts/:id/browser-status`, accepted only from `ATTEMPTING`).

### Per-alert client state (in memory; nothing in localStorage, IndexedDB or a service-worker queue)
| State | Meaning | Next |
| --- | --- | --- |
| `baseline` | present at page load | never notified by this page |
| `claiming` | claim request in flight | no second request from this page (the in-flight guard) |
| `retry` | the claim request failed transiently; the outcome is **not** known | the same claim endpoint again, no sooner than the retry time |
| `decided` | the server answered `invoke: false` (claimed elsewhere, `ATTEMPTING`, or terminal), or a permanent 4xx | nothing more |
| `invoked` | this page held the attempt and called the API (`reported` true or false) | **never** called again |

### Failure handling
- **Missed-alert defect (Build 4):**
  - the old client added an alert to a `seen` set **before** the claim returned;
  - when the request failed (connection reset, 5xx), the alert stayed `NOT_ATTEMPTED` on the server but
    was never retried in that page session.

  Fixed in Build 5. The defect was reproduced by E2E test A before the fix.
- **Failed claim request = ambiguous outcome.**
  - A network error or 5xx does not prove the server did not commit.
  - The retry therefore goes through the same idempotent claim endpoint:
    - **Not committed:** the server grants once and the API is called once.
    - **Committed, response lost:** the server answers `{invoke: false, status: 'ATTEMPTING'}` and the
      client does nothing.
  - `ATTEMPTING` is never reset or taken over. The system cannot know whether the first client already
    called the API, so a takeover could duplicate a notification.
- **Retry policy:**
  - **Transient failures:** network failure, 5xx, 408 and 429.
  - **Timing:** the first retry is no sooner than 30 s (the poll interval), then 60 s, then every 120 s
    (capped). Events and visibility changes cannot bypass this.
  - **Stopping:** retries stop as soon as the server answers, or when the alert leaves the unread list
    (read, or older than the newest 20). Expiry is decided by the server (`SKIPPED_EXPIRED`, terminal).
  - **Never retried:** other 4xx, and `ATTEMPTING` or terminal answers.
- **The API succeeded but the outcome report failed:**
  - the page already recorded `invoked` before calling the API, so it never calls it again;
  - the server keeps `ATTEMPTING`, shown as "outcome unknown";
  - no automatic transition is made;
  - a later page load sees `ATTEMPTING` and does nothing.
- **Within one check:** each alert's failure is handled on its own; one failing alert no longer aborts the
  others.

**Prompting:** `Notification.requestPermission()` runs only from the explicit "Allow browser notifications"
button. Nothing prompts on load, on a timer or after a denial.

**Permission refresh:** Permissions API `change` (where supported), `visibilitychange`, `focus`,
`pageshow`, and the read before every display. Browsers that do not fire `change` are still safe because of
the pre-display read.

## Evidence
| Layer | File | Covers |
| --- | --- | --- |
| API/DB | `apps/api/test/alerts-browser.test.ts` (13) | permission states and forward-only rule; DB guard; FAILED; 10-way race → one invoker; expiry; opt-out; quiet hours; rights revoked and restricted source; superseded version; cross-tenant 404; 6 concurrent delivery jobs → one alert |
| Browser | `apps/web/e2e/alerts-permissions.spec.ts` (14 + 7 in Build 5) | default/no prompt; grant by click; deny; revoke while open (change event); silent revoke; navigate away and back; reopen; unsupported; repeated changes; two tabs → one notification; opt-out; expired; quiet hours; real Chromium `grantPermissions`/`clearPermissions` |
| Browser, Build 5 | same file, tests A–G | A: a claim aborted before the API is retried after 30 s and notifies once. B: committed claim, lost response → never notified, `ATTEMPTING` kept. C: API invoked, report failed → never invoked again. D: permission revoked before the retry → `PERMISSION_DENIED`, no more retries. E: two tabs, one transient failure → one notification. F: page-load baseline kept. G: one in-flight claim per alert per page |
| Mutation | [build4-hardening.md](build4-hardening.md) mutation log | MC1–MC5 (API) and WC1–WC4 (web) all killed; Build 5 B5-M1–M11 all killed |

Tests 1–13 use a deterministic fake `Notification`/`Permissions` installed before page scripts, because
headless Chromium cannot simulate a user changing site settings. Test 14 uses the real browser API.
They run in CI in the `web e2e` job.

## Not covered (manual)
Real OS-level suppression (Focus/Do Not Disturb), Safari/Firefox permission UIs, and mobile browsers.


## Known reliability follow-up — 27 November 2026

A code review after Build 4 identified a client retry gap that is **not fixed in Build 4**: `AlertNotifier` adds a new alert ID to its in-memory `seen` set before the `/alerts/:id/browser-attempt` request has returned. If that request fails before the server commits `NOT_ATTEMPTED → ATTEMPTING`, later polls in the same page session skip the alert, even though the server still considers it eligible. This can suppress a browser notification after a transient pre-commit failure.

The server-side conditional claim remains the cross-tab/device at-most-once control. A response lost after the server committed `ATTEMPTING` is ambiguous: a retry must not cause a second `Notification` invocation, and `ATTEMPTING` must not be automatically reset. A successful Notification API call followed by a failed status-report request also remains outcome-unknown and must never be invoked a second time. The initial page-load baseline remains intentional.

This gap is tracked for the next bounded reliability change and requires deterministic E2E coverage for pre-commit failure, post-commit response loss, status-report failure, permission change and concurrent tabs. No Web Push, retry queue or automatic `ATTEMPTING` takeover is introduced by this note.

> **Status update (29 November 2026):** the gap described in the note above is fixed in Build 5 (PR #9). See "Protocol (corrected in Build 5)" and "Failure handling" above, and the limitations below.

## Residual limitations (Build 5)
- **A lost outcome report leaves `ATTEMPTING` permanently.** The report is not retried; the state is
  honest ("outcome unknown").
- **Retry state is per page, in memory.** Two tabs that both fail transiently each retry on their own
  schedule; the server claim keeps them to one notification.
- **A transient failure during the page's first (baseline) check** delays the baseline. Alerts that arrive
  in that gap become part of the baseline, so they appear in the inbox but are not browser-notified by that
  page. This is unchanged from Build 4 and is consistent with the page-load policy.
