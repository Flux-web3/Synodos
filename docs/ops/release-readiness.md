# Release readiness

> **Replaced on 31 December 2026** by [approvals and release sequence](../handover/release-approvals.md) and [reconciliation](../handover/github-reconciliation.md): new commits, and hosted
> CI runs again because the repository is public. Kept as the record of 30 December.

**30 December 2026. Not released, and nothing here approves a release.** Everything below was done locally: nothing was pushed, merged or deployed, and no setting was changed. Hosted CI has
never run on these commits. All data and outcomes are synthetic; no result says anything about forecasting performance.

Details and logs: [evidence](release-evidence.md), above all section 13. Order of the merges: [release candidate](release-candidate.md). Accounts: [hosted gates](hosted-release-gates.md).

## 1. Result

- **The code is ready for hosted CI.** All local checks pass on the exact commits below.
- **It is not ready to be merged.** GitHub billing blocks CI, Vercel still builds every push, and the owner has not reviewed the corrections.
- **One earlier claim was wrong and is corrected.** On 27 December we reported that the market resolver tells one silent market from an outage by asking for a market that does not exist. With the
  source the application really uses, it did not: an outage was reported as a successful run. Commit `f729663` replaces the rule. **It is new and needs your review.**

## 2. Commits

| | Full commit | On GitHub |
| --- | --- | --- |
| `main` | `ffc99cf0f444cf1930bb2470ceeb27bf3f165241` | yes |
| PR #11 today | `4d734915a4e09e31efba8a7d2a2f4ad9e44d56ef` | yes, open |
| **PR #11 with all corrections**, `fix/pr11-resolution` | `f7296639a4693416ac18dc88280eaf90a984192e` | no |
| Portfolio, `feat/portfolio-breakdown` | `8e0cbe394af32b152b992207f3de34ab3d8a3b58` | no |
| PR #10 today | `1edfd341d3ae6f6829c02281378900b2c8100a4b` | yes, draft |
| PR #10 with its corrections, `fix/pr10-migrations` | `15c2ecab45c1ebb6d7d39e6ad8dafe55311766af` | no |
| PR #11 and portfolio merged (`main` after step B) | `903cc4413a2ccde44961d6670e8e4d2209f95ad4` | no |
| **Final candidate**, `candidate/2026-12-29` | `ae4df356bf98fc68854447610dfda28ecbc11141` | no |
| The other merge order | `f84600a5dc0551b78e33b490648b8ee92e64b80a` | no |

**Why several commits are reported for PR #11.** They are one line, each on top of the one before:

| Commit | Adds | State |
| --- | --- | --- |
| `4d734915a4e09e31efba8a7d2a2f4ad9e44d56ef` | PR #11 as on GitHub | |
| `3bc9ea837878cb40b8f59633d7eadb3f75acacc3` | R1, R2 (first rule for outages), R3 | approved task of 24 December |
| `2e71f04b1fd5f52ff61d2b69c2c165e217518868` | second rule for outages, the control question | **does not work**, replaced by the last commit |
| `490b73ae48d564d543887c7393ad7b78e3db9924` | the corrected staging test | contains all fixes approved until 27 December, and the faulty rule |
| `f7296639a4693416ac18dc88280eaf90a984192e` | third rule for outages | **contains everything; this is the one to review and push** |

Both merge orders give the same 567 files (tree `345a7b0e42528fc6e4182bb05ed2d54d3164df98`) and the same 31 migrations, which are byte for byte those of 23 to 27 December. The former
candidate `bc8a01e` and the intermediate state `213c83d` are replaced; they differ from the new ones in five files (the resolver, its test, one other test, one contract comment, one document).

## 3. Defects and risks, by effect on the release

| | Risk | Effect | What to do |
| --- | --- | --- | --- |
| 1 | **No hosted run exists.** Billing stops every job; three more runs ended with 0 steps on 29 December | blocks every merge | owner, gate 1 |
| 2 | **Vercel builds every push**, three more on 29 December. A push to `main` starts a production build; only a wrong setting makes it fail | blocks every merge | owner, gate 2 |
| 3 | **The new rule for outages is not reviewed**, and no real outage of a provider was ever observed. There is no adapter for a real market source; the rule is proven only with the synthetic ones and simulated failures | review before the push. No risk for real money or real markets: only synthetic ones can be resolved | owner |
| 4 | The branches exist only in this container and in the archives | loss of the work | store the archives, gate 0 |
| 5 | `main` is not protected; anyone with write access can merge without CI | the procedure depends on discipline | owner, gate 3 |
| 6 | CI repeats a failed browser test once (`retries: 1`). A test that passes only the second time leaves the job green | a defect can be hidden | accept a run only with 0 "flaky", section 5 |
| 7 | Migrations **with old data** were last run on 23 December. The files are the same since; that is a reason, not a repetition | none for the first hosted database, which is empty | repeat before the first release that migrates real data |
| 8 | The first CI job of PR #11 has 20 minutes, that of the later steps 40. The time on GitHub is an estimate | a job can be cancelled | watch the first run |
| 9 | PR #10 alone fails the dependency audit (`cross-spawn`, development only) and conflicts with its base | no CI on PR #10 before `main` is merged into it | step C2 |
| 10 | PR #13 (Husky) changes `package.json` and conflicts with the candidate | the candidate no longer matches if it is merged first | merge it after step C, or test again |
| 11 | The redesign branch `claude/keen-cerf-d2a1lv` conflicts with the candidate | none, not part of this release | later |
| 12 | Official event sources: a changed ID starts a new event; an entry that disappears from the feed is not noted; BLS asks automated clients to name a contact and may block those without | only when such a source is switched on; all are off | decide before that |

