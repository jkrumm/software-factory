#!/usr/bin/env bash
# The static checks of a lead's `make check-fast` (Makefile check-static-steps): one `factory slot run`, so placement picks where
# they run (project.yaml `steps.static-steps`): a step host with room, else a mini test slot, else the line, from which either
# may still take them (a wait past 45 min exits 75). The command is a bare `make`: a step host lacks the mini's path.
# In CI, on a step host (CI is set there) and without the factory CLI they run where they are.
# Usage: static-steps.sh <make>: the make for a run where they are.
set -uo pipefail

make=$1
if [ -z "${CI:-}" ] && command -v factory >/dev/null 2>&1; then
  exec factory slot run --name "software-factory static-steps" -- make --no-print-directory check-static-steps
fi
exec "$make" --no-print-directory check-static-steps
