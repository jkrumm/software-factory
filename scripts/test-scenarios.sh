#!/usr/bin/env bash
# The scenario files of one CI shard (`test-scenarios.sh 1/3`), or all of them with no argument. The files named in
# tests/scenarios/serial.txt run one at a time after the rest, which run in UNIT_PARALLEL's worker processes (the make target
# passes it as PARALLEL). BAIL is --bail locally, empty in CI. Each run writes its own JUnit file under FACTORY_JUNIT_DIR.
set -u

shard="${1:-}"
parallel="${PARALLEL-"--parallel=4"}"
bail="${BAIL:-}"
serial_list="tests/scenarios/serial.txt"

if [ -n "$shard" ]; then
  files=$(bun scripts/shard.ts scenarios "$shard") || exit 1
else
  files=$(cd tests && find . -name '*.test.ts' -not -path '*/node_modules/*' | sed 's#^\./#./tests/#' | sort)
fi

serial_names=$(grep -v '^#' "$serial_list" | grep -v '^\s*$' | sed 's#^#./tests/#')

parallel_files=()
serial_files=()
for file in $files; do
  if printf '%s\n' "$serial_names" | grep -qxF "$file"; then
    serial_files+=("$file")
  else
    parallel_files+=("$file")
  fi
done

junit() {
  if [ -n "${FACTORY_JUNIT_DIR:-}" ]; then printf -- '--reporter=junit --reporter-outfile=%s/%s.xml' "$FACTORY_JUNIT_DIR" "$1"; fi
}

status=0
if [ ${#parallel_files[@]} -gt 0 ]; then
  echo "==> scenarios, ${#parallel_files[@]} files in ${parallel} workers"
  # shellcheck disable=SC2086
  bun test $bail $(junit scenarios) $parallel "${parallel_files[@]}" || status=$?
fi
if [ ${#serial_files[@]} -gt 0 ] && { [ $status -eq 0 ] || [ -z "$bail" ]; }; then
  echo "==> scenarios, ${#serial_files[@]} files one at a time (tests/scenarios/serial.txt)"
  # shellcheck disable=SC2086
  bun test $bail $(junit scenarios-serial) "${serial_files[@]}" || status=$?
fi
exit $status
