# 1. Competitive research

Accessed 23–24 December 2026. **V** = page opened and read. **S** = secondary source or search excerpt only.
**R** = our recommendation, not a fact about anyone else's product.

## What we found

| Product | Finding | Kind | Source |
| --- | --- | --- | --- |
| Kalshi Pro | Free-beta desktop workstation: multi-market tiles with book, chart and order panel; saved layouts; screener by price, spread, depth and 5-minute volume; trade tape | V | [Kalshi News, 13 Jul 2026](https://news.kalshi.com/p/kalshi-pro-trading-terminal) |
| Kalshi Pro | Layouts are browser-local and unsynced; desktop-first; "does not itself create a trading edge" | S | [TC Trading Lab, 4 Sep 2026](https://tctradinglab.com/kalshi-pro-whats-different-and-should-you-switch/) |
| Kalshi Pro | Does not calculate fair value or edge (affiliate site) | S | [predictionmarketspicks.com](https://predictionmarketspicks.com/kalshi-pro) |
| Polymarket | Displayed probability is the bid/ask midpoint; when the spread is wider than $0.10 it is the last traded price | V | [Polymarket help, 13 Mar 2026](https://help.polymarket.com/en/articles/13364488-how-are-prices-calculated) |
| Polymarket | Order book teaches bids, asks and spread; every order is technically a limit order | V | [Polymarket docs](https://docs.polymarket.com/polymarket-learn/trading/using-the-orderbook) |
| Polymarket | Home redesign puts event cards, breaking probability moves and hot topics ahead of the market list | S | [PANews](https://panews.io/articles/019cc7eb-115c-770e-9dfa-76fd8cd2e40a) |
| Kalshi | A rules summary states the value measured, the timeline and the verification source; the full rules are one link away | V | [Rules summary](https://help.kalshi.com/markets/markets-101/market-rules/rules-summary) |
| Kalshi | A market settles when the official outcome is confirmed; the close time shown may differ from the determination time | V | [Market FAQs](https://help.kalshi.com/markets/market-faqs) |
| Manifold | Calibration page plots predicted against actual, explains the diagonal and states its sample and its trade-weighting caveat | V | [Calibration](https://manifold.markets/calibration) |
| Metaculus | Community prediction is a recency-weighted median; public track record; evaluation timing changes Brier | S | Help pages returned HTTP 403; search excerpts and [EA Forum](https://forum.effectivealtruism.org/posts/zeL52MFB2Pkq9Kdme/exploring-metaculus-community-predictions) only |
| TradingView | Synced watchlists and layouts; 400+ screener fields; watchlist alerts | V | [Features](https://www.tradingview.com/features/) |
| TradingView | Screener filters collapse above the results; presets and sorting by column | V | [Screener help](https://www.tradingview.com/support/solutions/43000718866/) |
| TradingView | An alert has an explicit trigger, frequency, expiry, name and delivery channel; six entry points | V | [Alerts help](https://www.tradingview.com/support/solutions/43000595315-how-to-set-up-alerts/) |
| Prop-firm trading | Drawdown rules differ (fixed or trailing); open losses count at once; mark basis, partial fills and settlement terms matter | S | [Forexlive via TradingView](https://www.tradingview.com/news/forexlive:520ab18d9094b:0-how-prediction-market-prop-trading-works-and-what-to-watch-for/) |
| Assymetrix | Matches markets across venues, surfaces price disagreement and rule differences; publishes no fair value of its own | V (claims) | [assymetrix.com](https://www.assymetrix.com/) |
| AI research tools | Several return a probability from a pasted link or question; none found that starts from a screenshot | S | [GitHub tool list](https://github.com/aipredictorai/prediction-market-trading-tools-and-terminals) |

## What usability and forecasting research says

| Finding | Kind | Source | Used for |
| --- | --- | --- | --- |
| Keep the size of an uncertainty separate from how good the evidence is; stating uncertainty does not necessarily reduce trust | V | [van der Bles et al., 2019](https://pmc.ncbi.nlm.nih.gov/articles/PMC6549952) | Range beside the estimate; "experimental, uncalibrated" stated separately |
| People act more cautiously when forecasters say they are less sure; the authors recommend showing confidence in words. It does **not** compare ranges with single numbers | V | [Padilla et al., 2021](https://pmc.ncbi.nlm.nih.gov/articles/PMC7868089) | Words for confidence as well as the band |
| On phones, wide tables need their headers kept and overflow made obvious; rotating the phone is a last resort | V | [NN/g, mobile tables](https://www.nngroup.com/articles/mobile-tables/) | Labelled rows on phones |
| Say what could be shown and how to get it; "no records" when that is not true is particularly harmful | V | [NN/g, empty states](https://www.nngroup.com/articles/empty-state-interface-design/) | Load failures never read as empty lists |

## What it means for SYNODOS (R)

1. **The gap is an independent estimate, not another terminal.** Execution terminals stop at price. Every SYNODOS
   research screen therefore leads with _our estimate, the market's price, the difference and the uncertainty_.
2. **Name the price basis.** "62%" can be an ask, a midpoint or a last trade. We always write "ask" or "mid".
3. **Resolution wording is first-class.** Rule differences and settlement terms cause real losses, so criteria sit
   beside the probability, not in a footer.
4. **Alerts need a visible life cycle:** what triggered, on which version, whether it expired or was superseded.
5. **A track record must show its sample.** Scores appear with counts, a baseline and a small-sample warning.
6. **Paste-a-question tools hide their reasoning.** Ours shows extracted values for confirmation, then deterministic
   arithmetic, then plainly what the engine cannot yet estimate.

## Deliberately not copied

Order-entry tiles, one-click trading, "hot" or "trending" ranking, outbound venue links and profit leaderboards. They
belong to an exchange or a casino, or conflict with recorded product decisions.

## Gaps in this research

- **Could not be read:** the Metaculus FAQ (HTTP 403), Polymarket's resolution article (redirects to an unrelated page)
  and Kalshi's "how are prices determined" article (serves the general FAQ).
- **Not examined:** signed-in product flows of any competitor, including their mobile and onboarding flows.
- **Not done:** user interviews or usability tests. Every "R" item is our judgement and should be tested with people.
- Theme defaults had no useful evidence either way, hence "follow the system".
