# Security and data-rights register

**31 December 2026; local commits searched again on 1 January 2027.** Controls in the code: [security.md](../security.md).

## 1. What the public can see

The repository is public since 31 December. Checked on that day, on a new copy of everything GitHub serves:

| Checked | Method | Result |
| --- | --- | --- |
| 13 branches, 13 pull requests with their merge results, no tags: 241 commits, 1,532 files in all versions | gitleaks 8.24.2 (226 non-merge commits), and a second search of every file version for keys, tokens, database addresses, e-mail and internal addresses | **no secret** |
| The three exceptions in `.gitleaksignore` | read one by one | request numbers in old tests, no secrets |
| Logs of all 113 CI runs | downloaded and searched; 73 are empty or expired | no secret; test addresses only |
| Descriptions and comments of all 13 pull requests | searched | no secret; **identifiers of the hosting account** (P1) |
| Published artifacts, releases, issues, deployments | counted | none |
| The 107 commits of `handover/2027-01-01`, before their push on 1 January | gitleaks with and without merges; second search of all 664 new file versions; authors, messages and added lines | no secret, no private data that was not public before |

Database passwords in the repository (`synodos_local_dev`, `synodos_app_local`, `synodos_ci_only`, `emu_superuser_local`) are for throwaway local servers.
**Never use them for a hosted database.** `sk_live_should_never_appear` is an invented value of a test. Not visible to us: the names of Actions secrets, the wiki, caches of search engines.

| | Public, but not a credential | Decision of the owner |
| --- | --- | --- |
| P1 | Comments of the Vercel app on pull requests contain project and team identifiers | leave, or delete the comments |
| P2 | Older documents in `docs/ops` and ADR-014 describe **another project of the owner**: plan, quotas, shortened identifiers. Above all `phase2-hosting-compliance-assessment.md`. They are on 10 branches, not on `main` | remove the text in a new commit before the merge. The history keeps it; changing history needs its own approval |
| P3 | The private e-mail address of a committer is in the commit data | use GitHub's no-reply address from now on |
| P4 | Commit messages contain links to work sessions. They open only for the account that owns them | none |
| P5 | No licence file: others may read, but not use | choose a licence, or leave it so |
| P6 | Secret scanning, push protection and Dependabot are off | switch on (free) |
| P7 | `main` is not protected | [rules](../ops/github-main-ruleset.json) |

## 2. Rules that never change without the owner

- Paper only; no live order path (ADR-010).
- No venue passwords, seed phrases, private keys or right to withdraw.
- An outside account is connected only with its own explicit consent. The model for it is disabled and always rejects.
- History is append-only; users see only their own data.

## 3. Data rights

| Source | Right | State |
| --- | --- | --- |
| Synthetic markets and results | our own, fictional | in use, always marked SYNTHETIC |
| Three official event sources | **none recorded**, so the code rejects them | **off**; only fixtures were used |
| Real market data of any venue | **none** | not connected; blocked (SYN-1, 2, 7, 67, 87, 88) |
| Redistribution or export of real data | **none** | the code rejects unknown rights |

## 4. Open security work

Threat model (SYN-4), independent review, operator identity (D7), separate role for market results (D8), lock per account after failed sign-ins, row-level
security. None is needed for local use; decide before a private beta. Details: [outstanding work](outstanding-work.md).
