# 05 — Design system: tokens, components and interaction specifications

The source of truth for values is [`tokens.json`](tokens.json). The prototype implements it in
`design/prototype/styles.css`. Implementation maps the same tokens into `apps/web/src/app/globals.css`
as CSS custom properties; no component may hard-code a colour.

## 1. Foundations

### Colour (light / dark; dark is *selected*, not inverted)

| Role | Light | Dark | Use | Contrast (measured) |
| --- | --- | --- | --- | --- |
| `text` | `#141820` | `#eef0f3` | Primary text | 17.8 / 15.3 on surface |
| `text-2` | `#4b5563` | `#b8bfca` | Secondary text | 7.6 / 9.4 |
| `text-3` | `#5f6774` | `#8b94a3` | Labels, captions | 5.3 on page bg / 5.7 |
| `accent` | `#1f4fd1` | `#5b82ff` | Primary action, selection | 6.8 / 5.1 |
| `pos` / `neg` | `#0b7a42` / `#b42318` | `#3ccf83` / `#ff7a6e` | Signed money only, always with + or − | ≥ 5.4 |
| `good`, `warning-ink`, `serious-ink`, `critical` | see tokens | see tokens | Status, **always icon + label** | ≥ 4.8 on own tint |
| `paper-ink` on `paper-bg` | `#5b21b6` / `#f1ebfd` | `#c4b0ff` / `#2a1f4a` | PAPER marker | 7.7 / 7.9 |
| `synthetic-ink` on `synthetic-bg` | `#7a5300` / `#fff4d6` | `#f8c95a` / `#33280c` | SYNTHETIC marker, trust bar | 6.3 / 9.3 |
| `series-1`, `series-2` | `#2a78d6`, `#eb6834` | `#3987e5`, `#d95926` | Charts only. Validated with the data-viz palette validator in both modes (CVD ΔE 24.7 light) | ≥ 3:1 vs chart surface |

Contrast values were computed with the WCAG 2.x formula during WP2. The tertiary text token was darkened
from `#6b7280` (4.47:1 on the page background, failing AA) to `#5f6774` (5.28:1).

### Typography

| Token | Size / line | Weight | Use |
| --- | --- | --- | --- |
| `3xl` | 28/34 | 650 | Auth hero only |
| `2xl` | 22/28 | 650 | Page title, stat value |
| `xl` | 18/24 | 650 | Mobile page title, ladder value |
| `lg` | 16/22 | 620 | Card title (h2), large buttons |
| `md` | 14/21 | 400–600 | Body, table cells (desktop base) |
| `sm` | 13/19 | 400–560 | Secondary text, filters |
| `xs` | 12/16 | 600 caps +0.06em | Labels, table headers, badges |
| mono | 12.5 | 400 | IDs, hashes, market codes |

All numbers use `font-variant-numeric: tabular-nums` and are right-aligned in tables.

### Space, layout and shape

- **Spacing scale (4 pt):** 4, 8, 12, 16, 20, 24, 32, 40, 48.
- **Grid:**
  - desktop: 12 columns, 16 px gutter, content max 1,280 px, rail 232 px;
  - tablet: 1 column of cards;
  - mobile: 14 px page margin.
- **Radius:** 6 (badges, inputs-small), 8 (controls), 12 (cards), 16 (mobile sheet top).
- **Borders:** 1 px `border`; `border-strong` for interactive outlines.
- **Elevation:**
  - 0: flat page;
  - 1: cards (`shadow-1`);
  - 2: hover and popover (`shadow-2`);
  - 3: sheets and modals (`shadow-3`) with a 45 % scrim.

## 2. Components

