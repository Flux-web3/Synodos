# Build 4 — reliability, accessibility, product-boundary and release-readiness hardening

**Branch:** `feat/build4-hardening`, stacked on PR #7.
- PR #7: `feat/multi-market-platform` @ `1dd873a200f43068a2942ba61058ee53bb9cc467`, which stacks on #5 and #4.
- PR #6 (the owner's docs PR) is not touched.
- Nothing is merged or deployed.

**Boundaries kept:**
- Observe + Paper only; SYNTHETIC fixtures only.
- $0: local PostgreSQL 16 and existing GitHub CI.
- No real feeds, venue accounts, orders, signing, wallets or custody.

**Evidence labels used below:**
- *Implemented*
- *Tested and passed*
- *Tested and failed*
- *Not tested*
- *Blocked*
- *Inferred but not independently verified*

## A. PWA/offline product boundary
**Finding (case B).** DEC-016 keeps PWA installation/offline outside the current MVP. It is stated in:
- Notion 01, 06, 08, 17 and 19;
- the workspace home;
- the owner's PR #6.

No founder approval to change this is on record. The Build 3 implementation was therefore **isolated, not deleted**.

| Layer | State |
| --- | --- |
| Implemented capability | Yes: worker, manifest, offline page, install UI, cache hygiene |
| MVP requirement | No (DEC-016) |
| Status | Optional / deferred |
| Activation | `PWA_ENABLED=true` plus a founder release decision. Default **off** |

**When off:**
- no manifest link and no worker registration;
- `/sw.js`, `/manifest.webmanifest`, `/offline.html` and `/offline.css` return 404;
- the install section is hidden;
- a kill switch unregisters any worker left by an earlier build and deletes `synodos-*` caches.

**Offline paper refusal** and the offline banner stay on in both modes.

**Evidence:** `staging-gate.spec.ts` (default off; kill switch). Mutation MA1 is killed. *Tested and passed.*

**Docs reconciled** to the owner's wording where they overlap with PR #6:
- architecture-reconciliation;
- design 01, 07, 08, 09 and README;
- ADR-017 (and the ADR index), pwa.md, security.md and multi-market-platform.md.

## B. Queue fairness — hard invariant
**Defect found.** Claimers counted RUNNING jobs inside their own statement snapshot. With 4 processes and different kind filters or caps, 11 jobs ran against a cap of 4.

**Fix:** per-queue transactional advisory lock; live re-count under the lock; shared `queue_limits` table that fails closed; due-capped round-robin; reason codes. Design: ADR-016 Build 4 amendment.

**Evidence:**
- `fairness.test.ts`: 10 scenarios with real child processes and a commit-time overrun detector.
- Mutations MB1–MB3 killed.
- Stress runs (§E): 0 violations in every run.
- *Tested and passed.*

## C. Browser notification permission lifecycle
**Implemented:**
- a forward-only state model in the DB (migration 0014; trigger-enforced);
- a server-granted exclusive attempt per alert;
- permission re-read before display;
- prompts only on click.

`API_INVOKED` never means "seen". Spec: [alerts-browser-channel.md](alerts-browser-channel.md).

**Evidence:**
- `alerts-browser.test.ts`: 13 tests.
- `alerts-permissions.spec.ts`: 14 tests (CI).
- Mutations MC1–MC5 and WC1–WC4 killed.
- *Tested and passed.*

**Not tested:** OS-level suppression; Safari, Firefox and mobile permission UIs.

## D. Accessibility
**Fixes:** 12 defects fixed, including:
- an invisible "Mark read" button (1.4:1 contrast);
- offline data faded to 2.4:1;
- no skip link;
- every page titled "SYNODOS";
- focus lost after paper entry;
- keyboard-unscrollable tables.

**Evidence:**
- `accessibility.spec.ts`: 7 tests running axe, keyboard-only, landmarks, titles, 320 px reflow and reduced-motion checks.
- Mutations MD1–MD7 killed.
- *Tested and passed (automated).*

**Not tested:** the manual screen-reader matrix in [accessibility.md](accessibility.md).

## E. Reliability defect found by stress testing, and the stress profile
**Defect (fixed, `ebc8f49`).** Terminating database connections, or restarting PostgreSQL, **crashed the API and worker processes** with an unhandled pg `'error'` event. There were two paths:
1. A client checked out inside `withTransaction`/`withSnapshot` had no listener between statements.
2. pg-pool hands a released client to a caller waiting in `pool.connect()` after removing its idle listener. A FATAL already in the same socket read is emitted before that caller can attach one.

The second path was found by tracing listener history on the failing client.

**Fix:** every pool client keeps a lifetime error listener, and broken checked-out clients are destroyed on release.

**Evidence:** `db-resilience.test.ts` (3 tests); mutations ME1 and ME2 killed. *Tested and passed.*

