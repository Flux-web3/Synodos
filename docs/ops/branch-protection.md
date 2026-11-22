# Branch protection for `main` (DEC-020) — owner action required

**Status: NOT ACTIVE.** Verified 22 Nov 2026 with `GET /repos/flux-web3/synodos/branches/main/protection`,
which returned `404 Branch not protected`, and `GET /rulesets`, which returned `[]`. The automation
session could not apply the settings: its GitHub proxy refuses writes to both endpoints (HTTP 403).
Do not treat `main` as protected until the verification in §4 passes.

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

Rulesets and branch protection on **private** repositories require a paid GitHub plan for user-owned
repos (GitHub Pro or Team). If the Settings page offers no rules for this private repository, that is
why. The cost decision belongs to the owner.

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
