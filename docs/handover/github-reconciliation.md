# GitHub reconciliation

**31 December 2026, read live; local branches and GitHub heads read again on 1 January 2027: GitHub unchanged.** Then `handover/2027-01-01` was pushed (section 5); no pull request changed. The only other action on GitHub was a repetition of the failed CI jobs of
PR #11 (run 51174045903, third attempt).

## 1. Authoritative commits

| Purpose | Local branch | Commit | On GitHub |
| --- | --- | --- | --- |
| Default branch | `main` | `ffc99cf0f444cf1930bb2470ceeb27bf3f165241` | yes, equal |
| **PR #11, corrected** | `fix/settlement-and-test-safety` | `54caecea56d37ed709dd78c6ab94f3a7425ecbc4` | in the history of `handover/2027-01-01`; **PR #11's branch lacks these 13 commits** |
| **Portfolio and reports** | `integration/portfolio-2026-12-31` | `b5be01fef47f97422ae8ac1a44ba0b964c93e118` | in the same history |
| **PR #10, corrected** | `fix/pr10-migrations` | `6d5eb371e34333a30aed4ee4224d417e1f948c5e` | in the same history; **PR #10's branch lacks these 22 commits** |
| **Tested candidate** | `candidate/2027-01-01` | `a1add25eae40d33053efe94cf07660eac6c5439e` | in the same history |
| The other merge order | `candidate/2027-01-01-pr10-first` | `9329d015586c075d6f712045c31799ab67babf9e` | **no**; same files as the candidate |
| **Candidate plus redesign: the newest tested result** | `integration/redesign-2027-01-01` | `5626623243bff5253fccd3f6c8cbb321cb2bbb3c` | in the same history |
| **Handover documents** | `handover/2027-01-01` | head of the branch: the line above plus documents | **yes**, since 1 January |

Both candidates have the same files: tree `8cfe588c4b3b636e886bafdd44b77e4270b0e442`. With the redesign: tree `7a6036f017146e87f0081bf26d6a8fef4b0f1609`, from both orders.

**PR #11 corrections**, one line, each on top of the one before: `3bc9ea8`, `2e71f04` (replaced by the fourth), `490b73a`, `f729663`, **`335afcf982b0ca778cb7526dd98a10c54debfa04`
(kill switch, the fifth commit, unchanged)**, `a9b25e7`, `b5ee0b0` (its tests), `d23d114`, `1fb8cc3`, `1563d6c`, `d2853c3`, `b247296`, `54caece`.

## 2. Other local branches

| Branch | Commit | State |
| --- | --- | --- |
| `fix/pr11-kill-switch` | `335afcf982b0ca778cb7526dd98a10c54debfa04` | kept; contained in the corrected PR #11 |
| `fix/pr11-kill-switch-tests` | `b5ee0b084dbd9c90ee428464735e075f0ebd5875` | contained |
| `fix/pr11-resolution` | `f7296639a4693416ac18dc88280eaf90a984192e` | contained |
| `feat/portfolio-breakdown` | `8e0cbe394af32b152b992207f3de34ab3d8a3b58` | contained in the integration branch |
| `docs/release-audit` | `079960d620a7793201673636f9de93e8b8149e9a` | contained in the handover branch |
| `claude/serene-albattani-d72cle` | `1f93764b53290a075a0a212531d4e75c6bd3a819` | 5 commits after its remote branch; older documents, contained in the portfolio branch |
| `docs/build6-release-handover` | `dc822882a6bf5da44135f4c8123047afe0a6f7fb` | contained in the portfolio branch |
| `handover/2026-12-31` | `922f7b5f04a877dd303524f92e9ec5fc9468571e` | the documents of 31 December; contained in the handover branch |
| `candidate/2026-12-24` … `candidate/2026-12-31e-pr10-first` (22 branches) | — | superseded; kept as evidence |

147 commits, and then those of the handover branches, existed only locally until the push of 1 January; 85 of them are not merges. All are in the bundle of the archive. No stash, no tags.

**Only on GitHub**, on no local branch: 32 commits of `docs/full-reconciliation-2026-11-24` (29), `chore/strict-coderabbit-baseline` (2)
and `chore/husky-staged-checks` (1). They are separate work, not a divergence; the bundle holds them too. The corrected branches contain their GitHub
branches completely, so an ordinary push is enough.

**One branch carries all current work.** Every branch of section 1 except `candidate/2027-01-01-pr10-first` (same files, other order), and every contained branch of this section, is an ancestor of
`handover/2027-01-01`. Its push on 1 January put them on GitHub. Outside it stay 20 replaced candidates and the other order: 47 merge commits, no other commit. They are in the archive.

