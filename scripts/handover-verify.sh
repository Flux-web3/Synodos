#!/usr/bin/env bash
# VERIFY.sh of a handover archive (source: scripts/handover-verify.sh). Needs bash, git, tar, and sha256sum or shasum; no network, no
# database, no earlier files. It reads the unpacked archive, works in a new temporary directory, and changes nothing else.
#   bash <unpacked archive>/VERIFY.sh        last line must be: VERIFY: PASS
set -euo pipefail
A=$(cd "$(dirname "$0")" && pwd)
. "$A/EXPECTED"
D=$(mktemp -d "${TMPDIR:-/tmp}/synodos-verify.XXXXXX")
export HOME=$D GIT_CONFIG_NOSYSTEM=1
trap 'echo "VERIFY: FAIL (line $LINENO)"' ERR
sum() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
same() { # what, is, must be
  [ "$2" = "$3" ] || { echo "DIFFERENT: $1 is $2, must be $3"; echo "VERIFY: FAIL"; exit 1; }
  echo "ok  $1  ${2:0:12}"
}

cd "$A"
sum -c SHA256SUMS >"$D/sums.txt" || { grep -v ': OK$' "$D/sums.txt"; echo "VERIFY: FAIL"; exit 1; }
echo "ok  $(wc -l <SHA256SUMS | tr -d ' ') files have their checksum"

git init -q "$D/synodos" && cd "$D/synodos"
git config user.email restore@invalid && git config user.name restore
git bundle verify "$A/synodos-all-branches.bundle" >"$D/bundle.txt" 2>&1
grep -q "complete history" "$D/bundle.txt" && echo "ok  bundle has the complete history"
git fetch -q "$A/synodos-all-branches.bundle" 'refs/*:refs/restored/*'
git fsck --full --no-dangling >"$D/fsck.txt" 2>&1 && echo "ok  git fsck"
n=0
while read -r commit ref; do
  case $ref in */HEAD) continue ;; esac
  [ "$(git rev-parse "refs/restored/${ref#refs/}")" = "$commit" ] || { echo "DIFFERENT: $ref"; echo "VERIFY: FAIL"; exit 1; }
  n=$((n + 1))
done <"$A/refs.txt"
echo "ok  $n branches at their recorded commit"

h=refs/restored/heads r=refs/restored/remotes/origin
same "PR #11, corrected" "$(git rev-parse $h/fix/settlement-and-test-safety)" "$PR11"
same "portfolio" "$(git rev-parse $h/integration/portfolio-2026-12-31)" "$PORTFOLIO"
same "PR #10, corrected" "$(git rev-parse $h/fix/pr10-migrations)" "$PR10"
same "candidate" "$(git rev-parse $h/$CANDIDATE_BRANCH)" "$CANDIDATE"
same "redesign joined" "$(git rev-parse "$h/$REDESIGN_BRANCH")" "$REDESIGN"
same "handover" "$(git rev-parse "$h/$HANDOVER_BRANCH")" "$HANDOVER"

git checkout -q -b verify "$h/$HANDOVER_BRANCH"
mkdir "$D/src" && git archive HEAD | tar x -C "$D/src"
diff -r "$D/src" "$A/source" && echo "ok  source folder = handover commit"
for f in HANDOVER.md NEXT-CLAUDE-SESSION.md docs/handover/transfer-checklist.md docs/handover/verification.md docs/handover/runbook.md; do
  [ -s "$f" ] && diff -q "$f" "$A/$f" >/dev/null || { echo "missing or different: $f"; echo "VERIFY: FAIL"; exit 1; }
done
echo "ok  handover documents"

# Both merge orders, built again from main and the three branches; then the redesign, as the last merge.
for order in "" pr10-first; do
  w=$D/build-${order:-pr11-first}
  bash scripts/release/build-candidate.sh "$w" $r/main $h/fix/settlement-and-test-safety \
    $h/integration/portfolio-2026-12-31 $h/fix/pr10-migrations $order >"$w.txt" 2>&1
  same "merge order ${order:-pr11-first}" "$(git -C "$w" rev-parse 'HEAD^{tree}')" "$CANDIDATE_TREE"
  git -C "$w" merge -q --no-edit "$h/$REDESIGN_BRANCH"
  same "  then the redesign" "$(git -C "$w" rev-parse 'HEAD^{tree}')" "$REDESIGN_TREE"
done

for p in "pr11 $r/feat/build6-close-paper-loop $PR11" "pr10 $r/feat/crypto-fundamental-event-foundation $PR10"; do
  read -r name base head <<<"$p"
  git worktree add -q --detach "$D/$name" "$base"
  git -C "$D/$name" am -q "$A/patches/$name/"*.patch
  same "patches of $name" "$(git -C "$D/$name" rev-parse 'HEAD^{tree}')" "$(git rev-parse "$head^{tree}")"
done
echo "Work directory, may be deleted: $D"
echo "VERIFY: PASS"
