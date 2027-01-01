#!/bin/bash
# Which branch is released, sourced by deploy.sh and verify.sh where FACTORY_REF names none. With `deploy.cadence` in the
# default branch's project.yaml it is `green`, the last commit all tests passed on (the server moves it after a batch run,
# apps/server/src/adapters/git/green.ts), once origin has it; otherwise master.

# 0: project.yaml at $2 of the repo $1 states deploy.cadence; 1: it does not; 2: it cannot be read.
has_cadence() {
  local listed text
  listed=$(git -C "$1" ls-tree --full-tree --name-only "$2" project.yaml) || return 2
  [[ -n "$listed" ]] || return 1
  text=$(git -C "$1" show "$2:project.yaml") || return 2
  printf '%s' "$text" | bun -e 'const y = Bun.YAML.parse(await Bun.stdin.text()); process.exit(y?.deploy?.cadence ? 0 : 3)'
  case $? in
    0) return 0 ;;
    3) return 1 ;;
    *) return 2 ;;
  esac
}

# Prints `green` or `master`; non-zero: it cannot tell. $2: `remote` asks origin, `local` reads the tracking refs of $1 only.
release_ref() { # $1 repo dir, $2 remote|local
  local at=origin/master rc
  if [[ "$2" == remote ]]; then
    git -C "$1" fetch --quiet origin master || return 1
    at=FETCH_HEAD
  fi
  has_cadence "$1" "$at"
  rc=$?
  (( rc != 2 )) || return 1
  if (( rc == 1 )); then echo master; return 0; fi
  if [[ "$2" == remote ]]; then
    git -C "$1" ls-remote --exit-code --heads origin green >/dev/null
  else
    git -C "$1" rev-parse -q --verify refs/remotes/origin/green >/dev/null
  fi
  rc=$?
  case "$rc" in
    0) echo green ;;
    # ls-remote says 2 for no such branch, rev-parse 1
    1 | 2) [[ "$2" == remote && "$rc" == 1 ]] && return 1; echo master ;;
    *) return 1 ;;
  esac
}
