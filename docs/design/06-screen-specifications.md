# 06 — Screen specifications (high-fidelity desktop and mobile)

Screenshots are in [`screens/`](screens/): `NN-name-desktop.jpg` (1440 px, 2×) and
`NN-name-mobile.jpg` (390 px, 2×). Two dark-theme captures are included (`25`, `26`). Each one is
rendered from the clickable prototype (`design/prototype/index.html#/<route>`).

In mobile full-page captures the bottom tab bar is placed at the end of the page. In the prototype it is
fixed to the viewport.

| # | Screen (route) | Primary question answered | Content hierarchy (top → bottom) | Key states | Mobile behaviour |
| --- | --- | --- | --- | --- | --- |
| 01 | Sign in (`#/signin`) | Who am I to SYNODOS? | Value side panel · "SYNODOS account only — not a venue login" · email/password · reset · MFA notice (planned) | invalid credentials (generic), rate limited, session expired | Side panel hidden; single column |
| 02 | Register (`#/register`) | Can I create an account safely? | Step 1/4 · email · passphrase (≥ 12) · confirm · paper-only disclosure ack | mismatch, weak passphrase, existing email (generic once verification ships) | Same |
| 03 | Verify email (`#/verify`) | What must I do next? | Step 2/4 · sent-to address · Observe still allowed · continue · resend with cooldown | link expired, resend throttled | Same |
| 04 | Onboarding (`#/onboarding`) | Observe or Paper? Where am I? | Step 3/4 · mode radio cards · region (allowlist) · time zone | region not allowed | Same |
| 05 | Home (`#/home`) | What needs my attention now? | Greeting + summary · 4 stat tiles · Needs attention (signal cards, data incident) · open positions · risk budget · recent alerts | no signals, all stale, kill switch banner | Tiles 2×2; aside stacks below |
| 06 | Signals feed (`#/signals`) | Which opportunities exist, in priority order? | Filters (state chips, strategy, category, sort) · count + provenance · card grid | empty filter result, loading skeletons, stale badge per card | One-column cards; filters wrap |
| 07 | Signal detail: plan (`#/signal/SIG-1042`) | Exactly when do I enter or exit, and where? | Breadcrumb · proposition · actions · state/strategy/side/horizon/synthetic badges · PlanLadder · tabs · price-vs-plan chart · venue action rows · publication gates · confidence | NO_TRADE (reason codes, no action), stale, revised-while-viewing banner | Ladder 2×2; venue rows collapse to name + action + access triad |
| 08 | Signal: evidence (`/evidence`) | Why does the signal exist, and what argues against it? | Evidence for/against with source and as-of · narrative disclaimer · resolution terms | missing or restricted sources visible | Stacked |
| 09 | Signal: underlying (`/underlying`) | What is the underlying market doing? | Spot price vs threshold · separate turnover chart · feature table (product, window, source) | feed unavailable, rights not cleared | Narrow charts |
| 10 | Signal: versions (`/versions`) | What changed, and can it be reproduced? | Version timeline · reproducibility hashes and reason codes | — | Stacked |
| 11 | Signal: scalp (`#/signal/SIG-1051`) | Is this a short-term price move? | Same frame · scalp ladder (range, TP, stop, max hold) · "not an outcome forecast" banner | scalp disabled by policy → reason shown | Same |
| 12 | Paper entry sheet (`/paper/SVA`) | What would happen if I simulate this? | Frozen-version notice · qty/limit/TIF · simulated outcome · risk decision · note · submit | REJECT (no order created), stale (re-preview), submitting, replayed | Bottom sheet; sticky submit |
| 13 | Markets (`#/markets`) | Which listings may be displayed? | Table: market, venue, bid/ask, spread, closes, signal state, data provenance · real-venue rights row | rights not cleared (no prices) | Table → stacked rows |
| 14 | Market detail (`#/market/...`) | What is the contract and book? | Status badges · YES book (independent) · contract and resolution facts | book unavailable | Stacked |
| 15 | Paper portfolio (`#/paper`) | How is my simulated capital doing, within limits? | Equity/realized/unrealized/drawdown tiles · positions table · limit meters | no positions, marks unavailable (valued 0, flagged) | Table → stacked rows |
| 16 | History (`#/history`) | What did I do, and with what result? | Status chips · report table with integrity | empty | Stacked rows |
| 17 | Trade Decision Report (`#/report/...`) | What was decided, frozen and executed? | Status, PAPER and integrity badges · frozen decision · lifecycle timeline · fills and ledger total · exit form · rationale · exports (PDF disabled) | MISMATCH (incident), RECONCILIATION_REQUIRED, SETTLED | Aside stacks below |
| 18 | Performance (`#/performance`) | What has synthetic signal scoring shown, and what remains unproven? | Synthetic-data warning · UNCALIBRATED status · Brier/log-loss diagnostics and sample counts · replay/performance views | no resolved forecasts; small-sample warnings; never imply real-world skill/calibration | Charts full width |
| 19 | Alerts (`#/alerts`) | What changed for me? | List with kind icon, text, signal version, time, unread | none | Same |
| 20–22 | Settings (`#/settings/*`) | How do I control my account, risk and data? | Tabs: account & security (MFA planned), mode & region, risk policy (versioned), notifications (opt-in channels), data & venues (rights table + disabled venue-connection slot) | save errors, policy version conflict | Tabs scroll |
| 23 | States gallery (`#/states`) | — (design reference) | Loading, empty, stale, unavailable, rejected, permission denied, error, integrity failure, kill switch, offline | — | — |
| 24 | More (`#/more`) | Mobile overflow | Performance, Alerts, History, Settings, States, Disclosures | — | Mobile only |

## Copy standards (applied in every screen)

- Name the action and the consequence: "Submit paper entry. Creates a simulated order only. No venue is contacted."
- Rejections say **no order was created** and list the failed checks.
- Unavailable data says **why** (rights, stale, outage) and that **nothing is inferred**.
- No profit language and no "guaranteed", "win" or "sure".
