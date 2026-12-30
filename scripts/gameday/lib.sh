#!/usr/bin/env bash
# Shared by the gameday scripts. Sourced, not run.
# shellcheck disable=SC2034
set -euo pipefail

GAMEDAY_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$GAMEDAY_DIR/../.." && pwd)
SOURCE_ROOT=${GAMEDAY_SOURCE_ROOT:-$HOME/SourceRoot}
REMOTES=${GAMEDAY_REMOTES:-$HOME/.local/share/factory/gameday-remotes}
EVIDENCE=${GAMEDAY_EVIDENCE:-$HOME/.local/share/factory/gameday-evidence}
REPO_NAME=${GAMEDAY_REPO:-factory-gameday}
LABEL=com.jkrumm.software-factory

# The factory CLI with the token resolved at run time (never in a tracked file).
GD_TPL="$ROOT/.env.tpl"
fx() { secrets-run run --env-file="$GD_TPL" -- factory "$@"; }

# A read-only query against the factory schema, rows as `|`-separated text. The password never leaves the child.
# shellcheck disable=SC2016 # the child script is single-quoted on purpose
db() { secrets-run run --env-file="$GD_TPL" -- sh -c 'PGPASSWORD=$FACTORY_DB_PASSWORD exec psql -h 127.0.0.1 -U factory -d shared -At -F "|" -c "$1"' sh "$1"; }

now_utc() { perl -MTime::HiRes=time -MPOSIX=strftime -e '$t = time; printf "%s.%03dZ\n", strftime("%Y-%m-%dT%H:%M:%S", gmtime($t)), ($t - int($t)) * 1000'; }
now_ms() { perl -MTime::HiRes=time -e 'printf "%d\n", time*1000'; }

# Evidence carries no home directory, host name or address; SCRUB_TARGET: an ssh target a run speaks to.
scrub() { sed -E -e "s|${SCRUB_TARGET:-<target>}|<target>|g" -e "s|$HOME|~|g" -e "s|$(hostname -s)|<host>|g" -e "s|$(id -un)|<user>|g" -e 's/[0-9]{1,3}(\.[0-9]{1,3}){3}/<ip>/g'; }

# `log <line>` appends to the run's timeline (TIMELINE, else the shared log) and prints it.
log() { printf '%s %s\n' "$(now_utc)" "$*" | scrub | tee -a "${TIMELINE:-$EVIDENCE/log.txt}"; }

# The LaunchAgent's own process and the server it runs: bash (secrets-run) is the job, `bun apps/server/src/main.ts` its child.
job_pid() { launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | awk '$1 == "pid" && $2 == "=" { print $3 }'; }
server_pid() {
  local job
  job=$(job_pid)
  [[ -n $job ]] || return 1
  pgrep -P "$job" -f '^bun apps/server/src/main.ts' | head -1
}

healthy() { curl -fsS --max-time 2 http://127.0.0.1:7793/health 2>/dev/null | jq -e '.status == "ok"' >/dev/null; }

# An Issue's card from the read API, as JSON; empty when it cannot be read.
card() { fx issue show "$1" --format json 2>/dev/null || true; }

FACTORY_HOME=${FACTORY_ROOT:-$HOME/.software-factory}
DATA_DIR=$FACTORY_HOME/data
SCRATCH=$SOURCE_ROOT/$REPO_NAME

load_avg() { sysctl -n vm.loadavg 2>/dev/null | awk '{ printf "%d", $2 }'; }

# Why the drill must not run now, or nothing.
skip_reason() {
  local lock=$DATA_DIR/deploy.lock pid load max
  if [[ -L $lock ]]; then
    pid=$(readlink "$lock")
    if [[ $pid =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then echo "a deploy holds its lock (pid $pid)"; return; fi
  fi
  max=${LOAD_MAX:-$(($(sysctl -n hw.ncpu 2>/dev/null || echo 4) * 8))}
  load=$(load_avg)
  if [[ $max -gt 0 && $load =~ ^[0-9]+$ ]] && ((load > max)); then echo "the host load $load is over the deploy's gate $max"; return; fi
  healthy || echo "the factory is not healthy"
}

# The leads of the scratch repo push to its remote from their own worktrees, so the checkout lags it: catch up first.
scratch_catch_up() {
  git -C "$SCRATCH" pull --quiet --rebase --autostash origin master || { git -C "$SCRATCH" rebase --abort 2>/dev/null; return 1; }
}

# The scratch repo and its deploy target exist; made here when they do not.
ensure_scratch() {
  [[ -e $SCRATCH/.git/factory-gameday ]] || "$GAMEDAY_DIR/setup.sh" || return 1
  scratch_catch_up || return 1
  if ! git -C "$SCRATCH" cat-file -e HEAD:Makefile 2>/dev/null; then
    cp "$GAMEDAY_DIR/template/Makefile" "$SCRATCH/Makefile" || return 1
    git -C "$SCRATCH" add Makefile || return 1
    git -C "$SCRATCH" commit --quiet -m "chore: a deploy target for the drill" || return 1
  fi
  # Pushed on every run, so a commit an earlier run could not push is pushed now. A lead may push between the catch-up and
  # this push: catch up once more and push again.
  git -C "$SCRATCH" push --quiet origin master || { scratch_catch_up && git -C "$SCRATCH" push --quiet origin master; }
}

