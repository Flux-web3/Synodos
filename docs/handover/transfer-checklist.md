# Transfer checklist

**1 January 2027. The transfer is NOT complete.** It is complete when all five points of section 4 are true. Work being done, committed,
on GitHub, preserved and deployed are different things; each has its own column. Same content in Notion: page 21.1.

## 1. Work

| Item | Work completed | Committed locally | Preserved outside the container | On GitHub | Deployed | Still to do |
| --- | --- | --- | --- | --- | --- | --- |
| PR #11 with 13 corrections (kill switch, settlement, test safety) | yes | yes, `54caece` | yes, GitHub | in the history of `handover/2027-01-01`; **PR #11 itself has the old state `4d73491`** | no | approve push to its branch and base change; hosted CI; merge |
| Portfolio and reports | yes | yes, `b5be01f` | yes, GitHub | in the same history; no branch of its own | no | own branch, pull request, CI, merge |
| PR #10 with 22 corrections | yes | yes, `6d5eb37` | yes, GitHub | in the same history; **PR #10 itself has the old state `1edfd34`** | no | push to its branch, CI, merge |
| Candidate of these three | yes | yes, `a1add25` | yes, GitHub | in the same history | no | nothing: it shows what the merges must give |
| Redesign, original branch | yes | in the bundle | yes, GitHub | yes, `fe23f3d`, no pull request | no | do not merge it itself |
| **Redesign joined with the candidate** | yes | yes, `5626623` | yes, GitHub | in the same history; no branch of its own | no | own branch, pull request, CI, merge, as the last one |
| Handover documents | yes | yes | yes, GitHub and Notion page 21 | **yes, `handover/2027-01-01`** | no | pull request and merge at the end |
| 44 evidence databases | cold copy made; a server started from it and all data compared | — (not in Git) | **no** | no, and must not be | — | store the archive |
| Earlier evidence archives | yes | — | **no** | no | — | store them |
| Hosted CI on the final commits | **no** | — | — | last run failed, on `4d73491` | — | needs the push |
| Hosting, database, worker | **no** | — | — | — | **no** | decisions of the owner |
| Real data, live trading | **no** | — | — | — | **no** | rights and law; live trading is not authorized |

**Step 0 was done on 1 January 2027 at 01:48 UTC** with the owner's approval: an ordinary push, no force. GitHub then had exactly
`24348b0042f7671ec4a192b9a3e4027c586862d4`; the 13 other branches and all pull requests were unchanged. Later commits on the branch are updates of these
records. Details: [reconciliation](github-reconciliation.md) section 5.

## 2. Archives: what cannot be in a public repository

| File | Bytes | SHA-256 | Content |
| --- | --- | --- | --- |
| `synodos-evidence-databases-cold.tar` | 85,719,040 | `5374c888b196e21e775ff0155964e0d3c3e97c7627e2ea97dc02a71b8f4a2328` | the 44 databases, all synthetic data |
| `synodos-test-history.tar.gz` | 31,354,954 | `1f7bb57877246e3ef10d7f951cea84eb7df24ddc7cb05ec14f842b0e7e955124` | 35 other exported test databases |
| `synodos-owner-handover-2027-01-01.tar.gz` | 38,923,083 | `037f8136110d9c5f48b992a7aead05b128885954104b039605bca198cca400c1` | all branches with the 22 replaced candidates, raw logs, patches; documents before the policy of 1 January |
| `synodos-owner-handover-2026-12-31.tar.gz` | 32,308,884 | `c5968541c8d496ab9509ca7cb1fcf9a2c32561326f80b09c094c96ff0c6f53a8` | the state before the redesign |
| older archives | — | [archives.sha256](archives.sha256) | history of the evidence |

**Location today: only the temporary working container.** Copies were sent in a chat; nobody confirmed them, so they do not count. Checksums were calculated again
on 1 January and are equal.

**Assessed on 1 January, place not approved:** [archive-assessment.md](archive-assessment.md) has all sizes, what is inside, the proposed private repository, who could
read it, and the proof that the databases can be restored. The owner has **not** approved the repository `synodos-evidence` or any upload.

## 3. What was shown

- The branches, documents and both merge orders can be restored from the handover archive without network (rehearsal of 1 January, in the working container).
- A clone from the real GitHub of `handover/2027-01-01` gives all current commits and the merge results: see [verification](verification.md) section 8.
- A PostgreSQL server runs from the cold copy, and all 79 databases of the two archives can be restored: [assessment](archive-assessment.md) section 4. Done in the
  working container from the local files.
- **Not shown:** any of this from a copy outside the container, since none exists, or by another account.

## 4. Acceptance

| | Point | State | Needs |
| --- | --- | --- | --- |
| 1 | GitHub has the approved, reconciled code and documents | **content: yes**, on `handover/2027-01-01`. `main`: no | the merges, each approved by the owner |
| 2 | Notion has the matching records with links | **yes**: updated and read back on 1 January; links to files of this branch work | keep both equal |
| 3 | Archives are preserved outside the container | **no** | the owner's approval of the private place; upload; checksums and a restoration from the downloaded copy |
| 4 | Another Claude account resumed from GitHub and Notion alone | **no** | it follows [NEXT-CLAUDE-SESSION.md](../../NEXT-CLAUDE-SESSION.md) and repeats the gates on `5626623` ([runbook](runbook.md) section 1) |
| 5 | Nothing important exists only in a conversation or a temporary place | **no**: the archives, until 3 | — |

Only then may the working container go.

## 5. What only the owner can authorize

[release-approvals.md](release-approvals.md). Only the push of step 0 was approved.
