# Transfer checklist

**1 January 2027. The transfer is NOT complete.** It is complete when all five points of section 4 are true. Work being done, committed,
on GitHub, preserved and deployed are different things; each has its own column. Same content in Notion: page 21.1.

## 1. Work

| Item | Work completed | Committed locally | Preserved outside the container | On GitHub | Deployed | Still to do |
| --- | --- | --- | --- | --- | --- | --- |
| PR #11 with 13 corrections (kill switch, settlement, test safety) | yes | yes, `54caece` | **no** | only the old state `4d73491` | no | approve push and base change; hosted CI; merge |
| Portfolio and reports | yes | yes, `b5be01f` | **no** | **no** | no | push, pull request, CI, merge |
| PR #10 with 22 corrections | yes | yes, `6d5eb37` | **no** | only the old state `1edfd34` | no | push, CI, merge |
| Candidate of these three | yes | yes, `a1add25` | **no** | **no** | no | nothing: it shows what the merges must give |
| Redesign, original branch | yes | in the bundle | **no** | yes, `fe23f3d`, no pull request | no | do not merge it itself |
| **Redesign joined with the candidate** | yes | yes, `5626623` | **no** | **no** | no | push, pull request, CI, merge, as the last one |
| Handover documents | yes | yes, `handover/2027-01-01` | content in Notion, page 21 | **no** | no | **push (step 0): it carries all the code above too** |
| 44 evidence databases | cold copy made and read back | — (not in Git) | **no** | no, and must not be | — | store the archive |
| Earlier evidence archives | yes | — | **no** | no | — | store them |
| Hosted CI on the final commits | **no** | — | — | last run failed, on `4d73491` | — | needs the push |
| Hosting, database, worker | **no** | — | — | — | **no** | decisions of the owner |
| Real data, live trading | **no** | — | — | — | **no** | rights and law; live trading is not authorized |

The "On GitHub" column is the state before step 0. After it, all code above is on GitHub, in the history of `handover/2027-01-01`; check with
`git ls-remote origin handover/2027-01-01`.

## 2. Archives: what cannot be in a public repository

| File | Bytes | SHA-256 | Content |
| --- | --- | --- | --- |
| `synodos-evidence-databases-cold.tar` | 85,719,040 | `5374c888b196e21e775ff0155964e0d3c3e97c7627e2ea97dc02a71b8f4a2328` | the 44 databases, all synthetic data |
| `synodos-test-history.tar.gz` | 31,354,954 | `1f7bb57877246e3ef10d7f951cea84eb7df24ddc7cb05ec14f842b0e7e955124` | 35 other exported test databases |
| `synodos-owner-handover-2027-01-01.tar.gz` | 38,923,083 | `037f8136110d9c5f48b992a7aead05b128885954104b039605bca198cca400c1` | all branches with the 22 replaced candidates, raw logs, patches; documents before the policy of 1 January |
| `synodos-owner-handover-2026-12-31.tar.gz` | 32,308,884 | `c5968541c8d496ab9509ca7cb1fcf9a2c32561326f80b09c094c96ff0c6f53a8` | the state before the redesign |
| 14 older archives | — | `prior-archives.sha256` in the handover archive | history of the evidence |

**Location today: only the temporary working container.** Copies were sent in a chat; nobody confirmed them, so they do not count. Checksums were calculated again
on 1 January and are equal.

**Proposed, not approved:** a new **private** GitHub repository only for these files, for example `synodos-evidence`. It costs nothing, and the next account gets access like to this one.
Every file is below GitHub's limit of 100 MB. After the upload the files are downloaded again from GitHub and their checksums compared.

## 3. What was shown

- The branches, documents and both merge orders can be restored from the handover archive without network (rehearsal of 1 January, in the working container).
- A clone of `handover/2027-01-01` alone gives all current commits and the merge results: see [verification](verification.md) section 8.
- **Not shown:** that a PostgreSQL server can run from the cold copy of the databases; it can be read and checked without one. Nor any check by another account.

## 4. Acceptance

| | Point | State | Needs |
| --- | --- | --- | --- |
| 1 | GitHub has the approved, reconciled code and documents | **no** | step 0 for the content; the merges for `main` |
| 2 | Notion has the matching records with links | written on 1 January and read back; links to files of this branch work after step 0 | step 0 |
| 3 | Archives are preserved outside the container | **no** | the owner's approval of the private place |
| 4 | Another Claude account resumed from GitHub and Notion alone | **no** | it follows [NEXT-CLAUDE-SESSION.md](../../NEXT-CLAUDE-SESSION.md) and repeats the gates on `5626623` ([runbook](runbook.md) section 1) |
| 5 | Nothing important exists only in a conversation or a temporary place | **no**, until 1 and 3 | — |

Only then may the working container go.

## 5. What only the owner can authorize

[release-approvals.md](release-approvals.md), and nothing of it is approved.
