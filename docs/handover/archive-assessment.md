# Archive assessment: security, storage, recovery

**1 January 2027.** This is an assessment. **The owner has not approved the repository `synodos-evidence` or any upload, and nothing was uploaded.** The 18 archives and the
44 original databases were only read. Checksums of both were calculated before and after: identical.

**Result:** the archives hold no usable credential and no market or customer data, but they do not belong in public. A private GitHub repository is suitable if the three
conditions of section 3 are met. All databases can be restored; this was shown with the local files only.

## 1. Files and sizes

18 files, 307,069,631 bytes. Checksums: [archives.sha256](archives.sha256). GitHub warns above 50 MiB for one file and refuses above 100 MiB
([source](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github)). One file gets the warning, none is refused.

| File | Bytes | Files inside | Main content | Class |
| --- | --- | --- | --- | --- |
| `synodos-evidence-databases-cold.tar` | 85,719,040 | 51, and 28,787 database files | 44 databases | B |
| `synodos-owner-handover-2027-01-01.tar.gz` | 38,923,083 | 1,244 | all branches, logs, patches, backlog list | C |
| `synodos-owner-handover-2026-12-31.tar.gz` | 32,308,884 | 986 | the same, one day earlier | C |
| `synodos-test-history.tar.gz` | 31,354,954 | 42 | exports of 35 databases | B |
| `synodos-scope-audit.tar.gz` | 20,398,162 | 415 | branches, scope audit | C |
| `synodos-release-candidate-complete.tar.gz` | 13,104,128 | 266 | branches, logs | A |
| `synodos-release-readiness.tar.gz` | 11,506,853 | 544 | branches, logs | A |
| `synodos-test-corrections.tar.gz` | 11,422,368 | 460 | branches, logs | A |
| `synodos-rc-correction.tar.gz` | 11,341,718 | 381 | branches, logs | A |
| `synodos-cross-page.tar.gz` | 11,091,757 | 115 | branches, logs | A |
| `synodos-reliability.tar.gz` | 11,055,553 | 146 | branches, logs | A |
| `synodos-pr10-coverage.tar.gz` | 10,970,202 | 100 | branches, logs | A |
| `synodos-kill-switch-audit.tar.gz` | 10,377,399 | 47 | branch, logs | A |
| `synodos-kill-switch-db-verification.tar.gz` | 5,312,531 | 148 | branch, logs | A |
| `synodos-release-candidate.tar.gz` | 2,083,501 | 54 | branches, patches | A |
| `synodos-owner-review.tar.gz` | 48,758 | 24 | documents | A |
| `synodos-unpushed-commits.patch` | 37,939 | 1 | commits | A |
| `synodos-release-audit-docs.bundle` | 12,801 | 1 | commits | A |

**A:** code, logs and notes about the working container. **B:** databases with test accounts. **C:** like A, plus personal or project details of the owner.

## 2. What is inside

Every archive was unpacked in its own empty directory; the 16 git bundles, the 35 exports, the 28,787 database files and new exports of the 44 databases were searched too. Tools: gitleaks 8.24.2 and a
second search for keys, tokens, passwords, addresses, password hashes, e-mail addresses and account identifiers.

| Question | Finding |
| --- | --- |
| Private keys, provider keys, tokens | **none** |
| PostgreSQL user passwords | **none**: the file with them (`global/1260`) was left out; no role hash in any export |
| Database addresses with a password | only throwaway local servers |
| gitleaks on files and git history | no finding, except in the databases: 11,613 (35 exports) and 14,881 (44 databases), all of the rule `generic-api-key` on idempotency keys, which are random request numbers |
| Accounts in the databases | test accounts at `example.com` only; the 44 databases have 367, none at another address |
| Password hashes, sessions | Argon2 hashes of test passwords; the 44 databases have 372 sessions as hashes, **none still valid** |
| Market, trade and result data | synthetic |
| Personal details of the owner | name in four files of the three archives of class C; e-mail address in the commit data of the bundles, as in the public repository (P3) |
| Other projects of the owner, hosting identifiers | in the two owner-handover archives and the bundles; the same text that is public today (P1, P2 of the [security register](security-register.md)) |
| Working container | paths and process output in the logs of 14 archives; no access is possible with them |
| Conversations | none; commit messages have session links that only their owner can open |

