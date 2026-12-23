# Branch protection for `main` — owner action required

**Status: NOT ACTIVE.** Verified 23 Nov 2026: `GET /repos/Flux-web3/Synodos/branches/main`
returns `protected: false` and `protection.enabled: false`; `GET /repos/Flux-web3/Synodos/rulesets`
returns `[]`. The connected GitHub integration exposes read access to these administration settings,
but no branch-protection or ruleset write action, so it cannot enable the protection from this session.
Do not treat `main` as protected until the verification in §4 passes.

**Update 23 Nov 2026 (Phase 2, corrected in revision 2):**

- `GET …/branches/main/protection` returns **404 "Branch not protected"**, and `GET …/rulesets` returns
  `[]`. This establishes only that protection is **not enabled**.
- An earlier note read the 404 as a sign that GitHub Pro might be active. **That inference is
  withdrawn**: the response is not evidence of plan eligibility.
- Status:
  - repository private;
  - `main` unprotected;
  - account plan **not independently verified**;
  - Student Developer Pack (which includes Pro) **may** be available, but must be confirmed in account
    settings;
  - **no ruleset applied**.
- Founder verification:
  1. Settings → **Billing and licensing** (or "Billing and plans"): note Free or Pro.
  2. education.github.com → *Benefits*: Student Developer Pack status.
  3. Only if Pro (or higher) is shown, import the ruleset (§2A) and verify it (§4).

## 1. Required status checks (exact names)

These are the job names from `.github/workflows/ci.yml`. GitHub matches them literally.

1. `Lint, typecheck, unit, migrations, integration, build, audit`
2. `Secret scan (gitleaks, full history)`
3. `End-to-end (Playwright, production-like proxy + least privilege)`

## 2. Apply (choose one)

**A. Import the ruleset** (recommended): Settings → Rules → Rulesets → New ruleset → Import a ruleset →
select [`github-main-ruleset.json`](github-main-ruleset.json). Review it, then save it as **Active**.

The ruleset:

- targets the default branch;
- requires a pull request with **0** required approvals, because there is a sole maintainer;
- dismisses stale reviews on push;
- requires review threads to be resolved;
- requires the three checks, with the branch up to date;
- blocks force-pushes (`non_fast_forward`) and branch deletion;
- has **no bypass actors**, so routine direct pushes to `main` are impossible, including for admins.

**B. Classic branch protection:** Settings → Branches → Add rule for `main`:

- Require a pull request before merging. Required approvals: **0**.
- Dismiss stale approvals when new commits are pushed.
- Require status checks to pass, and require branches to be up to date. Add the three checks from §1.
- Require conversation resolution before merging.
- Do not allow bypassing the above settings (include administrators).
- Leave "Allow force pushes" and "Allow deletions" **unchecked**.

When a second eligible reviewer joins, raise required approvals to **1**. Optionally add a CODEOWNERS
file for `apps/api/migrations/**` and `.github/**`.

**Private-repository plan gate:** GitHub's current documentation says protected branches and repository
rulesets are available on GitHub Free for public repositories, and on GitHub Pro, Team and Enterprise for
both public and private repositories. This SYNODOS repository is private. The connected account's current
plan is not visible to this integration, so first verify whether Pro is active (including any eligible
Student Developer Pack benefit). If Pro or higher is active, apply the ruleset in §2. If the account is on
Free, protection is not available for this private repository under the published plan rules. Do not
change repository visibility or upgrade the plan without explicit founder approval. Until protection is
enabled and verified, use the **procedural release control in §5**.

Sources: [GitHub protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)
and [ruleset availability](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets).

## 3. Supply-chain pinning (recommendation C2)

Replace tags with full commit SHAs. Resolve each one from the action's release page, or locally with
`git ls-remote https://github.com/actions/checkout refs/tags/v4`:

- `actions/checkout@v4`
- `pnpm/action-setup@v4`
- `actions/setup-node@v4`
- `actions/upload-artifact@v4`

Pin `zricethezav/gitleaks:v8.24.2` by digest: `docker buildx imagetools inspect zricethezav/gitleaks:v8.24.2`.

Add `.github/dependabot.yml` with the `github-actions` ecosystem so the pins stay current. The
automation session cannot do this, because its GitHub access is restricted to this repository.

## 4. Verify (must pass before calling it active)

```bash
gh api repos/flux-web3/synodos/rulesets --jq '.[] | [.name, .enforcement] | @tsv'   # Protect main  active
# or, for classic protection:
gh api repos/flux-web3/synodos/branches/main/protection --jq '.required_status_checks.checks[].context'
```

Then confirm in practice: a direct `git push origin HEAD:main` from a non-PR branch is rejected.

## 5. Procedural release control (in force while protection is unavailable at $0)

The control is a written procedure the owner follows. **It is not enforced by GitHub.** Do not describe
`main` as protected.

| # | Rule | Evidence kept |
| --- | --- | --- |
| P1 | No direct pushes to `main`. Every change arrives through a pull request from a branch | PR link |
| P2 | Merge only when **all three checks in §1 are green on the PR's head commit**, and the branch is up to date with `main` | Checks tab screenshot or `gh api repos/flux-web3/synodos/commits/<sha>/check-runs` |
| P3 | No force-push to `main` and no deletion of `main` | `git log` continuity |
| P4 | Resolve every review conversation before merging | PR conversation tab |
| P5 | Staging deploys only a recorded `main` SHA whose post-merge CI run is green. Vercel production promotion is a manual, founder-authorised step | Line in `docs/implementation-log.md`: SHA, CI run, migrations, smoke result |
| P6 | Migrations run from the owner's workstation only after P5 and a fresh encrypted backup | Backup filename and migration output |
| P7 | Automation sessions (Claude) open PRs but **never merge** and never push to `main` | Session instructions; PR history |

**Detecting violations:** after each merge, the owner compares `git log --first-parent main` with the
merged-PR list. A first-parent commit with no PR is a violation. Record it and review it.
