#!/usr/bin/env bash
# What `make check-fast` last passed on in this worktree, so the next run tests only what changed since (scripts/unit-changed.sh).
#   take  before the test slot: the tree as it stands, as a commit on the merge base, in refs/worktree/factory-tested
#   keep  after a green slot (make stops at a red one): that commit becomes refs/worktree/factory-green, if the tree is
#         still the one taken
#   read  prints factory-green while its parent is today's merge base; nothing after a rebase, a new base or no green run
# Both refs belong to one worktree and the real index is not touched. CI stores and reads nothing.
# Plain bash 3.2 (the mini's /bin/bash).
set -euo pipefail

tested=refs/worktree/factory-tested
green=refs/worktree/factory-green
verb=${1:-}
case "$verb" in take | keep | read) ;; *) echo "usage: unit-since.sh take|keep|read" >&2 && exit 2 ;; esac
[ -z "${CI:-}" ] || exit 0

# Exit 1 is "no merge base" (no common history, no origin/master): there is then nothing to store or to read.
merge_base() { git rev-parse -q --verify origin/master >/dev/null && git merge-base HEAD origin/master; }

# The worktree as a tree, over a copy of the index. -p keeps the index's time, so git still sees an edit made in the same
# clock tick as the last `git add`.
index=
trap '[ -z "$index" ] || rm -f "$index"' EXIT
write_tree() {
  index=$(mktemp "${TMPDIR:-/tmp}/factory-unit-since.XXXXXX")
  cp -p "$(git rev-parse --git-path index)" "$index"
  GIT_INDEX_FILE=$index git add -A
  tree=$(GIT_INDEX_FILE=$index git write-tree)
}

case "$verb" in
take)
  git update-ref -d "$tested"
  base=$(merge_base) || exit 0
  write_tree
  commit=$(git -c user.name=factory -c user.email=factory@localhost commit-tree "$tree" -p "$base" -m 'factory tested tree')
  git update-ref "$tested" "$commit"
  ;;
keep)
  # a run that was told to leave the unit tests out proves nothing about them
  [ -z "${UNIT_SHARD:-}" ] || exit 0
  commit=$(git rev-parse -q --verify "$tested") || exit 0
  # the slot can wait for minutes: a tree edited since `take` may not be the one the tests ran over
  write_tree
  if [ "$tree" != "$(git rev-parse "$commit^{tree}")" ]; then
    echo "==> the tree changed while check-fast ran: not stored as green, the next run reads from the run before it"
    exit 0
  fi
  git update-ref "$green" "$commit"
  ;;
read)
  commit=$(git rev-parse -q --verify "$green") || exit 0
  base=$(merge_base) || exit 0
  parent=$(git rev-parse -q --verify "$commit^1") || exit 0
  if [ "$parent" = "$base" ]; then echo "$commit"; fi
  ;;
esac
