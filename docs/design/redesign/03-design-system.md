# 3. Design system

Source of truth: `apps/web/src/app/globals.css`. This page explains intent; the CSS wins if they differ.

**Character.** A calm research instrument. Ink on paper by day, graphite by night. Colour is information: blue acts,
green and red are signed money only, amber means "simulated or needs care". Nothing glows, floats or celebrates.

## Colour tokens

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--bg` | `#f4f5f2` | `#0f1216` | Page |
| `--surface` | `#ffffff` | `#161a20` | Panels |
| `--surface-2` | `#eceee9` | `#1f252d` | Table heads, wells |
| `--border` / `--border-strong` | `#d9dcd4` / `#868d86` | `#2b323c` / `#6f7a88` | Dividers / control outlines |
| `--text` / `--muted` | `#15191c` / `#545c62` | `#e9ecef` / `#a3adb8` | Text |
| `--accent` | `#1f4fd1` | `#86a8ff` | Actions, links |
| `--pos` / `--neg` | `#0b6e3f` / `#b02a1c` | `#4fd08d` / `#ff8a7d` | Signed money, pass and fail |
| `--est` | `#2a5bd7` | `#5b8cff` | Estimate mark |
| `--mkt` | `#c2570c` | `#e0733a` | Market price mark |

The estimate/market pair passes the colour-vision, contrast and lightness checks in both themes. Marks also differ in
shape: a dot with a band for the estimate, a vertical tick for the market price.

## Type

IBM Plex Sans (variable, self-hosted, OFL) with tabular numerals; IBM Plex Mono for hashes and identifiers.
Page title 24/30, panel title 16/22, body 14/21, secondary 13/19, label 12/16. Sentence case throughout.

## How numbers are written

| Kind | Form |
| --- | --- |
| Probability | `62.0%`, with a range where one exists |
| Market price | `0.62`, or `62.0%` beside an estimate; always with its basis (ask, bid, midpoint) and side |
| Score (Brier, log loss, skill) | four decimal places, with its sample size |
| Difference | signed points, `+4.0 pts` |
| Money | `$1,234.50`, true minus sign, coloured only when signed |
| Time | the user's time zone, with the zone named |

## Space, shape, controls

4 px spacing steps. Radii: 4 px controls, 6 px panels. One-pixel borders, no shadows except over-page layers.
Controls are 36 px tall, 44 px below 1024 px. Focus is a 2 px outline.

## Patterns

`Section tabs` for sibling routes · `ProbabilityScale` for estimate against price · `PriceChart` with crosshair and
table · `data strip` for provenance · `filters` that collapse on a phone · `empty state` with a next action ·
`status badge` with words, never colour alone.

**Tables.** `TableScroll` gives a labelled, keyboard-scrollable region. Add `records` when each row is a thing with
attributes: at 720 px and below, rows become labelled blocks. Mark the title cell `cell-title` (or `cell-key` for a short
name) and long text `cell-wide`. Table roles are kept, so assistive technology still reads a table. Order books and
small numeric tables stay as tables.

**Words for codes.** Use `label()` from `lib/labels.ts` for anything the API returns as a code. Use `Coded` where the exact code
matters, such as risk checks and the report timeline. Synthetic, paper and match-grade labels keep their capitals.

**When something is missing**

| Situation | Component |
| --- | --- |
| Nothing there yet | `EmptyState` with a next action |
| List failed to load | `ErrorNotice` with `onRetry`, and `EmptyState unless={error}` |
| Record missing or failed | `LoadFailure` with a link to its list |
| Address unknown, or the page crashed | `app/not-found.tsx`, `error.tsx` |

## Themes

System, Light or Dark, saved in a `synodos_theme` cookie that the server reads, so there is no flash and no inline
script (the content security policy forbids one). It is a device setting and holds no account data.
