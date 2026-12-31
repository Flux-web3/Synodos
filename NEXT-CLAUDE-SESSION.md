# For the next Claude session

State of 31 December 2026. Read `CLAUDE.md` and [HANDOVER.md](HANDOVER.md) first. Check facts again; do not trust this page for things that change.

## 1. Look at this first

```bash
git fetch origin && git branch -a && git worktree list && git status
git rev-parse origin/main origin/feat/build6-close-paper-loop
gh api "repos/Flux-web3/Synodos/pulls?state=open" --jq '.[]|[.number,.draft,.head.ref,.head.sha,.base.ref]|@tsv'
gh api "repos/Flux-web3/Synodos/actions/runs?per_page=5" --jq '.workflow_runs[]|[.id,.name,.head_branch,.conclusion]|@tsv'
```

- `origin/feat/build6-close-paper-loop` is `4d734915…`: nothing was pushed yet. It is `54caecea…`: step 2 of the [sequence](docs/handover/release-approvals.md) is done.
- **If the branches of section 4 are missing,** they are only in the owner's archive. Ask for `synodos-owner-handover-2026-12-31.tar.gz`, check it, then:

```bash
sha256sum -c synodos-owner-handover-2026-12-31.sha256 && tar xzf synodos-owner-handover-2026-12-31.tar.gz
git fetch synodos-owner-handover/synodos-all-branches.bundle 'refs/heads/*:refs/heads/restored/*'
git rev-parse restored/candidate/2026-12-31e   # b328fe427f634c643a7e2672e2f51eac8b36a950
```

## 2. Complete

Build 6 (paper execution, settlement, scoring); kill switch; portfolio and reports; shared order books; corrections of PR #10; merge of all of it in both orders;
local tests ([results](docs/handover/verification.md)).

## 3. Not complete

A green hosted CI run, every merge, hosting, a worker host, real data, the merge of the redesign. Defects: [outstanding work](docs/handover/outstanding-work.md); note D12, a browser test that hung once.

## 4. Authoritative branches

| Branch | Commit |
| --- | --- |
| `fix/settlement-and-test-safety` (PR #11, corrected) | `54caecea56d37ed709dd78c6ab94f3a7425ecbc4` |
| `integration/portfolio-2026-12-31` | `b5be01fef47f97422ae8ac1a44ba0b964c93e118` |
| `fix/pr10-migrations` (PR #10, corrected) | `15c2ecab45c1ebb6d7d39e6ad8dafe55311766af` |
| `candidate/2026-12-31e` (tested result) | `b328fe427f634c643a7e2672e2f51eac8b36a950`, tree `70a7511aca80a6bb85f58170003de97d240afdcd` |
| `handover/2026-12-31` | candidate plus these documents |

## 5. Workers

**Active: none.** GitHub's daily staging check starts and is always skipped. The Vercel cron is configured and never runs. Do not start workers for
production. [Inventory](docs/handover/worker-inventory.md).

**Data that must stay:** the 44 databases, the original cluster (off) and all archives ([runbook](docs/handover/runbook.md) sections 3 and 4).

## 6. Approvals still needed

Push; change of PR #11's base; every merge; Vercel settings; `main` protection; deployment; new migrations; real sources.
[Register](docs/handover/release-approvals.md). Approval in an earlier session is not approval now, unless the owner says so.

## 7. The next task

**Get PR #11 green on GitHub.** After the owner's approval of base change and push:

```bash
gh api -X PATCH repos/Flux-web3/Synodos/pulls/11 -f base=main
git push origin fix/settlement-and-test-safety:feat/build6-close-paper-loop    # never --force
```

The PgBouncer correction is proven only when this run passes that step. Then check the run on `54caecea56d37ed709dd78c6ab94f3a7425ecbc4`: three jobs `success`, each with steps, 0 failed and 0 flaky browser tests. Examine a red job; do not
repeat it until it is green. Report, and wait for the owner's merge. Without the approval, the next local task is number 4 in
[outstanding work](docs/handover/outstanding-work.md) section 4: the redesign.

## 8. Do not

- start, change or delete the original PostgreSQL cluster or any of the 44 databases, or clean up databases by name;
- run tests, load or mutation scripts without an explicit throwaway server ([runbook](docs/handover/runbook.md) section 1);
- run CI again on `4d734915…`: it lacks the corrections and fails at the same step;
- use the replaced candidates or `2e71f04` (a rule for outages that does not work);
- force-push, squash, or change commits that exist on GitHub;
- edit an applied migration;
- rebuild finished work, or bring back live trading, PDF export or PWA without a decision;
- mark Notion tasks Done, or call local tests "CI passed";
- commit secrets: **the repository is public.**
