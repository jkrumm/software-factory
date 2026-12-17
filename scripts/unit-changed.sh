#!/usr/bin/env bash
# The unit tests of what the branch changed (Makefile test-unit-changed): the test files the branch itself edited or added run first,
# then the rest of the changed set. A red run used to find a lead's own failing test after the green ones (59 s of 89 files in a
# measured run), and every rerun after a fix paid that again; the lead's own test files go first, so that red costs seconds. Each
# file runs once, so the coverage is the one `bun test --changed` gives.
# Usage: unit-changed.sh <merge-base> [bun test flags...]; it runs in a test slot, where FACTORY_JUNIT_DIR holds the results.
# Plain bash 3.2 (the mini's /bin/bash): no mapfile.
set -euo pipefail

base=$1
shift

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
  { grep -E '^(apps|packages|scripts|integrations)/.*\.test\.ts$' || true; } | sort -u)

ignore=()
if [ "${#own[@]}" -gt 0 ]; then
  echo "==> unit tests the branch itself changed (${#own[@]} files), before the rest"
  junit unit-changed-own
  bun test ${flags[@]+"${flags[@]}"} "$@" "${own[@]/#/./}"
  for file in "${own[@]}"; do ignore+=("--path-ignore-patterns=$file"); done
fi

junit unit-changed
exec bun test ${flags[@]+"${flags[@]}"} "$@" "--changed=$base" --pass-with-no-tests ${ignore[@]+"${ignore[@]}"} ./apps ./packages ./scripts ./integrations
