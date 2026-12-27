#!/usr/bin/env bash
# make drill: five failure cases on the live factory, driven through the scratch project (setup.sh), one line each:
# GREEN, NOT GREEN or SKIPPED. A case that is NOT GREEN files a signal "Drill: <case> failed" with its scrubbed timeline in
# software-factory (nobody is paged); the exit code is 1 when one failed. The five cases:
#   killed server   kill -9 under a working lead; the Issue closes done                       (scratch.sh --kill-server)
#   hung pass       the stall switch holds a pass; the watchdog ends the process; /health is ok again
#   lost program    the lead's program is killed in its terminal; the session starts again; the Issue closes done (scratch.sh --kill-program)
#   deploy killed   the scratch project's `make deploy` sleeps under `factory deploy-lock` and is killed; the next deploy takes the lock
#   rollback        `make rollback` twice, back and forward, /health reports each sha; skipped when the two releases differ in migrations
# During a deploy, over the deploy's load gate or with the factory unhealthy every case is SKIPPED and the exit code is 0.
# Never restart the core: a restart was seen to keep the programs, the death of the holder ends them all. Each kill marks itself deliberate (kill-server.sh; the watchdog and
# the rollback do it themselves), so the heartbeat pages nobody.
# Usage: drill.sh        DRY_RUN=1 drill.sh prints the five cases and touches nothing
# shellcheck disable=SC1091,SC2329 # the case_* functions are called by name
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

DRY_RUN=${DRY_RUN:-}
FACTORY_HOME=${FACTORY_ROOT:-$HOME/.software-factory}
DATA_DIR=$FACTORY_HOME/data
RELEASES=$FACTORY_HOME/releases
HEALTH_URL=http://127.0.0.1:7793/health
SERVER_ERR_LOG=$HOME/Library/Logs/software-factory.err.log
SCRATCH=$SOURCE_ROOT/$REPO_NAME
# The held pass's hang limit (the stall file's content): short, so the case does not wait out the loop's own 20 minutes.
STALL_LIMIT_MS=5000
STALL_LOOP=reaper

# `factory away check drill` reads these titles and the GREEN, SKIPPED and NOT GREEN lines (apps/cli/src/away-check.ts).
CASES="killed-server hung-pass lost-program deploy-killed rollback"
title_of() {
  case $1 in
    killed-server) echo "killed server" ;;
    hung-pass) echo "hung pass" ;;
    lost-program) echo "lost program" ;;
    deploy-killed) echo "deploy killed half way" ;;
    rollback) echo "rollback" ;;
  esac
}
plan_of() {
  case $1 in
    killed-server) echo "kill -9 the server under a working scratch lead; the Issue closes done" ;;
    hung-pass) echo "hold a $STALL_LOOP pass with the stall switch; the watchdog ends the server; /health is ok again" ;;
    lost-program) echo "kill the scratch lead's program in its terminal; the session starts again; the Issue closes done" ;;
    deploy-killed) echo "kill the scratch project's make deploy under factory deploy-lock; the next deploy takes the lock" ;;
    rollback) echo "make rollback twice (back, forward); /health reports each sha; skipped when the releases differ in migrations" ;;
  esac
}

if [[ -n $DRY_RUN ]]; then
  for slug in $CASES; do echo "[dry-run] would run $(title_of "$slug"): $(plan_of "$slug")"; done
  exit 0
fi

version() { curl -fsS --max-time 2 "$HEALTH_URL" 2>/dev/null | jq -r '.version // empty'; }
load_avg() { sysctl -n vm.loadavg 2>/dev/null | awk '{ printf "%d", $2 }'; }
migrations_of() { (cd "$RELEASES/$1/apps/server/migrations" && printf '%s\n' *) | sort; } # $1 sha
read_sha() { [[ -r $1 ]] && tr -d '[:space:]' <"$1" || true; }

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

# Files the case's signal in software-factory: the result and the tail of its scrubbed timeline.
file_signal() { # $1 title, $2 timeline
  local text
  text=$(printf 'The weekly drill (make drill) ended this case NOT GREEN: %s\n\nTimeline (scrubbed, the tail):\n%s\n' "$RESULT" "$(tail -c 12000 "$2" | scrub)" | scrub)
  fx signal file --from agent:software-factory --repo software-factory --title "Drill: $1 failed" --text "$text" --format plain >>"$2" 2>&1 \
    || echo "  (the signal could not be filed; the evidence is $2)"
}

# The pid a `factory deploy-lock` lock names, or nothing: its link reads `<pid>@<start time>` (apps/cli/src/pid-lock.ts).
lock_pid() { # $1 lock
  local target
  target=$(readlink "$1" 2>/dev/null) || return 0
  [[ $target =~ ^([0-9]+)(@.*)?$ ]] && echo "${BASH_REMATCH[1]}"
  return 0
}

