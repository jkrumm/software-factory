#!/usr/bin/env bash
# The static checks of a lead's `make check-fast` (Makefile check-static-steps): on a step host when one takes them at once,
# else in a mini test slot (a wait for one, as any slot's). The step host never waits: not in the line, not for a server that is away or deploying. Exit 75 is every way in which
# no host judged them (all busy, server away, a slot already held, the host failed); any other exit is the answer.
# In CI, on a step host (CI is set there) and without the factory CLI they run where they are.
# Usage: static-steps.sh <make>: the make for the run at home; the step host gets a bare `make`, since it lacks the mini's path.
set -uo pipefail

make=$1
if [ -z "${CI:-}" ] && command -v factory >/dev/null 2>&1; then
  FACTORY_SLOT_WAIT_MS=0 FACTORY_RESTART_WAIT_MS=0 FACTORY_DEPLOY_WAIT_MS=0 \
    factory slot run --off-mini --name "software-factory static-steps" -- make --no-print-directory check-static-steps
  rc=$?
  if [ "$rc" -ne 75 ]; then exit "$rc"; fi
  echo "==> no step host took the static checks: they queue for a mini test slot"
  exec factory slot run --name "software-factory static-steps" -- "$make" --no-print-directory check-static-steps
fi
exec "$make" --no-print-directory check-static-steps
