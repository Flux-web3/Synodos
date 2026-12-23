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

### Arithmetic (December 2026)

The method above is unchanged and so is `methodologyVersion`, which the caller supplies. Until December 2026 it was calculated with JavaScript floating-point numbers; now every sum, division, logarithm and comparison uses the decimal type of the repository (40 digits). A probability arrives as a JSON number and is taken as the decimal number that is written there.

- **Rounding.** Once, at the end, half to even, to the 12 places of the columns. The review gate compares the unrounded values.
- **Bins.** A probability on a limit belongs to the upper bin, 1 to the last one. No probability changes its bin.
- **Ties.** Equal probabilities share the mean of their ranks. The ranks are added as whole numbers, so neither ties nor the order of the samples can change a digit.
- **Log loss.** 0 and 1 still count as 1e-15 away from certainty. For a certain and wrong forecast floating point turned that into 1.11e-15 (34.5396 instead of 34.5388).
- **Output.** The JSON numbers keep their names and are now those of the recorded values. `exact` holds the same values as decimal strings, for the target and for each bin.

**One result can differ, and it is the correction of an error, not another method.** The gate asks for a Brier skill above 0. A model that only repeats the base rate has a skill of exactly 0, but floating point often made that a number like 2.2e-16, and such a model became `REVIEW_ELIGIBLE_NOT_RELEASED`. It is now `CALIBRATION_NOT_ACCEPTABLE`, as the rule says. In a comparison of the old and the new code over 60 random data sets the statuses were equal and no metric differed by more than the rounding to 12 places.

**Stored runs keep their meaning.** Nothing stored is recalculated or changed, and the fingerprint of a run is made as before. If a stored evaluation is asked for again, the answer is now what was recorded, not a new calculation next to the old run number. In a run from before this change, `exact` is null for the bins, because only floating-point values were kept. A person who relies on `REVIEW_ELIGIBLE_NOT_RELEASED` in such a run should check that its Brier skill is not 0 at 12 places.

Other scoring was checked too: the forecast scores of the platform (`packages/domain/src/scoring/forecast.ts`) and the strategy evaluation already use decimals. No change was needed there.

## Rights and data classes

Persistence rechecks the current policy for every source, requires the exact source-policy version and data class recorded by the sample, and requires STORAGE and FEATURE_CALCULATION rights. Synthetic-only datasets can test mechanics but never become review-eligible. Mixed synthetic/live datasets are also ineligible.

## Release boundary

Every run and target is stored with release status NOT_RELEASED. Even REVIEW_ELIGIBLE_NOT_RELEASED means only that a human research review may be warranted. It is not an authorization to expose probabilities or trade recommendations.

No current crypto market source has been activated by this build. Real holdout samples, current source permissions, benchmark challenges and manual quantitative review remain required before any future forecast release.
