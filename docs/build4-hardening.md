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
See [pwa.md](pwa.md) and `apps/web/e2e/pwa-security.spec.ts`.

## G. Security/integrity regression
See the matrix in [security.md](security.md) (Build 4 section) and the mutation log below.

## Mutation log (Build 4)
Each mutant was applied to a copy, the relevant tests were run, and the original was restored from a backup copy, never from git.
