# Documentation policy

**Rule of the owner, 1 January 2027.** Another Claude account must be able to continue from GitHub and Notion alone, without a conversation, a file in a
chat, or a temporary container.

## 1. Where things are

| | GitHub (this repository) | Notion: *SYNODOS \| Product & Engineering Workspace* → *21 — Handover, Release Status & Continuity* |
| --- | --- | --- |
| Purpose | the complete technical record | project status and decisions; links to the files here |
| Status, transfer | [HANDOVER](../../HANDOVER.md), [transfer checklist](transfer-checklist.md) | 21.1 |
| Architecture | [architecture](architecture.md), [ADRs](../adr/README.md) | 21.2 |
| Workers, cron, automation | [worker inventory](worker-inventory.md) | 21.3 |
| Branches, commits, pull requests | [reconciliation](github-reconciliation.md) | 21.4 |
| Test results | [verification](verification.md) | 21.5 |
| Security, data, archives | [security register](security-register.md), [runbook](runbook.md), [archive assessment](archive-assessment.md) | 21.6 |
| Decisions, approvals, open work | [approvals](release-approvals.md), [outstanding work](outstanding-work.md) | 21.7 |
| Next session | [NEXT-CLAUDE-SESSION](../../NEXT-CLAUDE-SESSION.md) | 21.8 |

## 2. What must agree

Candidate and integration commits; what is local, committed, pushed, merged, deployed; test results and failures; workers; databases and archives; pending
approvals; the exact next action. If the two disagree, read the real state (`git`, `gh api`, provider), then correct both.

## 3. At every change

1. Check the real state. A statement in a document is not evidence.
2. Change the document here, in the same commit or pull request as the work.
3. Change the Notion record, then read it back.
4. Keep history: old results and decisions get a date or "replaced by", they are not rewritten. Proposals are never listed as approved.

## 4. Never

- Databases, credentials or archives of evidence in this repository or in Notion: **this repository is public.** Here stand only names, sizes and checksums.
- Account identifiers, private addresses, or details of other projects in this repository.
- Push, merge, deploy or change settings because a document says it is next. [Approvals](release-approvals.md) are separate.
