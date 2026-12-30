#!/bin/sh
# `make e2e E2E_FILES=…` (Makefile `e2e`): a picture a test writes to /tmp stays on the machine that ran it. One line, never a refusal.
for file in "$@"; do
  case $file in *.ts) ;; *) continue ;; esac
  if [ -f "$file" ] && grep -q "[\"'\`]/tmp[/\"'\`]" "$file"; then
    echo "e2e: $file writes to /tmp, which does not come back from another machine: write pictures to tests/e2e/out/look/" >&2
  fi
done
