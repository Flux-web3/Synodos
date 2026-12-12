# Fundamental Intelligence — Build 11: out-of-sample forecast research

## Scope

Build 11 adds a research-only evaluation framework for three separate crypto outcomes: UPSIDE, DOWNSIDE and VOLATILITY_EXPANSION. It does not generate forecasts, publish probabilities, create trading signals or release models.

## Time integrity and holdout design

Each sample must prove the ordering:
`trainingCutoffAt < issuedAt <= targetWindowStart < targetWindowEnd <= labelAvailableAt`.

The evaluator rejects duplicate sample IDs and overlapping target windows for the same asset/target. It counts independent event clusters, not just rows, to prevent large correlated samples from appearing independent.

## Evaluation metrics

For each target separately, it computes Brier score, log loss, expected calibration error over ten equal-width probability bins, Brier skill against the holdout base-rate forecast, and ROC AUC using tie-aware ranks.

The review gate requires at least 100 holdout samples, 20 positive and 20 negative outcomes, and 30 independent event clusters. It also requires ECE no greater than 0.05 and positive Brier skill. These are conservative research-screening thresholds, not proof of future performance.

## Rights and data classes

Persistence rechecks the current policy for every source, requires the exact source-policy version and data class recorded by the sample, and requires STORAGE and FEATURE_CALCULATION rights. Synthetic-only datasets can test mechanics but never become review-eligible. Mixed synthetic/live datasets are also ineligible.

## Release boundary

Every run and target is stored with release status NOT_RELEASED. Even REVIEW_ELIGIBLE_NOT_RELEASED means only that a human research review may be warranted. It is not an authorization to expose probabilities or trade recommendations.

No current crypto market source has been activated by this build. Real holdout samples, current source permissions, benchmark challenges and manual quantitative review remain required before any future forecast release.
