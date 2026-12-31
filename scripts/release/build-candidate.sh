#!/usr/bin/env bash
# Builds the release candidate locally: main + PR #11 + portfolio branch + PR #10 with its corrections.
#
#   scripts/release/build-candidate.sh <new directory> <main> <pr11> <portfolio> <pr10-fixed> [pr10-first]
#
# Only makes a detached worktree in <new directory>; no branch, remote or existing worktree is changed. Dates and
# author are fixed, so the same four commits always give the same files (tree); the commit ids also depend on whether and with
# which key Git signs commits. The two merge orders give the same files. Two conflicts are known and resolved here; any other one stops the script:
#   apps/api/test/env.ts           both branches add test databases: all are kept, the portfolio branch's first;
#   docs/perf/results/small.json   the measurement of PR #11. PR #10 only reformatted the older one.
set -euo pipefail
dir=$1 main=$(git rev-parse "$2^{commit}") pr11=$(git rev-parse "$3^{commit}")
portfolio=$(git rev-parse "$4^{commit}") pr10=$(git rev-parse "$5^{commit}") order=${6:-portfolio-first}
export GIT_AUTHOR_NAME='SYNODOS release candidate' GIT_AUTHOR_EMAIL=release-candidate@invalid
export GIT_AUTHOR_DATE='2026-12-23T00:00:00Z' GIT_COMMITTER_DATE='2026-12-23T00:00:00Z'
export GIT_COMMITTER_NAME=$GIT_AUTHOR_NAME GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL
envts=apps/api/test/env.ts bench=docs/perf/results/small.json

# The portfolio branch was started from PR #11. Fixes made on PR #11 since then come in with its own merge.
fork=$(git merge-base "$pr11" "$portfolio")
if [ "$fork" = "$(git merge-base "$main" "$portfolio")" ]; then
  echo 'the portfolio branch is not based on PR #11' >&2
  exit 1
fi
[ "$fork" = "$pr11" ] || echo "PR #11 commits that the portfolio branch does not have: $(git rev-list --count "$portfolio..$pr11")"
git worktree add --quiet --detach "$dir" "$main"
root=$PWD
cd "$dir"

merge() { # <commit> <title>
  if ! git merge --no-ff --no-commit --quiet "$1" >/dev/null 2>&1; then
    for f in $(git diff --name-only --diff-filter=U); do
      case $f in
        "$envts")
          base=$(git merge-base "$portfolio" "$pr10")
          git show "$portfolio:$f" >.rc-a && git show "$base:$f" >.rc-base && git show "$pr10:$f" >.rc-b
          git merge-file -p --union .rc-a .rc-base .rc-b >"$f"
          rm .rc-a .rc-base .rc-b
          ;;
        "$bench") git show "$pr11:$f" >"$f" ;;
        *) echo "unexpected conflict: $f" >&2; exit 1 ;;
      esac
      echo "  resolved $f"
      git add "$f"
    done
  fi
  [ -z "$(git diff --name-only --diff-filter=U)" ]
  git commit --quiet --no-verify -m "$2"
  echo "$(git rev-parse HEAD)  $2"
}

merge "$pr11" 'Merge PR #11'
if [ "$order" = pr10-first ]; then
  merge "$pr10" 'Merge PR #10 with its corrections'
  merge "$portfolio" 'Merge the portfolio branch'
else
  merge "$portfolio" 'Merge the portfolio branch'
  merge "$pr10" 'Merge PR #10 with its corrections'
fi
echo "tree $(git rev-parse 'HEAD^{tree}')  $order"
cd "$root"