The PgBouncer correction is in the candidate. **These documents are not**: they are on `handover/2027-01-01`.

## 3. Branches on GitHub

| Branch | Commit | Pull request | State |
| --- | --- | --- | --- |
| `main` | `ffc99cf0…` | — | Sprint 0 only. Not protected |
| `ccr-96db0a47-351uhr` | `4e931007a6fcd450a8331fd8abc50f5c11ab6205` | #4 → `main`, open | contained in PR #11 |
| `feat/signal-to-paper-mvp` | `02f67e50178d424e5f4daa90849c8f7490c9abcd` | #5 → `ccr-…`, open | contained in PR #11 |
| `docs/full-reconciliation-2026-11-24` | `195512ce6d39d3d5da78048c5c90e49da2ad79f8` | #6 → `feat/signal-to-paper-mvp`, open | documents of November; 7 files conflict; probably outdated: compare, then close |
| `feat/multi-market-platform` | `1dd873a200f43068a2942ba61058ee53bb9cc467` | #7 → `feat/signal-to-paper-mvp`, open | contained in PR #11 |
| `feat/build4-hardening` | `b6baf8a56ff35f1beff77f3348de8fd9a99a68b6` | #8 → `feat/multi-market-platform`, open | contained in PR #11 |
| `fix/browser-alert-retry-safety` | `424971452bb9f757c3800677955dfcf7c9ade987` | #9 → `feat/build4-hardening`, open | contained in PR #11 |
| `feat/crypto-fundamental-event-foundation` | `1edfd341d3ae6f6829c02281378900b2c8100a4b` | #10 → `feat/build6-close-paper-loop`, open, **draft** | needs its 22 corrections |
| `feat/build6-close-paper-loop` | `4d734915a4e09e31efba8a7d2a2f4ad9e44d56ef` | **#11** → `fix/browser-alert-retry-safety`, open, not a draft | needs its 13 corrections |
| `claude/serene-albattani-d72cle` | `af6dc85f05933ded6fcb763e5377e53b60e2b4a1` | — | contained in PR #11 |
| `claude/keen-cerf-d2a1lv` | `fe23f3d16e839b2ef23072cf6d730c341e02cf99` | — | **redesign**, 8 commits after PR #11; CI never ran; 21 files conflicted with the candidate, solved in `integration/redesign-2027-01-01`, which contains this branch completely |
| `chore/husky-staged-checks` | `08e84b47bd34484aa739480ba6fc349004ee6800` | #13 → `main`, open, draft | conflicts in `package.json` |
| `chore/strict-coderabbit-baseline` | `45b2367eb238d6374d255fb75906b9abf4f79e9b` | #12, **closed, not merged** | owner decides |

#1 to #3 are merged. Every pull request refers to the right branch; #11 should get `main` as its base (step 1 of the [sequence](release-approvals.md)). With
the present base it shows 30 commits; from `main` it has 90 today and 103 after the push.

## 4. Hosted CI by commit

| Commit | Result |
| --- | --- |
| heads of #4, #5, #6, #7, #8, #9 | `success` in November (runs 45290221619, 45456750761, 45562964197, 45564381620, 45995599045, 46308625759) |
| #11 `4d734915…` | **failure**, 31 December: secret scan passed; 15 steps of the main job passed, then the installation of PgBouncer failed; browser job skipped |
| #10 `1edfd341…`, #12, #13 | failed because of billing; **never tested** |
| `main` `ffc99cf0…`, redesign `fe23f3d…` | no run on exactly this commit |
| all local commits | **never tested on GitHub**; locally, see [verification](verification.md) |

## 5. The push of 1 January 2027

| | |
| --- | --- |
| Approved | by the owner, for `handover/2027-01-01` only |
| Command | an ordinary push of that one branch, no force, 01:48 UTC |
| Commit on GitHub | `24348b0042f7671ec4a192b9a3e4027c586862d4`, read with `git ls-remote` and the API: equal to the local one |
| Other 13 branches, 13 pull requests | compared before and after: unchanged |
| GitHub Actions | no run started |
| Vercel | one preview build, **failed**: `STATIC_BUILD_NO_OUT_DIR`. No production deployment, cron, database or variable |
| CodeRabbit, Claude app | empty check entries only; they work on pull requests |
| New clone from GitHub | complete; the commands of [NEXT-CLAUDE-SESSION](../../NEXT-CLAUDE-SESSION.md) work; both merge orders give the recorded trees |

Commits after this one on the branch only record this result and the [archive assessment](archive-assessment.md), and add the script that restores the evidence databases. Each push of them starts one more Vercel build.
