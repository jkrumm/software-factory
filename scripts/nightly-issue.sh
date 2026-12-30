#!/usr/bin/env bash
# The title and the body of the issue the nightly report opens for one red job of .github/workflows/e2e-clock.yml.
# A person runs it by hand to read what would be opened: `scripts/nightly-issue.sh old-bundle <run-url> <sha>`.
# It prints the title on the first line and the body on the second.
set -euo pipefail

job="${1:-}"
run="${2:-<run-url>}"
sha="${3:-<sha>}"

case "$job" in
  e2e-clock)
    cmd='make e2e-clock'
    why="A browser test holds only at some hours of the day"
    ;;
  old-bundle)
    cmd='make old-bundle'
    why="The Console of a commit a day old asks in a storm, or shows the error page, against today's server"
    ;;
  *)
    echo "usage: nightly-issue.sh e2e-clock|old-bundle [run-url] [sha]" >&2
    exit 2
    ;;
esac

echo "The nightly $job run is red"
echo "$run at $sha. $why: run \`$cmd\`. Close this issue with the fix."
