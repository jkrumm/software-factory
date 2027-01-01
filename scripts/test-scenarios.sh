#!/usr/bin/env bash
# The scenario files of one CI shard (`test-scenarios.sh 1/3`), or all of them with no argument. The files named in
# tests/scenarios/serial.txt run one at a time after the rest, which run in worker processes (PARALLEL, the make target
# passes UNIT_PARALLEL; empty = serial). BAIL is --bail locally, empty in CI. Each run writes its own JUnit file under
# FACTORY_JUNIT_DIR when the slot sets it.

shard="${1:-}"
parallel="${PARALLEL-"--parallel=4"}"
bail="${BAIL:-}"
serial_list="tests/scenarios/serial.txt"

if [ -n "${FILES:-}" ]; then
  # the files `make quick` picked (scripts/quick.ts), one a line
  files=$FILES
elif [ -n "$shard" ]; then
  files=$(bun scripts/shard.ts scenarios "$shard") || exit 1
else
  files=$(cd tests && find . -name '*.test.ts' -not -path '*/node_modules/*' | sed 's#^\./#./tests/#' | sort)
fi

serial_entries=$(grep -v '^#' "$serial_list" | grep -v '^[[:space:]]*$')
serial_names=$(printf '%s\n' "$serial_entries" | sed 's#^#./tests/#')
while IFS= read -r entry; do
  [ -z "$entry" ] && continue
  if [ ! -f "tests/$entry" ]; then
    echo "$serial_list names tests/$entry, which does not exist: fix or remove the line" >&2
    exit 1
  fi
done <<< "$serial_entries"

parallel_files=()
serial_files=()
for file in $files; do
  if printf '%s\n' "$serial_names" | grep -qxF "$file"; then
    serial_files+=("$file")
  else
    parallel_files+=("$file")
  fi
done

# run_suite <junit name> <parallel flag or empty> <files...>
run_suite() {
  local name="$1" workers="$2"
  shift 2
  local junit=()
  if [ -n "${FACTORY_JUNIT_DIR:-}" ]; then
    junit=(--reporter=junit --reporter-outfile="$FACTORY_JUNIT_DIR/$name.xml")
  fi
  bun test ${bail:+"$bail"} "${junit[@]}" ${workers:+"$workers"} "$@"
}

status=0
if [ ${#parallel_files[@]} -gt 0 ]; then
  echo "==> scenarios, ${#parallel_files[@]} files${parallel:+ in $parallel}"
  run_suite scenarios "$parallel" "${parallel_files[@]}" || status=$?
fi
if [ ${#serial_files[@]} -gt 0 ] && { [ $status -eq 0 ] || [ -z "$bail" ]; }; then
  echo "==> scenarios, ${#serial_files[@]} files one at a time (tests/scenarios/serial.txt)"
  run_suite scenarios-serial "" "${serial_files[@]}" || status=$?
fi
exit $status
