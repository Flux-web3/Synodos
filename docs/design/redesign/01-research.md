# 1. Competitive research

Accessed 23 December 2026. **V** = read on the vendor's own page. **S** = secondary source or search excerpt.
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
| Metaculus | Community prediction is a recency-weighted median; public track record; evaluation timing changes Brier | S | Help pages returned HTTP 403; search excerpts and [EA Forum](https://forum.effectivealtruism.org/posts/zeL52MFB2Pkq9Kdme/exploring-metaculus-community-predictions) only |
| TradingView | Synced watchlists and layouts; 400+ screener fields; watchlist alerts | V | [Features](https://www.tradingview.com/features/) |
| TradingView | An alert has an explicit trigger, frequency, expiry, name and delivery channel; six entry points | V | [Alerts help](https://www.tradingview.com/support/solutions/43000595315-how-to-set-up-alerts/) |
| Prop-firm trading | Drawdown rules differ (fixed or trailing); open losses count at once; mark basis, partial fills and settlement terms matter | S | [Forexlive via TradingView](https://www.tradingview.com/news/forexlive:520ab18d9094b:0-how-prediction-market-prop-trading-works-and-what-to-watch-for/) |
| Assymetrix | Matches markets across venues, surfaces price disagreement and rule differences; publishes no fair value of its own | V (claims) | [assymetrix.com](https://www.assymetrix.com/) |
| AI research tools | Several return a probability from a pasted link or question; none found that starts from a screenshot | S | [GitHub tool list](https://github.com/aipredictorai/prediction-market-trading-tools-and-terminals) |

## What it means for SYNODOS (R)

1. **The gap is an independent estimate, not another terminal.** Execution terminals stop at price. Every SYNODOS
   research screen therefore leads with *our estimate, the market's price, the difference and the uncertainty*.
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

Metaculus and TradingView's screener could not be read directly. The standard Kalshi app, Manifold, and competitor
mobile and onboarding flows were not examined; mobile and onboarding choices here rest on our own audit. No user
interviews were run. Theme defaults had no useful evidence either way, hence "follow the system".
