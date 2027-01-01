# Transfer checklist

**1 January 2027. The transfer is NOT complete.** It is complete only when every line of section 4 is filled in and passed. Work being done, committed,
stored, on GitHub and deployed are five different things; each has its own column.

## 1. Work

| Item | Work completed | Committed locally | Stored outside, confirmed | On GitHub | Deployed | Still to do |
| --- | --- | --- | --- | --- | --- | --- |
| PR #11 with 13 corrections (kill switch, settlement, test safety) | yes | yes, `54caece` | **no** | only the old state `4d73491` | no | approve push and base change; hosted CI; merge |
| Portfolio and reports | yes | yes, `b5be01f` | **no** | **no** | no | push, pull request, CI, merge |
| PR #10 with 22 corrections | yes | yes, `6d5eb37` | **no** | only the old state `1edfd34` | no | push, CI, merge |
| Candidate of these three | yes | yes, `a1add25` | **no** | **no** | no | nothing: it shows what the merges must give |
| Redesign, original branch | yes | in the bundle | **no** | yes, `fe23f3d`, no pull request | no | do not merge it itself |
| **Redesign joined with the candidate** | yes | yes, `5626623` | **no** | **no** | no | push, pull request, CI, merge, as the last one |
| Handover documents | yes | yes, `handover/2027-01-01` | **no** | **no** | no | push, pull request, merge |
| 44 evidence databases | cold copy made and read back | — (not in Git) | **no** | no, and must not be | — | store the archive |
| Earlier evidence archives | yes | — | **no** | no | — | store them |
| Hosted CI on the final commits | **no** | — | — | last run failed, on `4d73491` | — | needs the push |
| Hosting, database, worker | **no** | — | — | — | **no** | decisions of the owner |
| Real data, live trading | **no** | — | — | — | **no** | rights and law; live trading is not authorized |

"Stored outside" is **no** for everything, because no checksum computed at another place has been reported. Sending a file is not storing it.

## 2. Files to store outside the container

| File | SHA-256 | Needed for |
| --- | --- | --- |
| `synodos-owner-handover-2027-01-01.tar.gz` | in its `.sha256` file and in the message of delivery; a file cannot contain its own checksum | **everything in section 1 except databases**: all branches, documents, patches, logs |
| `synodos-evidence-databases-cold.tar` | `5374c888b196e21e775ff0155964e0d3c3e97c7627e2ea97dc02a71b8f4a2328` | the 44 databases |
| `synodos-test-history.tar.gz` | `1f7bb57877246e3ef10d7f951cea84eb7df24ddc7cb05ec14f842b0e7e955124` | the 35 other exported test databases |
| `synodos-owner-handover-2026-12-31.tar.gz` | `c5968541c8d496ab9509ca7cb1fcf9a2c32561326f80b09c094c96ff0c6f53a8` | the state before the redesign; replaced, kept as evidence |
| 14 older archives | `prior-archives.sha256` in the handover archive | history of the evidence |

Keep two copies at two places, for example an own disk and a private cloud folder. **Not in this repository: it is public.**

## 3. What the restore was shown to give

`VERIFY.sh` in the archive needs no network, no database, and nothing from this container or an earlier conversation. It checks every checksum, all branches, the
documents, the patches, and builds both merge orders and the redesign again. The result of the last rehearsal is delivered beside the archive, in
`synodos-owner-handover-2027-01-01.restore.txt`. A rehearsal **in this container** does not replace section 4.

Not shown: that a PostgreSQL server can run from the cold copy of the databases. It can be read and checked without one.

## 4. Acceptance: to be filled in outside this container

| | Check | Command, on the other computer | Result, date, who |
| --- | --- | --- | --- |
| 1 | Three files of section 2 (first three lines) are at the other place | `sha256sum <file>`; on macOS `shasum -a 256 <file>` | ☐ |
| 2 | The checksums are equal to section 2 and the delivery message | compare all 64 characters | ☐ |
| 3 | The archive restores | `tar xzf synodos-owner-handover-2027-01-01.tar.gz && bash synodos-owner-handover-2027-01-01/VERIFY.sh` → `VERIFY: PASS` | ☐ |
| 4 | The databases can be read | `tar xf synodos-evidence-databases-cold.tar`, then `sh check-databases.sh` in it | ☐ |
| 5 | The next Claude session, in the other account, has read [NEXT-CLAUDE-SESSION.md](../../NEXT-CLAUDE-SESSION.md) and repeated line 3 itself | as line 3 | ☐ |
| 6 | It repeated the tests on `5626623` with a throwaway server ([runbook](runbook.md) section 1); needs network for `pnpm install` | `pnpm install --frozen-lockfile`, then the gates of [HANDOVER.md](../../HANDOVER.md) section 6 | ☐ |
| 7 | Access of the new account to GitHub, Notion and Vercel works | read only | ☐ |

Then, and only then, may the working container go.

## 5. What only the owner can authorize

The exact steps and results are in [release-approvals.md](release-approvals.md). Nothing of this is approved: each push; the change of PR #11's base; each merge; the
Vercel setting; protection of `main`; deployment, database, worker and secrets; real data sources; deletion of anything.