Stress results are in [perf/README.md](perf/README.md) (Build 4 section).

## F. PWA/offline security regression
**Suite:** `apps/web/e2e/pwa-security.spec.ts`, 6 tests, run against the PWA-activated test server. It complements Build 3 journeys 10–16 (static-only cache, offline page, sign-out clearing, two accounts).

| Risk | Test | Result |
| --- | --- | --- |
| Previous session's caches survive sign-**in** | planted cache removed on sign-in | Tested and passed |
| Several tabs keep account data after sign-out | tab B ends on sign-in after tab A signs out; offline shows static page; no page or API entry cached | Tested and passed |
| Back button restores the previous account (bfcache) | Back after sign-out ends on sign-in with no account text | Tested and passed |
| Upgrade leaves old caches | new worker version activates and deletes `v1`; still static-only | Tested and passed |
| Interrupted update (HTTP 500, connection reset) breaks the app | old worker stays active, no waiting/installing worker, cache intact, fallback works | Tested and passed |
| Client-state manipulation creates, queues or replays a paper action | race (connectivity lost before React sees it): api() refuses before any request. DOM-enabled disabled button: React refuses. Lying `navigator.onLine`: network failure, no queue. After reconnect: no replay, no Background Sync tags, no IndexedDB, no queued keys, no server report | Tested and passed |

**Mutations:** MF1–MF3 killed. MF3 initially survived; see the log.

**Stability:** 6 tests × 3 repeats, all passed.

**Not tested:**
- Safari/Firefox service-worker behaviour;
- iOS home-screen installs;
- a true offline toggle once the context routes service-worker traffic, because Playwright does not apply `setOffline` to worker fetches after routing. That path is covered without routing by Build 3 journey 13.

## G. Security/integrity regression
| Control | Evidence (tests) | Mutation evidence |
| --- | --- | --- |
| Current rights at display, alert, paper entry and report | rights-current (13), alerts-browser (rights revoked) | M1–M3, MI1–MI2 (Build 3), MC1 |
| Fail closed: unknown fees, capability, instrument, stale data, closed or halted markets | domain risk + intel (new single-gate tests) | 28/28 risk gates; **8 survived before Build 4** |
| Immutable snapshots / report integrity | reports (tamper detection), db invariants | MG7 |
| Append-only history (listing versions, signal versions) — trigger layer for every role | platform, intel (owner-level checks added) | MG5, MG9 (survived before) |
| Lease tokens, stale workers | platform, fairness 3–5 | M5, M5b, M6 (Build 3); MB1–MB3 |
| Dead-letter audit | platform (operator CLI) | MG8 |
| Retention | platform, runtime-negative | Build 3 (runtime-negative 4 FAIL) |
| Cursors bound to filters | platform | M8 (Build 3), MG6 |
| Listing history / malformed items | platform catalogue | MG4 |
| Report before entry | trading "must be persisted before submission" | Sprint 0 + Build 2 (mutation-checked) |
| No hidden or dormant live path | **new** `no-live-path.test.ts`: pinned 17 mutating routes; no live/broker/wallet/signing route names; only the paper ExecutionPort; no signing/exchange libraries; no live config | MG11, MG12 |
| User isolation | trading, reports, platform, alerts-browser cross-tenant | M14 (Build 3), MG10 |
| Process survives DB loss | db-resilience (3) | ME1, ME2 |

**Gaps found and closed in Build 4:**
- unknown-fee and 8 other fail-closed risk gates had no detecting test;
- append-only triggers were only exercised through the privilege layer;
- the offline guard's integration was untested end to end.

## Mutation log (Build 4)
Each mutant was applied to a copy, the relevant tests were run, and the original was restored from a backup copy, never from git.

