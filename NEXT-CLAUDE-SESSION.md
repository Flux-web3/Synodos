# For the next Claude session

State of 1 January 2027. Read `CLAUDE.md` and [HANDOVER.md](HANDOVER.md) first. Check facts again; do not trust this page for things that change.

## 1. Look at this first

```bash
git fetch origin && git branch -a && git worktree list && git status
git rev-parse origin/main origin/feat/build6-close-paper-loop
gh api "repos/Flux-web3/Synodos/pulls?state=open" --jq '.[]|[.number,.draft,.head.ref,.head.sha,.base.ref]|@tsv'
gh api "repos/Flux-web3/Synodos/actions/runs?per_page=5" --jq '.workflow_runs[]|[.id,.name,.head_branch,.conclusion]|@tsv'
```

- `origin/feat/build6-close-paper-loop` is `4d734915…`: PR #11 was not pushed yet. It is `54caecea…`: step 2 of the [sequence](docs/handover/release-approvals.md) is done.
- Step 0 is done (1 January 2027): every branch of section 4 is in your history, even where GitHub has no branch of that name. Make the names:

```bash
git merge-base --is-ancestor 5626623243bff5253fccd3f6c8cbb321cb2bbb3c origin/handover/2027-01-01 && echo complete
git branch fix/settlement-and-test-safety        54caecea56d37ed709dd78c6ab94f3a7425ecbc4
git branch integration/portfolio-2026-12-31      b5be01fef47f97422ae8ac1a44ba0b964c93e118
git branch fix/pr10-migrations                   6d5eb371e34333a30aed4ee4224d417e1f948c5e
git branch candidate/2027-01-01                  a1add25eae40d33053efe94cf07660eac6c5439e
git branch integration/redesign-2027-01-01       5626623243bff5253fccd3f6c8cbb321cb2bbb3c
```

- Read the Notion page *21 — Handover, Release Status & Continuity* too. Keep both up to date ([policy](docs/handover/documentation-policy.md)).

## 2. Complete

Build 6 (paper execution, settlement, scoring); kill switch; portfolio and reports; shared order books; corrections of PR #10; merge of all of it in both orders; the redesign on top of it;
local tests ([results](docs/handover/verification.md)).

## 3. Not complete

A green hosted CI run, every merge, hosting, a worker host, real data, and a private lasting place for the archives
([transfer checklist](docs/handover/transfer-checklist.md): do its section 4 first). Defects: [outstanding work](docs/handover/outstanding-work.md); note D12, a browser test that hung once.

## 4. Authoritative branches

| Branch | Commit |
| --- | --- |
| `fix/settlement-and-test-safety` (PR #11, corrected) | `54caecea56d37ed709dd78c6ab94f3a7425ecbc4` |
| `integration/portfolio-2026-12-31` | `b5be01fef47f97422ae8ac1a44ba0b964c93e118` |
| `fix/pr10-migrations` (PR #10, corrected) | `6d5eb371e34333a30aed4ee4224d417e1f948c5e` |
| `candidate/2027-01-01` (tested result) | `a1add25eae40d33053efe94cf07660eac6c5439e`, tree `8cfe588c4b3b636e886bafdd44b77e4270b0e442` |
| **`integration/redesign-2027-01-01`** (newest tested result: candidate plus redesign) | `5626623243bff5253fccd3f6c8cbb321cb2bbb3c`, tree `7a6036f017146e87f0081bf26d6a8fef4b0f1609` |
| `handover/2027-01-01` | the line above plus these documents; `handover/2026-12-31` is its older state |

## 5. Workers

**Active: none.** GitHub's daily staging check starts and is always skipped. The Vercel cron is configured and never runs. Do not start workers for
production. [Inventory](docs/handover/worker-inventory.md).

**Data that must stay:** the 44 databases, the original cluster (off) and all archives ([runbook](docs/handover/runbook.md) sections 3 and 4).

## 6. Approvals still needed

Each push except `handover/2027-01-01`, which is done; the private place for the archives ([assessment](docs/handover/archive-assessment.md)); change of PR #11's base; every merge; Vercel settings; `main` protection; deployment; new migrations; real sources.
[Register](docs/handover/release-approvals.md). Approval in an earlier session is not approval now, unless the owner says so.

## 7. The next task

**Get PR #11 green on GitHub.** After the owner's approval of base change and push:

```bash
gh api -X PATCH repos/Flux-web3/Synodos/pulls/11 -f base=main
git push origin fix/settlement-and-test-safety:feat/build6-close-paper-loop    # never --force
```

The PgBouncer correction is proven only when this run passes that step. Then check the run on `54caecea56d37ed709dd78c6ab94f3a7425ecbc4`: three jobs `success`, each with steps, 0 failed and 0 flaky browser tests. Examine a red job; do not
repeat it until it is green. Report, and wait for the owner's merge. Without the approval there is no local task that the
release needs; the open decisions are in [outstanding work](docs/handover/outstanding-work.md) section 2.

## 8. Do not

- start, change or delete the original PostgreSQL cluster or any of the 44 databases, or clean up databases by name;
- run tests, load or mutation scripts without an explicit throwaway server ([runbook](docs/handover/runbook.md) section 1);
- run CI again on `4d734915…`: it lacks the corrections and fails at the same step;
- merge `claude/keen-cerf-d2a1lv` itself: 21 files conflict. They are solved in `integration/redesign-2027-01-01`;
- use the replaced candidates or `2e71f04` (a rule for outages that does not work);
- force-push, squash, or change commits that exist on GitHub;
- edit an applied migration;
- rebuild finished work, or bring back live trading, PDF export or PWA without a decision;
- mark Notion tasks Done, or call local tests "CI passed";
- commit secrets: **the repository is public.**