Limit: a search finds known patterns. It does not prove that nothing else is there; that is one more reason not to publish them.

## 3. Where to store them: proposal

**A private GitHub repository `synodos-evidence`, separate from this one.** Free, and the next Claude account reaches it in the same way as this repository.

| Who can read a private repository | State |
| --- | --- |
| The owner. The account is a personal one, so nobody else has access by default | no collaborator to be added |
| GitHub apps that were installed for **all** repositories: Vercel, CodeRabbit, the Claude app | **not visible from here. Condition 1** |
| Whoever gets into the owner's account | **condition 2** |

Conditions, for the owner:

1. Settings → Applications → Installed GitHub Apps: Vercel and CodeRabbit get "Only select repositories", without `synodos-evidence`. The Claude app gets it.
2. Two-factor sign-in is on for the GitHub account.
3. The repository stays private, with no collaborator, no Pages and no workflow. A private repository on GitHub Free has no branch rules
   ([source](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets)), so nothing prevents a deletion or a forced push. One GitHub account
   is also a single point of loss: a second copy at another place is recommended later, but not needed for the transfer.

| Other way | Why not first |
| --- | --- |
| Encrypt the files before the upload | possible (`age`). It protects against an app with too much access, but the key must then reach the next account by another private way, and a lost key is lost evidence. With no usable credential inside, not recommended |
| This repository, or Notion | excluded by the [policy](documentation-policy.md) |
| Cloud storage | needs an account, perhaps costs |
| Upload only the most important files | the cold copy, `test-history` and the handover archive of 1 January (156 MB) hold all databases and all branches; the rest is older evidence. All 18 cost nothing more |

Steps after an approval: create it private and **check that it is private before the first file**; add the 18 files unchanged, with `archives.sha256`, one commit for each large file; clone it
again into an empty directory; compare all 18 checksums; restore from **that** copy as in section 4. Only then is acceptance point 3 true.

## 4. Can PostgreSQL be restored?

**Yes.** Shown on 1 January 2027 on separate new servers that listened on a local socket only. The original cluster stayed off.

| Test | Result |
| --- | --- |
| Cold copy read without a server, by its own script | PASS: 28,787 files as recorded, 44 of 44 databases |
| PostgreSQL 16.16 started from the cold copy | PASS, with the steps below |
| Tables and row counts against the record in the archive | PASS: 44 of 44, 2,779 tables, 596,039 rows |
| Structure of tables and indexes (`pg_amcheck --heapallindexed`) | PASS: 44 of 44 |
| Each of the 44 exported with `pg_dump`, loaded into a second, empty server, exported again | PASS: 44 of 44 with the same content, line by line |
| The 35 exports of `synodos-test-history.tar.gz` loaded into an empty server | PASS: 35 of 35; 11,594 fills and 11,521 reports, as recorded |

The cold copy does **not** start as it is: users, passwords and the write-ahead log are not in it. The script below makes a new cluster, puts the files in, and creates the two roles again with
their old numbers and without a password. It took 12 seconds and does not need this container:

```bash
scripts/release/restore-evidence-databases.sh synodos-evidence-databases-cold.tar /some/new/directory   # not as root; PostgreSQL 16
```

It needs PostgreSQL 16 on the same kind of processor (x86-64, little-endian). For another version, export from it with `pg_dump`. Create databases for a restoration with the encoding UTF8:
the first try on a server with SQL_ASCII also loaded all rows, but is not a faithful copy.

**Not shown:** a restoration from a copy outside the container, because none exists. 134 databases deleted on 23 December cannot be restored from anything.

## 5. Decision for the owner

A1 in the [approvals](release-approvals.md): create the private repository and upload the 18 files, or name another place. Until then the only copy is in a temporary container and **can be lost at any time**.