### B queue fairness (fairness.test.ts)
- MB1 per-queue claim lock removed (back to snapshot race): 2 failed (multi-process tests #1, #2) — repeated 3/3 runs
- MB2 shared DB limit ignored (process cap only): 8 failed
- MB3 running jobs not counted: 6 failed
### C alerts (alerts-browser.test.ts / alerts-permissions.spec.ts)
- MC1 rights not re-checked at display: 1 failed
- MC2 expiry not re-checked: 1 failed
- MC3 claim not exclusive: 1 failed (10-way race)
- MC4 in-app opt-out overridden: 1 failed (first attempt produced no result line; rerun with `false` guard)
- MC5 DB forward-only guard disabled: 1 failed (first attempt broke the migration itself; redone)
- WC1 client sends 'granted' without reading permission: 6 failed (E2E)
- WC2 client ignores server claim: 1 failed (two-tab test)
- WC3 automatic permission prompt on load: 1 failed
- WC4 permission state never refreshed after mount: 2 failed
- MA1 (web) PwaRegister no longer retires workers when flag off → kill-switch E2E FAILED (killed).
### D accessibility (accessibility.spec.ts) — all KILLED
- MD1 skip link hidden: 1 failed (keyboard journey)
- MD2 table regions never focusable: 1 failed (scrollable tables)
- MD3 offline content faded with opacity again: 1 failed (offline axe colour-contrast)
- MD4 route titles removed: 2 failed
- MD5 focus not moved to paper result: 2 failed
- MD6 inline links not underlined: 1 failed (link-in-text-block)
- MD7 auth main landmark removed: 1 failed
### E reliability (db-resilience.test.ts)
- ME1 checkout error listener removed (pre-fix pool.ts): unhandled 57P01 errors, run fails (killed)
- ME2 permanent per-client error listener removed: handoff test fails (killed)
### G security/integrity
- GAP FOUND: unknown-fee fail-closed had no test. Before Build 4, MG1 and MG2 SURVIVED the whole domain suite (149/149 passed).
- MG1 venue action ignores unknown fee schedule: killed by new intel test (1 failed)
- MG2 entry risk assumes fees known: killed by new risk test (1 failed)
- MG3 exit risk assumes fees known: killed by strengthened exit test (1 failed)
- Systematic risk-gate sweep (every add('CODE', cond) forced to true, one at a time, domain suite):
  BEFORE: 20 killed / 8 SURVIVED — entry MARKET_TRADABLE, INSTRUMENT_SUPPORTED, MARKET_NOT_PAST_CLOSE,
  ORDER_CAPABILITY, scalp EXIT_PLAN_DEFINED; exit MODE_PAPER_ONLY, QUOTE_FRESH (stale-present), ORDER_CAPABILITY
  (FEE_SCHEDULE_KNOWN entry/exit also survived before the fee tests).
  AFTER new single-gate tests: 28/28 KILLED. Script: `scripts/mutation/risk-gate-sweep.py`.
- MG4 malformed catalogue item not isolated: platform 8 failed (killed)
- MG5 listing-version append-only trigger disabled: SURVIVED at first (tests ran as the runtime role; the privilege layer alone rejected). Owner-level trigger check added → 1 failed (killed)
- MG6 cursor accepted under other filters: 1 failed (killed)
- MG7 tampered report snapshot reported VERIFIED: reports 1 failed (killed)
- MG8 dead-letter retry not audited as ops.jobs_requeued: 1 failed (killed)
- MG9 signal_versions append-only trigger disabled: SURVIVED at first (same reason as MG5). Owner-level check added → 1 failed (killed)
- MG10 report read not tenant-scoped: 1 failed (killed)
- MG11 hidden POST /orders/live route: no-live-path 2 failed (killed)
- MG12 unreviewed mutating route: no-live-path 1 failed (killed)
### F PWA security (pwa-security.spec.ts)
- MF1 worker activation keeps old caches: upgrade test 1 failed (killed)
- MF2 sign-in no longer clears caches: 1 failed (killed)
- MF3 api() offline guard removed: SURVIVED the first version of the test (React already blocks clicks on disabled
  controls, and Playwright emits no request event for offline-blocked requests). Added the realistic race
  (navigator.onLine false before React sees 'offline'; network reachable) → killed.

## Verification evidence (local, 26 Nov 2026)
| Gate | Result |
| --- | --- |
| `pnpm format:check`, `pnpm lint`, `pnpm typecheck` | Passed |
| Domain unit tests | 159/159 (14 files) |
| Venues tests | 14/14 |
| API integration (runtime role `synodos_app`) | 231/231 (18 files) |
| Script tests (`node --test`) | 26/26 |
| `pnpm build` | Passed |
| DB lockdown (`verify-lockdown.sql`) | OVERALL: PASS |
| Runtime negative (`verify-runtime-negative.sql`) | 58/58 PASS |
| Supabase-shaped emulation (non-superuser owner) | PASS: lockdown, 58/58, API 231/231, negative control rejected |
| Neon-shaped emulation | PASS: lockdown, 58/58, API 231/231, negative control rejected |
| API suite through PgBouncer (transaction mode) | 231/231 (caught a session-only startup parameter in a new test; fixed) |
| E2E HTTP mode | 70/70 |
| E2E embedded mode | 57 passed, 1 skipped (pre-existing: no API listener in that mode) |
| E2E embedded-staging (TLS verify-full, gate, two instances) | 8/8 (the expired throwaway TLS fixture was fixed to regenerate) |

**First hosted CI run** on head `ecb3c14`: [45883813110](https://github.com/Flux-web3/Synodos/actions/runs/45883813110).
- **Failed:** 2 E2E tests that depended on CI's headless-shell Chromium.
  - That build keeps `Notification.permission` at "denied" whatever is granted.
  - It throws "Background Sync is disabled".
- **Reproduced locally** with the pre-installed headless shell.
- **Fixed:**
  - the permission test now asserts the UI mirrors the browser's real state;
  - a disabled Background Sync counts as "nothing queued";
  - the upgrade test runs from the static offline page, which removes a hydration race.
- **Re-verified on the headless shell:** HTTP 70/70, embedded 57 (+1 pre-existing skip), PWA upgrade 6/6. MF1 was re-checked and is still killed.
- Hosted CI on the final head is recorded on the PR.


## Original Build 4 implementation-head CI — 26 November 2026

The final Build 4 implementation head before the 27 November documentation-only reconciliation was `24643e95b66b9a288baa99c0cb90ee79dd937478` on `feat/build4-hardening`, based on PR #7 at `1dd873a200f43068a2942ba61058ee53bb9cc467`. Its exact-head hosted CI [run 45886931635](https://github.com/Flux-web3/Synodos/actions/runs/45886931635) passed all three required jobs: integration/security/lockdown/emulation/pooler; E2E (HTTP 70/70, embedded 57 passed plus one pre-existing skip, embedded-staging 8/8); and full-history secret scan. This is historical evidence for the implementation head, not for later documentation commits. PR #8 remains open and unmerged; its current head and latest exact-head CI are maintained on the [PR page](https://github.com/Flux-web3/Synodos/pull/8). No merge, deployment, provisioning or spend occurred.

### Known browser-alert retry gap — not fixed by Build 4

A post-build review found that `apps/web/src/components/AlertNotifier.tsx` adds an alert ID to the local `seen` set before awaiting `/alerts/:id/browser-attempt`. If that request fails before the server commits the claim, the database remains `NOT_ATTEMPTED` but this page session will skip the ID on later checks. A transient pre-commit failure can therefore suppress an otherwise eligible browser notification for that session. Build 4's alert tests did not cover this failure mode; the 13 API and 14 E2E results above must not be read as proving retry recovery.

The database's exclusive claim remains the at-most-once authority. A lost response after a successful commit is ambiguous and must not trigger a second Notification API call; `ATTEMPTING` must not be reset automatically. A successful Notification API invocation followed by a failed outcome-report request must likewise never be invoked again. This is an open follow-up for a separate bounded reliability change, with no schema change or status takeover assumed.

## Build 5 follow-up (27–29 Nov 2026): browser alert retry safety

Separate branch `fix/browser-alert-retry-safety` (PR stacked on PR #8 at
`24643e95b66b9a288baa99c0cb90ee79dd937478`). This section adds to Build 4's record; it does not change what
Build 4 claimed at the time.

**Defect (in Build 4's AlertNotifier):**
- a new alert was marked `seen` before its claim request returned;
- a transient failure left it `NOT_ATTEMPTED` on the server but never retried in that page session.

**Reproduced first:** E2E tests A and D failed at the retry assertion on the unmodified Build 4 code; B and
E waited for a retry claim that never came. Commit `3ab03ff`.

**Fix:**
- an explicit per-alert client state (`baseline`, `claiming`, `retry`, `decided`, `invoked`);
- transient failures are retried through the same idempotent claim endpoint, no sooner than 30 s (then
  60 s, then 120 s);
- `invoked` is recorded before the Notification API call;
- `ATTEMPTING` is never reset.

No migration and no server change. Protocol: [alerts-browser-channel.md](alerts-browser-channel.md).

**Mutation log (Build 5):**

| Mutant | Result |
| --- | --- |
| B5-M1: alert treated as processed after a failed claim (the original defect) | 4 E2E failed (killed) |
| B5-M2: per-alert in-flight guard disabled | 1 failed (G) (killed) |
| B5-M3: second Notification call after a granted, reported attempt | 2 failed (killed) |
| B5-M4: client invokes when the server answers `ATTEMPTING` | 1 failed (B) (killed) |
| B5-M5 (first attempt): relaxing only the server's early return | **invalid, equivalent mutant**: the conditional `UPDATE … WHERE browser_status = 'NOT_ATTEMPTED'` still refused the re-grant, so 13 API and 7 E2E tests passed |
| B5-M5 (valid): server re-grants an `ATTEMPTING` claim (early return and conditional update both relaxed) | API 2 failed, E2E B failed (killed) |
| B5-M6: conditional claim update bypassed | API 1 failed (killed) |
| B5-M7: permission not re-read on retry (stale "granted") | 1 failed (D) (killed) |
| B5-M8: terminal server status ignored, invokes anyway | 4 failed (Build 4 tests 11–13 + Build 5) (killed) |
| B5-M9: terminal answer retried indefinitely | 2 failed (killed) |
| B5-M10: a failed outcome report leads to a second Notification call | 1 failed (C) (killed) |
| B5-M11 (extra): retry interval bypassed by events | 1 failed (A) (killed) |