No defect is known that changes money, a fill, a settlement or a stored report.

## 4. Gates that only you can open

| | Gate | Open when |
| --- | --- | --- |
| 0 | Store `synodos-release-readiness.tar.gz`, the archives listed in [release candidate](release-candidate.md) section 6, and their `.sha256` files outside this container, in two places | `sha256sum -c` says OK on the stored copies |
| 1 | GitHub billing: `Flux-web3` → Settings → Billing: settle the failed payment or raise the Actions budget | a job shows more than 0 steps |
| 2 | Vercel: project `synodos` → Settings → Build and Deployment → Ignored Build Step → "Don't build anything" → **Save**, then reload the page | the next push of a **branch** shows `CANCELED`, without an install step in its log |
| 3 | Protect `main` ([rules](github-main-ruleset.json)). **After** gate 1: the rules require the three CI jobs, so before that nothing could be merged | a pull request without green jobs cannot be merged |
| 4 | Review `f729663` and the other corrections; approve the push | your word |

## 5. Hosted CI, in this order

Do not begin before gates 0, 1 and 4. The first push is also the proof for gate 2. Each step waits for the one before.

| | Action | Must be true afterwards |
| --- | --- | --- |
| 1 | Change the base of PR #11 to `main` | nothing else changes; a change of the base starts no CI |
| 2 | `git push origin fix/pr11-resolution:feat/build6-close-paper-loop`: an ordinary push of four commits, never forced | head of PR #11 is `f7296639a4693416ac18dc88280eaf90a984192e`; CI starts; Vercel shows `CANCELED` (gate 2). If Vercel builds: stop, merge nothing |
| 3 | Check the run with the commands below | all conditions met |
| 4 | Owner approves; **merge commit, no squash** | `main` has the files of `f729663`; CI on `main` is green |
| 5 | Push `feat/portfolio-breakdown`, open a pull request to `main` | green on `8e0cbe394af32b152b992207f3de34ab3d8a3b58` |
| 6 | Owner approves; merge commit | `git rev-parse origin/main^{tree}` is `613d405d00eb850a88ded1d2a8fb6f2c976cf7fa`; CI on `main` is green |
| 7 | Push `fix/pr10-migrations` to PR #10's branch, base `main`, merge `main` into it, solve the two known conflicts | the tree is `345a7b0e42528fc6e4182bb05ed2d54d3164df98`: **the final candidate** |
| 8 | CI on that head | green: only this is the hosted evidence for the final candidate |
| 9 | Owner takes PR #10 out of draft and approves; merge commit | tree unchanged; CI on `main` is green |

The commit of step 7 is made on GitHub's side of the work and cannot have the ID `ae4df35…`. The **tree** must be equal; that shows that the same files were tested.

A run is evidence only if all of this is true:

- its commit is exactly the head to be merged;
- the three jobs are `success`: "Lint, typecheck, unit, migrations, integration, build, audit", "Secret scan (gitleaks, full history)", "End-to-end (Playwright, …)". `skipped` is not success;
- each job has **more than 0 steps**;
- the browser job reports **0 flaky** and 0 failed, and no test is skipped except the one that needs an API of its own in the embedded mode;
- a red job is examined, not started again until it is green.

```bash
gh api "repos/Flux-web3/Synodos/actions/runs?head_sha=<full commit>" --jq '.workflow_runs[]|[.id,.event,.run_attempt,.conclusion]|@tsv'
gh api repos/Flux-web3/Synodos/actions/runs/<run>/jobs --jq '.jobs[]|[.name,.conclusion,(.steps|length)]|@tsv'
gh api repos/Flux-web3/Synodos/actions/jobs/<browser job>/logs | grep -E '^[^ ]+ +[0-9]+ (passed|failed|flaky|skipped)'
```

While gate 2 is met, a merge deploys nothing. Hosting is a decision of its own and needs a database, a worker and secrets first ([hosted gates](hosted-release-gates.md) sections 3 to 6).
