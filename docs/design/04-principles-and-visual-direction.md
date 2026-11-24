# 04 — Design principles and visual direction

## Principles (ranked; when they conflict, the higher one wins)

1. **Truth before persuasion.** Never imply executability, eligibility, live data or skill that hasn't been established. Synthetic, paper, stale and unavailable states are always visible and never dismissible.
2. **Conditions over opinions.** Lead every signal with its *conditions*: entry, target, stop, max hold and validity. A rating or a colour never stands in for them.
3. **Per-venue precision.** Show each listing's own numbers and grade. Never aggregate prices across venues or copy them from one venue to another.
4. **Show the uncertainty.** Probabilities carry uncertainty bands and an explicit calibration status (UNCALIBRATED / INSUFFICIENT_SAMPLE / CALIBRATED). Show a calibration cohort and sample size only when a valid out-of-sample cohort exists; small samples are flagged. Synthetic replay is not calibration evidence.
5. **One path to action, many paths to understanding.** There is a single primary action per screen (usually "Paper trade" or "Review"); evidence, versions and audit are always one tab away.
6. **Dense but calm.** Tabular numbers, a restrained palette and recessive grids. Colour is reserved for state and direction.
7. **Recoverable everywhere.** Every error says what happened, that nothing changed (when true), and what to do next.

## Visual direction

The product is a research and analytics workstation, not a trading game.

| Aspect | Direction |
| --- | --- |
| Tone | Neutral greys, one blue accent (`#1f4fd1`, continuous with the shipped UI), status colours with icons |
| Density | Compact desktop (14 px base, 36 px controls); comfortable mobile (44 px touch targets) |
| Typography | Inter (self-hosted via `next/font` in implementation), with system fallback. Monospace for identifiers and hashes. Tabular figures for all numbers |
| Shape | 8 px controls, 12 px cards, 1 px borders, minimal shadow; elevation only for overlays |
| Data viz | One axis; thin 2 px lines; validated blue/orange categorical pair (light and dark); dashed neutral reference lines; direct labels on reference levels; table views |
| Iconography | 24 px stroke icons at 1.8 px weight. Every status uses an icon plus a text label |
| Imagery | None decorative. The auth side panel is the only brand surface |
| Themes | Light (default) and a **selected** dark theme. Dark values are stepped for the dark surface and validated, not inverted |

## Trust markers (fixed vocabulary)

| Marker | Where | Meaning |
| --- | --- | --- |
| `SYNTHETIC DATA · PAPER ONLY` bar | Every screen, top | The environment contains fictional data; no real execution exists |
| `PAPER` badge (violet) | Mode card, every paper object | A simulated object |
| `SYNTHETIC` badge (amber) | Data sources, charts, signals | Data comes from fixtures, not a licensed feed |
| `Rights not cleared` (amber, lock) | Venues and markets | Data cannot be shown; nothing is inferred |
| `Snapshot integrity: VERIFIED / MISMATCH` | Reports | Hash check of the frozen pre-trade snapshot |
