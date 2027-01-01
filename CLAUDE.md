# SYNODOS — repository rules

Product source of truth: Notion *SYNODOS | Product & Engineering Workspace*. Engineering decisions: `docs/adr/`.
Current state: `HANDOVER.md`; where to continue: `NEXT-CLAUDE-SESSION.md`; history: `docs/implementation-log.md`.

## Non-negotiable invariants
- **Paper only.** No live execution adapter, flag or env var may be added without a new ADR superseding ADR-010,
  owner approval and the documented launch gates. DB `CHECK (mode = 'PAPER')` must stay.
- **Report before submission.** An order may only reach `ExecutionPort` after the Trade Decision Report, frozen
  snapshot and AUTHORIZED order have committed in one transaction. Keep the tests in `apps/api/test/trading.test.ts`
  ("must be persisted before submission") passing; they are mutation-checked.
- **Money is decimal.** Use `dec()` / decimal strings; never JS `number` or `parseFloat` for prices, quantities or
  amounts (ESLint enforces part of this). DB columns are `NUMERIC`.
- **No LLM arithmetic.** EV, fees, sizing, P&L are deterministic domain code.
- **Fail closed.** Unknown data rights, fees, capability or stale data must reject, never default to allow/zero.
- **Never coerce instruments.** Unsupported instrument families are rejected, not mapped onto binary contracts.
- Mock data is SYNTHETIC and fictional; never present it as real market data.
- Never collect venue passwords, seed phrases or private keys; never expose secrets to the web app.

## Documentation and handover (owner's rule, 1 January 2027)
- Everything important is in **both** GitHub (technical record: `HANDOVER.md`, `NEXT-CLAUDE-SESSION.md`, `docs/handover/`) and Notion
  (page *21 — Handover, Release Status & Continuity* of the workspace). Update both whenever code, workers, configuration, infrastructure or
  release status changes, and read each Notion change back. Rules: `docs/handover/documentation-policy.md`.
- Files sent in a chat and a temporary container are not preservation. Do not ask the owner to download files.
- Verify the real state before writing that something is complete.
- This is no approval to push, merge, deploy or change settings: `docs/handover/release-approvals.md`.

## Conventions
- Migrations: add a new numbered file; never edit an applied one (checksum guard aborts).
- Append-only tables: corrections are new rows/events.
- Every user-owned query is scoped by `user_id`; add a cross-tenant test for new endpoints.
- Gates before commit: `pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm build`;
  `pnpm test:e2e` for UI changes.
