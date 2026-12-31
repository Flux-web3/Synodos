# Merge runbook — PRs #4, #5, #7, #8, #9 and #11

> **Replaced on 31 December 2026** by [approvals and release sequence](../handover/release-approvals.md) and [reconciliation](../handover/github-reconciliation.md): new commits, and hosted
> CI runs again because the repository is public. Kept as the record of 30 December.

**Checked against GitHub on 22 Dec 2026. Nothing has been merged and no base has been changed.** Only the owner merges
(rule P7 in [branch-protection.md](branch-protection.md)).

**What follows after PR #11** (portfolio branch, then PR #10): [release candidate](release-candidate.md).

## 1. State

| PR | Head | Base | Conflicts with base | CI on that head | Dependency audit if CI ran today |
| --- | --- | --- | --- | --- | --- |
| #4 | `4e93100` | `main` (`ffc99cf`) | none | passed 23 Nov (45290221619) | **fails** |
| #5 | `02f67e5` | #4's branch | none | passed 24 Nov (45456750761) | **fails** |
| #7 | `1dd873a` | #5's branch | none | passed 25 Nov (45564381620) | **fails** |
| #8 | `b6baf8a` | #7's branch | none | passed 27 Nov (45995599045) | **fails** |
| #9 | `4249714` | #8's branch | none | passed 29 Nov (46308625759) | **fails** |
| #11 | see the PR | #9's branch | none | **has not run** (billing) | passes locally |

- Each head contains the one before it, and #11 contains all of them and `main`. Nothing is behind.
- **Why the audit fails:** new advisories for `cross-spawn` (1 critical, 2 high; a lint-only dependency) were published
  after those runs. The fix is `8866f31`, which only #11 has. The old green results are real, but cannot be repeated.
- No PR has a review or an unresolved review thread. `main` has **no branch protection and no rulesets**, so GitHub
  requires no check and would allow a merge with red or missing CI.
- **#6** (docs, based on #5) is not part of the chain. It conflicts with the finished stack in 7 documentation files.
  Close it, or rework it afterwards. **#10** is a separate draft and conflicts in `docs/perf/results/small.json`.

## 2. Choose a route

| | Route A: merge #11 only (recommended) | Route B: merge all six in order |
| --- | --- | --- |
| What reaches `main` | the same final files | the same final files |
| CI needed | one run, on the exact code that lands | one per PR and one on `main` after each |
| Audit failure | does not occur | blocks #4 to #9 until the lockfile fix is added to #4 |
| `main` in between | goes straight to the tested state | passes through five older states |
| Cost | one large diff to accept; the smaller PRs remain the place to review it | about 11 more CI runs |

Both were tried in a throwaway copy with merge commits: no conflicts, and the result was identical to #11's files. After
each step of route B, the files also equalled that PR's head. **Do not squash:** in route B the second PR already
conflicts in 4 files, and in route A the other five PRs would no longer be recognised as contained.

## 3. Before either route

1. Fix billing and get CI green on #11's head (§6).
2. Owner review of the build. ADR-005 was accepted on 22 Dec 2026 ([handover](build6-release-handover.md)).
3. Protect `main` if the account plan allows it: import
   [github-main-ruleset.json](github-main-ruleset.json) (steps in [branch-protection.md](branch-protection.md) §2). Its
   three check names match `ci.yml`. Otherwise follow the checks below by hand.
4. **Decide what a merge may deploy.** Since 22 Dec 2026 a Vercel project `synodos` is connected to this repository: every
   push to `main` starts a **production** deployment, and pushes to other branches normally start previews. Until hosting
   is ready ([hosting-configuration.md](hosting-configuration.md) §7), stop that in Vercel: project → **Settings → Build and
   Deployment → Ignored Build Step** → "Don't build anything" (same effect as `exit 0`). Once it is ready, apply the database migrations
   **before** merging: the new code needs migrations 0015 and 0016.

## 4. Route A

1. Open #11 → **Edit** → change the base to `main`. The description of the diff grows to the whole stack: expected.
2. A changed base does not start CI. Start it: **Actions → CI → Run workflow**, branch `feat/build6-close-paper-loop`.
3. Verify (§6, step 4) that all three jobs passed on the exact head.
4. **Create a merge commit.** Not squash, not rebase.
5. Verify `main`:
   ```bash
   git fetch origin
   git diff --stat origin/main <#11 head>     # must print nothing
   ```
6. Wait for `main`'s own CI run to pass. Then record the SHA in `docs/implementation-log.md`.
7. Change the base of #4, #5, #7, #8 and #9 to `main`. Each should then show no changes. Close any that GitHub does not
   mark as merged.

## 5. Route B

1. Put the lockfile fix on #4's branch first (`git cherry-pick 8866f31` applies cleanly there), and wait for CI.
2. For each PR, in the order #4, #5, #7, #8, #9, #11:
   1. change its base to `main` (not needed for #4); **merging it into the previous branch would not reach `main`**;
   2. merge `main` into its branch, so that CI runs on what will land;
   3. wait for the three checks on that new head;
   4. create a merge commit;
   5. wait for `main`'s CI to finish: a newer push cancels the run in progress.
3. Stop at the first red check. `main` then stays at the last good PR.

**Rolling back either route:** revert the merge commit through a new PR. If migrations 0015 and 0016 were already applied to
a database, an older build refuses to start on it: fix forward, or restore the backup taken before migrating.

## 6. Billing and the CI re-run

GitHub starts no job: *"recent account payments have failed or your spending limit needs to be increased"*. The two first
jobs are shown as failed with 0 steps, and the browser tests as skipped. **That is neither a pass nor a code failure.**

1. Sign in as the owner of the `Flux-web3` account → **Settings → Billing and licensing**.
2. Under payment information, fix the failed payment. If there is none, open the budgets/spending-limit page and raise the
   limit for **Actions** (the repository is private, so its runs use paid or included minutes).
3. Open #11 → **Checks** → newest **CI** run → **Re-run all jobs**. GitHub allows this for 30 days after the run was
   created; later, use **Actions → CI → Run workflow** on the branch.
   ```bash
   gh run list --repo Flux-web3/Synodos --workflow ci.yml --branch feat/build6-close-paper-loop --limit 1
   gh run rerun <run id> --repo Flux-web3/Synodos
   ```
4. Confirm that it really ran, on the right commit:
   ```bash
   SHA=$(gh api repos/Flux-web3/Synodos/pulls/11 --jq .head.sha)
   gh api "repos/Flux-web3/Synodos/actions/runs?head_sha=$SHA" --jq '.workflow_runs[] | [.id, .run_attempt, .conclusion] | @tsv'
   gh api repos/Flux-web3/Synodos/actions/runs/<run id>/jobs --jq '.jobs[] | [.name, .conclusion, (.steps | length)] | @tsv'
   ```
   All three jobs must say `success` with **more than 0 steps**.
5. If they still show 0 steps, billing is not fixed yet. If a job has steps and fails, it is a real failure: do not merge.