# scratch.sh as a case: its last verdict line is the result.
scratch_case() { # $1 flag, $2 run id
  local out=$TIMELINE.out rc=0 last
  "$GAMEDAY_DIR/scratch.sh" "$1" "$2" >"$out" 2>&1 || rc=$?
  cat "$out" >>"$TIMELINE"
  if ((rc == 3)); then RESULT=$(grep -F 'SKIPPED: ' "$out" | tail -1 | sed 's/^.*SKIPPED: //' || true); return 3; fi
  last=$(grep -E 'GREEN: ' "$out" | tail -1 || true)
  if [[ -n $last ]]; then RESULT=${last##*GREEN: }; else RESULT="no verdict (exit $rc): $(tail -1 "$out" | scrub)"; fi
  return "$rc"
}

case_killed_server() { scratch_case --kill-server "${STAMP}a"; }
case_lost_program() { scratch_case --kill-program "${STAMP}c"; }

case_hung_pass() {
  local stall=$DATA_DIR/drill/stall-$STALL_LOOP before now seen0 seen kicker t0 left=1
  before=$(server_pid) || { RESULT="no server process under the LaunchAgent"; return 1; }
  seen0=$(grep -c "watchdog: a $STALL_LOOP pass" "$SERVER_ERR_LOG" 2>/dev/null || true)
  mkdir -p "$DATA_DIR/drill"
  echo "$STALL_LIMIT_MS" >"$stall"
  log "stall: $stall holds the next $STALL_LOOP pass (hang limit ${STALL_LIMIT_MS} ms), server pid $before"
  t0=$(now_ms)
  # The pass is held when it starts, so the CLI call waits for it: it is left to end with the server.
  fx loop run "$STALL_LOOP" >/dev/null 2>&1 &
  kicker=$!
  for _ in $(seq 1 360); do
    now=$(server_pid || true)
    if [[ -n $now && $now != "$before" ]] && healthy; then left=0; break; fi
    sleep 0.5
  done
  kill "$kicker" 2>/dev/null || true
  if ((left)); then
    rm -f "$stall"
    RESULT="the server did not end and come back within 180 s of the stall (still pid $before)"
    return 1
  fi
  seen=$(grep -c "watchdog: a $STALL_LOOP pass" "$SERVER_ERR_LOG" 2>/dev/null || true)
  log "stall: server back as pid $now, healthy $(($(now_ms) - t0)) ms after the stall"
  if [[ -e $stall ]]; then
    rm -f "$stall"
    RESULT="the new server did not remove the stall file at boot"
    return 1
  fi
  if ((${seen:-0} <= ${seen0:-0})); then
    RESULT="the server changed pid but the watchdog's exit line is not in its log"
    return 1
  fi
  RESULT="the watchdog ended the server over a held $STALL_LOOP pass; /health ok again as pid $now after $(($(now_ms) - t0)) ms, the stall file gone"
}

case_deploy_killed() {
  local lock=${FACTORY_DEPLOY_LOCK_DIR:-$HOME/.local/state/factory/deploy-locks}/$REPO_NAME.lock holder deploy child t0 rc=0 n
  holder=$(lock_pid "$lock")
  if [[ -n $holder ]] && kill -0 "$holder" 2>/dev/null; then
    RESULT="the scratch project's deploy lock is held by a live pid ($holder); nothing to drill now"
    return 3
  fi
  holder=""
  DRILL_DEPLOY_SLEEP=300 factory deploy-lock --project "$REPO_NAME" -- make -C "$SCRATCH" deploy >>"$TIMELINE" 2>&1 &
  deploy=$!
  for _ in $(seq 1 60); do
    holder=$(lock_pid "$lock")
    # only this deploy's own pid is ever killed below: not a dead holder's leftover link, not another caller's lock
    [[ $holder == "$deploy" ]] && break
    holder=""
    sleep 0.5
  done
  if [[ -z $holder ]]; then
    # TERM reaches the deploy's make too, so no sleeping deploy is left behind
    kill "$deploy" 2>/dev/null || true
    RESULT="the deploy did not take the scratch project's lock within 30 s (the lock reads '$(readlink "$lock" 2>/dev/null || true)')"
    return 1
  fi
  child=$(pgrep -P "$holder" | head -1 || true)
  log "deploy: pid $holder holds the lock; its make is pid ${child:-none}; killing both with -9"
  kill -9 "$holder" 2>/dev/null || true
  if [[ -n $child ]]; then kill -9 -- "-$child" 2>/dev/null || kill -9 "$child" 2>/dev/null || true; fi
  t0=$(now_ms)
  FACTORY_DEPLOY_LOCK_WAIT_MS=30000 factory deploy-lock --project "$REPO_NAME" -- make -C "$SCRATCH" deploy >>"$TIMELINE" 2>&1 || rc=$?
  n=$(($(now_ms) - t0))
  if ((rc != 0)); then RESULT="the next deploy did not run after the kill (exit $rc after $n ms)"; return 1; fi
  RESULT="the next deploy took the lock $n ms after the kill and ran"
}

case_rollback() {
  local live prev diff v
  live=$(read_sha "$DATA_DIR/deployed-sha") prev=$(read_sha "$DATA_DIR/previous-sha")
  if [[ -z $live || -z $prev || ! -d $RELEASES/$prev/apps/server/migrations || ! -d $RELEASES/$live/apps/server/migrations ]]; then
    RESULT="the live release or the previous one is not on disk; nothing to roll back to"
    return 3
  fi
  diff=$(comm -3 <(migrations_of "$live") <(migrations_of "$prev") | tr -d '\t' | tr '\n' ' ')
  if [[ -n $diff ]]; then
    RESULT="the releases differ in migrations (${diff% }); the live swap is drilled only where it cannot meet a drop"
    return 3
  fi
  v=$(version)
  if [[ $v != "$live" ]]; then RESULT="/health reports ${v:-nothing}, deployed-sha says ${live:0:12}"; return 1; fi
  log "rollback: ${live:0:12} -> ${prev:0:12}"
  factory deploy-lock --project software-factory -- make -C "$ROOT" rollback >>"$TIMELINE" 2>&1 || true
  v=$(version)
  if [[ $v != "$prev" ]]; then
    RESULT="after the first rollback /health reports ${v:-nothing}, not ${prev:0:12}"
    return 1
  fi
  log "rollback: ${prev:0:12} is live; forward to ${live:0:12}"
  factory deploy-lock --project software-factory -- make -C "$ROOT" rollback >>"$TIMELINE" 2>&1 || true
  v=$(version)
  if [[ $v == "$prev" ]]; then
    # The forward swap failed and the factory is on the older release: one more try, so the drill does not leave it there.
    log "rollback: still on ${prev:0:12}; forward to ${live:0:12} once more"
    factory deploy-lock --project software-factory -- make -C "$ROOT" rollback >>"$TIMELINE" 2>&1 || true
    v=$(version)
    RESULT="the forward rollback failed once (${live:0:12} was restored by a second try: $([[ $v == "$live" ]] && echo yes || echo "no, /health reports ${v:-nothing}"))"
    return 1
  fi
  if [[ $v != "$live" ]]; then
    RESULT="after the second rollback /health reports ${v:-nothing}, not ${live:0:12}; the live release to restore is ${live:0:12}"
    return 1
  fi
  RESULT="rolled back to ${prev:0:12} and forward to ${live:0:12}; /health reported each"
}

failed=0
run_case() { # $1 slug
  local slug=$1 title status=0
  title=$(title_of "$slug")
  TIMELINE=$DRILL_DIR/$slug.txt
  export TIMELINE
  : >"$TIMELINE"
  RESULT=""
  # stdout is dropped: `log` writes the timeline itself, and a command whose output matters is redirected into it in the case.
  "case_${slug//-/_}" >/dev/null 2>>"$TIMELINE" || status=$?
  RESULT=$(scrub <<<"$RESULT")
  case $status in
    0) echo "GREEN $title: $RESULT" ;;
    3) echo "SKIPPED $title: $RESULT" ;;
    *)
      echo "NOT GREEN $title: $RESULT"
      failed=1
      file_signal "$title" "$TIMELINE"
      ;;
  esac
}

reason=$(skip_reason)
if [[ -n $reason ]]; then
  for slug in $CASES; do echo "SKIPPED $(title_of "$slug"): $reason"; done
  exit 0
fi

# Minutes since the epoch in hex (7 digits, plus the case letter: the 8 characters scratch.sh allows): unique per drill, since
# scratch.sh files its Issue under the idempotent key gd-<run> and a replayed run would judge an old Issue and commit.
STAMP=$(printf '%x' $(($(date -u +%s) / 60)))
DRILL_DIR=$EVIDENCE/drill-$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$DRILL_DIR"
if ! ensure_scratch >"$DRILL_DIR/setup.txt" 2>&1; then
  TIMELINE=$DRILL_DIR/setup.txt RESULT="the scratch project could not be made ready"
  echo "NOT GREEN setup: $RESULT"
  file_signal setup "$TIMELINE"
  exit 1
fi
for slug in $CASES; do run_case "$slug"; done
exit "$failed"
