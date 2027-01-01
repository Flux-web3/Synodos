# Releases and approvals

**1 January 2027. Nothing is released. Only A0 was approved; nothing else here is an approval.**

## 1. Gates

| | Gate | State | Who |
| --- | --- | --- | --- |
| A0 | **Push of `handover/2027-01-01` under its own name** (step 0). It changes no existing branch or pull request and starts no CI | **approved and done** on 1 January 2027, `24348b0`. Vercel tried one build, which failed | — |
| A1 | A private, lasting place for the archives, checksums compared there ([assessment](archive-assessment.md)) | **not approved**; assessment done | owner |
| A2 | Hosted CI can run | **done** on 31 December: the repository is public, runs are free | — |
| A3 | Vercel does not build pushes | **not done.** The setting was never saved. Vercel → project `synodos` → Settings → Build and Deployment → Ignored Build Step → "Don't build anything" → Save, reload, check. Proof: the next push shows `CANCELED` | owner |
| A4 | Push of the corrected PR #11 | **not approved** | owner |
| A5 | Change of PR #11's base to `main` | **not approved** | owner |
| A6 | Each merge, after a green hosted run on exactly that commit | **not approved** | owner |
| A7 | `main` protected: [rules](../ops/github-main-ruleset.json), after the first green run | **not set** | owner |
| A8 | Review of the corrections, above all the rule for outages (`f729663`), the kill switch (`335afcf`) and settlement (`1fb8cc3`) | **not done** | owner |
| A9 | Deployment, database, worker, secrets | nothing exists; **not approved** | owner |
| A10 | Real data source | blocked by rights and law | owner |
| A11 | Live trading | **not authorized.** Needs a new ADR in place of ADR-010 | owner |

Until A3 is done, every push to a branch starts a Vercel build that fails, and a push to `main` starts a production build. Nothing becomes public only
because the build fails.

## 2. The repository is public since 31 December

- History, pull requests and CI logs were searched: no secret found. Method, limits and **things you may want to remove**: [security register](security-register.md).
- Everybody can read the code, the documents, old CI logs and the e-mail address in the commits. A repository made private again does not take back copies.
- There is **no licence file**: others may read the code but have no permission to use it. That is a decision for the owner.
- Free for public repositories and still off: secret scanning, push protection, Dependabot alerts. Recommended: Settings → Advanced Security.
- Check: Settings → Actions → "Require approval for all external contributors". The CI has read access only and uses no secrets.
- To be private again, billing must work first, or CI stops.

## 3. Release sequence

Each step waits for the one before. Pushes are ordinary, never forced. Merges are merge commits, never squash.

| | Action | Must be true afterwards |
| --- | --- | --- |
| 0 | `git push origin handover/2027-01-01` — **done** | `git ls-remote` shows the local commit; no other branch changed: **true** |
| 1 | Base of PR #11 → `main` | no other change |
| 2 | `git push origin fix/settlement-and-test-safety:feat/build6-close-paper-loop` (13 commits) | head of PR #11 is `54caecea56d37ed709dd78c6ab94f3a7425ecbc4` |
| 3 | Hosted CI on that commit | three jobs `success`, each with steps; browser job 0 failed, **0 flaky** |
| 4 | Owner merges PR #11 | `git rev-parse origin/main^{tree}` = `a78c29cec43ea0940019b6318dd1e5a7d813b166`; CI on `main` green |
| 5 | `git push origin integration/portfolio-2026-12-31:feat/portfolio-breakdown`, pull request to `main` | head `b5be01fef47f97422ae8ac1a44ba0b964c93e118`; CI green |
| 6 | Owner merges | tree `adb2974d24ee2d93b97f75b4c2742e4fa44c1e7b` |
| 7 | `git push origin fix/pr10-migrations:feat/crypto-fundamental-event-foundation`; base of PR #10 → `main`; merge `main` into it; solve the two known conflicts as [build-candidate.sh](../../scripts/release/build-candidate.sh) does | tree `8cfe588c4b3b636e886bafdd44b77e4270b0e442`: the tested candidate |
| 8 | CI, draft off, owner merges | tree unchanged; CI on `main` green |
| 9 | `git push origin integration/redesign-2027-01-01`, pull request to `main` | head `5626623243bff5253fccd3f6c8cbb321cb2bbb3c`; CI green; no conflict |
| 10 | Owner merges | tree `7a6036f017146e87f0081bf26d6a8fef4b0f1609`: the newest tested result |
| 11 | Pull request from `handover/2027-01-01`, merge | documents on `main` |

Step 9 was tried locally on a `main` built as GitHub would build it, with other merge commits: no conflict, and exactly the tree of step 10. Do not merge
`claude/keen-cerf-d2a1lv` itself: 21 files conflict.

If a tree differs, stop and find out why: other files than the tested ones would be released.

```bash
gh api "repos/Flux-web3/Synodos/actions/runs?head_sha=<full commit>" --jq '.workflow_runs[]|[.id,.run_attempt,.status,.conclusion]|@tsv'
gh api repos/Flux-web3/Synodos/actions/runs/<run>/jobs --jq '.jobs[]|[.name,.conclusion,(.steps|length)]|@tsv'
```

**What starts CI:** a pull request, a push to `main`, or a manual start. A push to a branch without a pull request starts none (`ci.yml`). Earlier versions of these documents said
otherwise. So step 0 gives no CI result; step 2 does, because PR #11 exists. Vercel tries to build every pushed branch until A3 is done.

Before step 4, decide P2 of the [security register](security-register.md): the documents about your other project would come onto `main`. A new commit that
removes them changes the trees above.

## 4. Decisions that are in force

- Paper only; synthetic results are always named as such.
- `paper:exec` = 8; `paper:settlement` = 2 only with a separate worker (ADR-005).
- Portfolio: strategies by id with versions below; category at entry; corrected realized net P&L; one missing price makes the unrealized total unavailable.
- Unknown signal types are rejected. The other side's book is stored if available and never blocks.
- Order books are shared by all users. A thin bid gives a partial exit, no bid none.
- Loss limit 0.10 per contract at the stop; stops and targets as in the code.
- Kill switch: blocks every new entry, closes all signal positions, leaves manual ones open and says so.
- Six-layer review and one merge as the way to review PR #11. That is not an approval to merge.
