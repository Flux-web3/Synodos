# SYNODOS product design package (WP2)

**Design status:** delivered for owner review on 22 Nov 2026; **not approved** as a complete design package. The WP2 prototype and specifications are design references, not proof that every screen or capability is implemented. PR #5 has since delivered the core synthetic Signal-to-Paper screens. Current MVP scope is responsive web only; PWA installation/offline and Web Push are deferred outside MVP.

## How to review

1. **Clickable prototype:** open `design/prototype/index.html` in a browser. It needs no build and no
   network, and all data is SYNTHETIC.
   - Start at `#/signin` and follow the journeys.
   - Use the moon icon for dark mode, or add `?theme=dark`.
   - Resize below 760 px for the mobile layout.
2. **Screens:** see [`screens/`](screens/). There are 24 screens at desktop (1440 px) and mobile
   (390 px), plus 2 dark-theme captures, all at 2× resolution and rendered from the prototype.
3. **Specifications:** read the documents below in order.

| # | Document | Contents |
| --- | --- | --- |
| 01 | [Reconciliation](01-reconciliation.md) | Canonical product vs repository; inconsistencies challenged (I-1…I-7) |
| 02 | [Information architecture](02-information-architecture.md) | Object model, sitemap, navigation, route map, labelling |
| 03 | [User journeys](03-user-journeys.md) | J1–J9 flow, sequence and state diagrams |
| 04 | [Principles & visual direction](04-principles-and-visual-direction.md) | Ranked principles, trust vocabulary |
| 05 | [Design system](05-design-system.md) + [`tokens.json`](tokens.json) | Tokens with measured contrast, 20 components, interaction specs |
| 06 | [Screen specifications](06-screen-specifications.md) | 24 screens: questions answered, hierarchy, states, mobile behaviour, copy standards |
| 07 | [Responsive, accessibility, PWA](07-responsive-accessibility-pwa.md) | Breakpoint behaviour, WCAG 2.2 AA plan, PWA and push |
| 08 | [Engineering handoff](08-engineering-handoff.md) | Screen → API map, required backend capabilities, WP4 order |
| 09 | [Traceability](09-traceability.md) | FR/decision → design → component → API → implementation → tests |

## Design environment: what exists and what does not

- **Figma:** no Figma file was created. The connected Figma account holds only a **View seat on Starter
  plans**: no edit rights, and MCP use is limited to a handful of calls per month. Building there was
  not feasible.
- **Instead:** the package was delivered as an inspectable, version-controlled HTML/CSS prototype plus
  rendered screenshots. The prototype can be imported into Figma later, by someone with an editor seat,
  if the team prefers that.
- **Quality checks performed:**
  - every route was rendered in Chromium at both viewports with **0 console errors**;
  - chart colours were validated with the data-viz palette validator in light and dark (pass);
  - text contrast was measured for every text token;
  - every screenshot was inspected visually.

## Owner decision needed

- **D-1:** keep the existing user-estimate paper trading as a secondary, labelled "Own thesis" track
  (recommended), or remove it so that paper entry is only from published signals (spec 17 §8 literal).
