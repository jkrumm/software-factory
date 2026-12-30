#!/usr/bin/env bash
# The unit tests of what the branch changed (Makefile test-unit-changed): the test files the branch itself edited or added run first,
# then the rest of the changed set. A red run used to find a lead's own failing test after the green ones (59 s of 89 files in a
# measured run), and every rerun after a fix paid that again; the lead's own test files go first, so that red costs seconds. Each
# file runs once, so the coverage is the one `bun test --changed` gives.
# Usage: unit-changed.sh <merge-base> [bun test flags...]; it runs in a test slot, where FACTORY_JUNIT_DIR holds the results.
# UNIT_SINCE, when it names a commit this repository holds, replaces the merge base in every read below: the tree
# `make check-fast` last passed on (scripts/unit-since.sh).
# Plain bash 3.2 (the mini's /bin/bash): no mapfile.
set -euo pipefail

base=$1
shift

since=${UNIT_SINCE:-}
if [ -z "$since" ]; then
  echo "==> changes are read against the merge base $base"
elif git cat-file -e "$since^{commit}"; then
  base=$since
  echo "==> changes are read against $base, the tree the last green check-fast of this worktree tested (UNIT_SINCE= turns it off)"
else
  echo "==> UNIT_SINCE=$since is no commit here: changes are read against the merge base $base"
fi

# The JUnit flags of the run named $1 (none outside a slot).
flags=()
junit() {
  flags=()
  if [ -n "${FACTORY_JUNIT_DIR:-}" ]; then flags=(--reporter=junit "--reporter-outfile=$FACTORY_JUNIT_DIR/$1.xml"); fi
}

own=()
while IFS= read -r file; do
  if [ -f "$file" ]; then own+=("$file"); fi
done < <({ git diff --name-only --diff-filter=d "$base"; git ls-files --others --exclude-standard; } |
  { grep -E '^(apps|packages|scripts|integrations)/.*\.(test|spec)\.[cm]?[jt]sx?$' || true; } | sort -u)

# A test that walks a source tree imports none of what it reads, so `--changed` leaves it out. It names what it walks in a line
# `// scans: <git pathspec> ...` and runs when a file under one of them changed, was added or was removed.
scanners=0
# git grep exits 1 for no match; anything above is a tree that could not be read.
marked=$(git grep --untracked -lE '^// scans: ' -- 'apps/*.test.ts*' 'packages/*.test.ts*' 'scripts/*.test.ts*' 'integrations/*.test.ts*') || [ $? -eq 1 ]
while IFS= read -r file; do
  [ -n "$file" ] || continue
  read -ra specs <<<"$(sed -n 's|^// scans: ||p' "$file" | tr '\n' ' ')"
  untracked=$(git ls-files --others --exclude-standard -- "${specs[@]}")
  if [ -z "$untracked" ] && git diff --quiet "$base" -- "${specs[@]}"; then continue; fi
  case " ${own[*]-} " in *" $file "*) continue ;; esac
  own+=("$file")
  scanners=$((scanners + 1))
done <<<"$marked"

bail=0
for arg in "$@"; do
  case "$arg" in --bail*) bail=1 ;; esac
done

ignore=()
own_rc=0
# A heavy test names, in a line `// heavy: <list file>`, a file of git pathspecs, one a line. A change outside them leaves the test
# to CI, which runs every unit test: an edit in the contract package reaches the landing tests through the CLI they start, and they
# were more than half the test time of a wide run (measured 2026-12-27). One the branch edited is its own and has its turn above.
heavy=0
marked=$(git grep --untracked -lE '^// heavy: ' -- 'apps/*.test.ts*' 'packages/*.test.ts*' 'scripts/*.test.ts*' 'integrations/*.test.ts*') || [ $? -eq 1 ]
while IFS= read -r file; do
  [ -n "$file" ] || continue
  case " ${own[*]-} " in *" $file "*) continue ;; esac
  list=$(sed -n 's|^// heavy: ||p' "$file")
  if [ ! -f "$list" ]; then echo "unit-changed.sh: $file names the list '$list', which does not exist" >&2; exit 2; fi
  specs=("$list")
  while IFS= read -r spec || [ -n "$spec" ]; do [ -z "$spec" ] || specs+=("$spec"); done <"$list"
  untracked=$(git ls-files --others --exclude-standard -- "${specs[@]}")
  if [ -n "$untracked" ] || ! git diff --quiet "$base" -- "${specs[@]}"; then continue; fi
  ignore+=("--path-ignore-patterns=$file")
  heavy=$((heavy + 1))
done <<<"$marked"
if [ "$heavy" -gt 0 ]; then echo "==> $heavy heavy test files are left to CI: the branch changed nothing their lists name (// heavy:)"; fi
if [ "${#own[@]}" -gt 0 ]; then
  echo "==> unit tests the branch itself changed ($((${#own[@]} - scanners)) files) and those that scan what it changed ($scanners), before the rest"
  junit unit-changed-own
  bun test ${flags[@]+"${flags[@]}"} "$@" "${own[@]/#/./}" || own_rc=$?
  # A bailing run stops at its first failure; one that lists every failure (UNIT_BAIL=) goes on to the rest.
  if [ "$own_rc" -ne 0 ] && [ "$bail" -eq 1 ]; then exit "$own_rc"; fi
  for file in "${own[@]}"; do ignore+=("--path-ignore-patterns=$file"); done
fi

junit unit-changed
rest_rc=0
bun test ${flags[@]+"${flags[@]}"} "$@" "--changed=$base" --pass-with-no-tests ${ignore[@]+"${ignore[@]}"} ./apps ./packages ./scripts ./integrations || rest_rc=$?
if [ "$own_rc" -ne 0 ]; then exit "$own_rc"; fi
exit "$rest_rc"
