#!/usr/bin/env bash
# The tablet's 44 px test at both widths, run by a lead's `make check-fast` when the branch changed the Console or the
# basalt-ui version: CI was where a small control was first seen. It reports and never refuses: exit 0 whatever the test says.
# The run is `make e2e E2E_FILES=…`, the step `e2e-files`, so placement picks its host. A step that needs the network answers no repeat, so the tree
# it judged is stamped in the worktree's git directory.
# Usage: tablet-touch.sh <make>.
set -uo pipefail

make=$1
if [ -n "${CI:-}" ]; then exit 0; fi
if ! base=$(git merge-base HEAD origin/master); then
  echo "==> tablet touch sizes: not judged, git cannot name the merge base with origin/master"
  exit 0
fi

console=$(git ls-files --others --exclude-standard -- apps/console/src)
bumped=$(git diff "$base" -- package.json apps/console/package.json | grep -cE '^[-+][[:space:]]*"basalt-ui":')
if [ -z "$console" ] && [ "$bumped" = 0 ] && git diff --quiet "$base" -- apps/console/src; then exit 0; fi

# The tree as it stands, uncommitted files with it, through an index of its own: the shell copy of `worktreeTree`
# (apps/cli/src/remote-step.ts), so change the two together.
index=$(mktemp)
# -p: git trusts a file older than its index, so a fresh time on the copy hides an edit of the same size made just before.
cp -p "$(git rev-parse --git-path index)" "$index"
tree=$(GIT_INDEX_FILE=$index git add -A && GIT_INDEX_FILE=$index git write-tree)
rm -f "$index"
stamp=$(git rev-parse --git-path tablet-touch)

files="phone-fit-tablet-lying phone-fit-tablet-standing"
title="every control of the places that stay"
again="make e2e E2E_FILES=\"$files\" E2E_TEST=\"$title\""
report() {
  if [ "$1" = 0 ]; then
    echo "==> tablet touch sizes: every control is 44 px"
  else
    echo "==> tablet touch sizes: RED (exit $1), and CI will be red too; the lines above name the controls, \`$again\` repeats it"
  fi
}

if [ -n "$tree" ] && read -r seen rc 2>/dev/null <"$stamp" && [ "$seen" = "$tree" ]; then
  echo "==> tablet touch sizes: already run on this tree"
  report "$rc"
  exit 0
fi

echo "==> tablet touch sizes (the branch changed the Console or basalt-ui)"
log=$(mktemp)
"$make" --no-print-directory e2e "E2E_FILES=$files" "E2E_TEST=$title" 2>&1 | tee "$log"
rc=${PIPESTATUS[0]}
# make turns every failure into its own exit 2, a full line or a kill included: only Playwright's "1 failed" is a verdict.
if [ "$rc" = 0 ] || grep -qE '[1-9][0-9]* failed' "$log"; then
  echo "$tree $rc" >"$stamp"
  report "$rc"
else
  echo "==> tablet touch sizes: not judged (exit $rc); \`$again\` runs it"
fi
rm -f "$log"
exit 0