| Component | Anatomy | Variants / states | Rules |
| --- | --- | --- | --- |
| **AppShell** | Trust bar · rail / tab bar · top bar · main | desktop, mobile | The trust bar is always rendered and cannot be dismissed. Skip link first in tab order |
| **TrustBar** | icon · SYNTHETIC DATA · PAPER ONLY · as-of | — | Text from the environment. Production copy differs only when data rights exist |
| **Button** | label (+ optional icon) | primary, default, ghost, danger; sm/md/lg; disabled; loading | One primary per view. Paper actions always say "paper" or "simulate" |
| **Badge** | icon + label | neutral, accent, good, warning, serious, critical, paper, synthetic, outline | Never colour-only; ≥ 12 px text |
| **StateBadge** | icon + label for 9 signal states | per state (see 03 J5) | Mapping fixed in the prototype `STATE` table |
| **MatchGradeBadge** | Exact ✓, Equivalent ≈, Related 🔗, Unverified ? | — | Related and Unverified never carry a paper action |
| **SignalCard** | state, strategy, id·version · proposition · 4 metrics · validity/category/updated | actionable, watch, no-trade, closed | The whole card is one link; metrics show "unavailable", never 0, when data is missing |
| **PlanLadder** | Entry · Target · Stop · Valid until/Max hold | probability, scalp | Shows the conditions *before* any metric |
| **VenueActionRow** | logo · name · grade · market code · ask/bid + age · depth/spread · net EV/fees · action · AccessTriad · note | actionable, informational, unavailable | Each row uses its own venue numbers. The unavailable variant shows no prices |
| **AccessTriad** | Listing found · Your eligibility · Order executability | each: confirmed / unknown / not tested | The three states are never merged |
| **GateChecklist** | icon · check · detail · Pass/Review/Fail badge | — | Used for publication gates and risk decisions alike |
| **EntrySheet** | frozen-version callout · qty · limit · TIF · simulated outcome · risk decision · note · submit | ALLOW, REJECT, stale (re-preview), submitting | Right sheet on desktop, bottom sheet on mobile; the idempotency key is cached per input |
| **StatTile** | label · value · foot | positive, negative, neutral | Signed values carry + or − **and** colour |
| **LimitMeter** | label · used / limit · bar (role="meter") | < 70 % accent, ≥ 70 % warning, ≥ 90 % critical | — |
| **Timeline** | dot · title · detail | done, current, pending | Append-only lifecycles (reports, versions) |
| **EvidenceItem** | direction (+/−) · claim · source · as-of · weight | for, against | The direction glyph carries an `aria-label` |
| **Charts** | PriceVsPlan, Reliability (+ count bars), Underlying (price + separate volume) | light, dark | One axis; table view in `<details>`; hover tooltip; ≥ 8 px markers; small samples drawn hollow |
| **Callout** | icon · bold lead · text | info, warning, critical, good, neutral | The lead says what happened; the text says what to do |
| **EmptyState / Skeleton** | icon · title · guidance · action | — | Skeletons respect `prefers-reduced-motion` |
| **Tabs, Chips, Segmented control, Switch** | — | selected/pressed/checked | ARIA: `tablist`/`tab`, `aria-pressed`, `role="switch"` + `aria-checked` |

## 3. Interaction specifications

- **Paper entry:** opening the sheet runs a preview. Any change to quantity, limit or TIF re-previews, debounced at 300 ms. Submit is enabled only on an ALLOW decision with a book younger than the policy maximum. A retry reuses the same idempotency key and body (fixed in D6).
- **Stale data while a sheet is open:** the risk card flips to "Quote stale — refresh preview" and submit is disabled.
- **Signal revision while viewing:** a non-blocking banner reads "v4 published — view changes". The user's open sheet stays frozen to the version it opened with. Submitting against a superseded version requires confirmation, and the report records it.
- **Filters:** apply immediately, live in the URL query string, and are restored on back. Counts are shown.
- **Alerts:** opening one marks it read and deep-links to its signal version. "Mark all read" is undoable for 5 s.
- **Theme:** follows the OS by default, with a manual toggle persisted per user.
- **Keyboard:**
  - `/` focuses search;
  - `g s` goes to signals and `g p` to portfolio;
  - `Esc` closes sheets and returns focus to the trigger.
