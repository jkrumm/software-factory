#!/bin/bash
# software-factory deploy (`make deploy`): releases, not an in-place clone. The pattern is agent-workflows' own.
#
#   ~/.software-factory/repo               the clone; fetch only, nothing runs from it
#   ~/.software-factory/releases/<sha>     one immutable export of a commit with its own node_modules
#   ~/.software-factory/current            symlink to the live release (the CLI link goes through it)
#   ~/.software-factory/data/{deployed,previous}-sha, started-at
#
# The live release is never written to: a new release is exported and installed beside it, the LaunchAgent is
# switched to it, and /health must report its sha. If it never does, the previous release is booted again (rollback)
# and the deploy exits 1. The plist points at the release path, not at `current`: the plist is then the single
# statement of what runs, and a swap of the symlink can never change a running server's code underneath it.
#
# The factory door (apps/door, its own LaunchAgent) is installed and restarted from the same release directory once the
# server is healthy. It never fails the deploy: a door that cannot start (no tokens file yet) is a warning here and a failed
# line in `make verify`, and the server it files into is untouched.
#
# `make rollback` (`deploy.sh rollback`) swaps back to the previous release (data/previous-sha) with the same steps as a deploy's switch:
# the plist, the service, /health at the old sha, then `current`, the CLI link, deployed-sha, the door. The two shas trade places, so a
# second rollback swaps forward again. Nothing is fetched or built: the previous release is on disk or the rollback is refused.
# Before it stops anything it runs the previous release's migrate-check, which says how far the schema is ahead of that release (a
# release boots on a schema that is ahead; nothing is undone) and refuses the rollback when that release would not boot.
#
# DRY_RUN=1 prints the plan and the rendered plist and stops, starts and deploys nothing (no fetch, no launchd, no ~/.local/bin). A
# deploy's dry run writes nothing. A rollback's dry run runs the previous release's migrate-check against the live database (rolled
# back) through its launcher, which resolves its secret refs and rewrites ~/.software-factory/env.launch.tpl (refs, no values).
#
# Everything lives inside `main`, called on the last line when the file is run (not when it is sourced): this file is
# tracked in the repo the deploy exports. After the release is built `main` re-executes that release's copy once
# (pinned to the same sha), so the orchestration that runs matches the code being deployed.

set -u
# A failing stage must fail its pipeline (the `git archive | tar` export); the two launchctl|awk probes below tolerate it.
set -o pipefail

LABEL="com.jkrumm.software-factory"
PORT=7793
DOOR_LABEL="com.jkrumm.factory-door"
DOOR_PORT=8796
# The Console is the server's second loopback listener (FACTORY_CONSOLE_PORT, default 7795); the mini's dev door publishes it on the tailnet (dotfiles' Caddyfile, NL26), not this script.
DOOR_PLIST="$HOME/Library/LaunchAgents/$DOOR_LABEL.plist"
# The door answers within a second or two when it can start at all.
DOOR_WAIT_SECS="${DOOR_WAIT_SECS:-20}"
# The branch to deploy: master, or another branch to prove a change live before it is merged (FACTORY_REF=<branch>). With no
# FACTORY_REF, `main` asks release-ref.sh, which picks `green` for a project with a release cadence.
REF="${FACTORY_REF:-master}"
[[ "$REF" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] || { echo "FACTORY_REF is not a plain branch name: $REF" >&2; exit 1; }
ROOT="${FACTORY_ROOT:-$HOME/.software-factory}"
REPO_DIR="$ROOT/repo"
RELEASES="$ROOT/releases"
CURRENT="$ROOT/current"
DATA_DIR="$ROOT/data"
SHA_FILE="$DATA_DIR/deployed-sha"
PREV_FILE="$DATA_DIR/previous-sha"
# The epoch the live release started at, taken before its launcher reads the settings file (settings_changed).
STARTED_FILE="$DATA_DIR/started-at"
KEEP_RELEASES=3
CLI_ENTRY="apps/cli/bin/factory.ts"
# What `~/.local/bin/factory` points at: the release's own bytecode-compiled executable (build_cli), never the source entry.
CLI_BIN="bin/factory"
BIN_DIR="$HOME/.local/bin"
CLI_LINK="$BIN_DIR/factory"
# The Claude account picker (packages/accounts). The live `claude-account` is dotfiles' link into `current` (`make claude-account-link`),
# so a deploy or a rollback changes what every caller runs.
ACCOUNTS_ENTRY="packages/accounts/bin/claude-account.ts"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
HEALTH_URL="http://127.0.0.1:$PORT/health"
# A cold start migrates the schema first. 60 s was enough on an idle host and not at a load of 200+ (issue 885: the new release
# and its rollback both missed it; 240 s was healthy), so the default leaves a loaded host room.
HEALTH_WAIT_SECS="${HEALTH_WAIT_SECS:-180}"
# The live service is not stopped while the host is starved: a deploy waits up to LOAD_WAIT_SECS for the one-minute load average
# to fall to LOAD_MAX (default 8 per core), then refuses with nothing changed. LOAD_MAX=0 turns the gate off.
LOAD_WAIT_SECS="${LOAD_WAIT_SECS:-600}"
LOAD_MAX="${LOAD_MAX:-$(( $(sysctl -n hw.ncpu 2>/dev/null || echo 4) * 8 ))}"
# A release put back on purpose (a rollback target, a redeploy of the live sha) is started up to this many times, with
# this pause between: a Postgres lock timeout at start (issue 830) cleared by itself minutes later, and the one
# attempt that met it left the whole factory down with its plist removed.
RESTART_ATTEMPTS="${RESTART_ATTEMPTS:-3}"
RESTART_PAUSE_SECS="${RESTART_PAUSE_SECS:-20}"
# Master moving while a release builds: the deploy builds the newer commit instead, at most this many releases in all.
DEPLOY_ROUNDS="${DEPLOY_ROUNDS:-3}"
# The stop and the health wait look this often (a fifth of a second): a poll of a whole second added half a second, on average, to each.
POLL_SECS=0.2
SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
SELF_DIR="$(dirname "$SELF")"
# shellcheck source=scripts/release-ref.sh
source "$SELF_DIR/release-ref.sh"
LOCK="$DATA_DIR/deploy.lock"
DRY_RUN="${DRY_RUN:-}"
# Set once this deploy has written the plist, so a rollback removes only what it wrote.
RENDERED_SHA=""

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

log() { echo "[deploy] $*"; }
die() { echo "[deploy] ERROR: $*" >&2; exit 1; }

# Print an action in a dry run, run it otherwise.
act() {
  if [[ -n "$DRY_RUN" ]]; then echo "[dry-run] would run: $*"; return 0; fi
  "$@"
}

read_sha() { [[ -f "$1" ]] && tr -d '[:space:]' < "$1"; }

# Atomic: a reader must never see a partial file.
write_atomic() { # $1 path, $2 content
  local tmp="$1.tmp.$$"
  printf '%s\n' "$2" > "$tmp" && mv -f "$tmp" "$1"
}

# The dotfiles heartbeat pages on every restart of a KeepAlive job; one epoch line marks this one deliberate.
# Best-effort: a failed write costs a false page, never a deploy.
mark_deliberate_restart() { # $1 label (default: the server's)
  local dir="$HOME/.local/state/devhost/deliberate-restart"
  { mkdir -p "$dir" && date +%s >> "$dir/${1:-$LABEL}"; } 2>/dev/null || true
}

render_plist() { # $1 template, $2 release dir, $3 sha -> stdout
  /usr/bin/sed -e "s|__HOME__|$HOME|g" -e "s|__RELEASE_DIR__|$2|g" -e "s|__SHA__|$3|g" "$1"
}

template_of() { echo "$1/deploy/$LABEL.plist.template"; } # $1 release dir
door_template_of() { echo "$1/deploy/$DOOR_LABEL.plist.template"; } # $1 release dir

# The door (apps/door) of a release posts to the server's HTTP API with FACTORY_DOOR_TOKEN, resolved from the release's
# .env.door.tpl, and reads the tokens file of its sources. The 401 of an unauthenticated POST proves a door is up, never which
# release's: `door_runs_from` reads that from launchd.
door_plan() { # $1 release dir, $2 sha: the one line that says which door starts
  log "door: apps/door from ${2:0:12}, launcher $1/scripts/launch-door.sh, credentials: FACTORY_DOOR_TOKEN from its .env.door.tpl, and the tokens file"
}
# The launcher the loaded door job runs ("" = not loaded).
door_runs_from() {
  launchctl print "gui/$(id -u)/$DOOR_LABEL" 2>/dev/null | awk '/arguments = \{/ { f = 1; next } f && /launch-door\.sh/ { print $1; exit }' || true
}

tail_logs() {
  local f
  for f in "$HOME/Library/Logs/software-factory.err.log" "$HOME/Library/Logs/software-factory.out.log"; do
    if [[ -f "$f" ]]; then echo "--- tail -n 40 $f" >&2; tail -n 40 "$f" >&2; fi
  done
}

loaded() { launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; }

# SIGTERM shutdown may take up to the plist's ExitTimeOut before launchd kills the process: wait that long and a bit.
unload_wait_secs() { # $1 plist or template
  local t
  t=$(plutil -extract ExitTimeOut raw -o - "$1" 2>/dev/null)
  echo $(( ${t:-120} + 10 ))
}

# The processes of the loaded service, one "<role> <pid>" a line (nothing = not running). launchd runs the secrets-run wrapper
# and the server is the child of it that leads a process group of its own (the wrapper's output filters stay in the wrapper's).
# `wait`: the wrapper and the server, the one holder of the database lock (the wrapper can end, and launchd drop the job, while
# the server is still in its SIGTERM shutdown). `below`: what the server started. It can run for minutes (a step host's ssh),
# a crash leaves it running too, and every effect has a deterministic key, so a stop never waits for it.
service_pids() {
  local root child servers=""
  root=$(launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | awk '$1 == "pid" && $2 == "=" { print $3; exit }' || true)
  [[ -n "$root" ]] || return 0
  echo "wait $root"
  for child in $(pgrep -P "$root" 2>/dev/null); do
    if [[ "$(ps -o pgid= -p "$child" 2>/dev/null | tr -d ' ')" == "$child" ]]; then servers="$servers $child"; fi
  done
  # No child leads a group (a launcher of another shape): the server is one of the children, so wait for each.
  [[ -n "$servers" ]] || servers=$(pgrep -P "$root" 2>/dev/null)
  for child in $servers; do
    echo "wait $child"
    pids_below "$child"
  done
}

pids_below() { # $1 pid
  local p
  for p in $(pgrep -P "$1" 2>/dev/null); do
    echo "below $p"
    pids_below "$p"
  done
}

# How many processes this deploy's stops left running (the `deploys.log` end line).
LEFT_RUNNING=0

# One line for each that is still alive: its pid and program name, never its arguments (they can carry a host or a value).
name_left_running() { # $@ pids
  local p state
  for p in $(printf '%s\n' "$@" | sort -un); do
    state=$(ps -o stat= -p "$p" 2>/dev/null | tr -d ' ')
    # Gone, or ended and not yet reaped.
    [[ -n "$state" && "$state" != Z* ]] || continue
    log "left running: pid $p ($(ps -o ucomm= -p "$p" 2>/dev/null | sed 's/ *$//')), started by the server"
    LEFT_RUNNING=$((LEFT_RUNNING + 1))
  done
}

any_alive() { # $@ pids
  local p
  for p in "$@"; do kill -0 "$p" 2>/dev/null && return 0; done
  return 1
}

# Waits until the service is unloaded AND the wrapper and the server are gone, so the next server finds the lock free.
stop_service() { # $1 max seconds to wait
  local role pid pids=() below=() end
  loaded || return 0
  while read -r role pid; do
    case "$role" in wait) pids+=("$pid") ;; below) below+=("$pid") ;; esac
  done < <(service_pids)
  mark_deliberate_restart
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null
  # Polled every POLL_SECS: the seconds between the process ending and the next start are the factory's outage.
  end=$((SECONDS + $1))
  while (( SECONDS <= end )); do
    if ! loaded && ! any_alive "${pids[@]:-}"; then name_left_running "${below[@]:-}"; return 0; fi
    # A drain can start a process too: what the server (every awaited pid but the wrapper, the first) has below it now.
    while read -r role pid; do below+=("$pid"); done < <(for pid in ${pids[@]+"${pids[@]:1}"}; do pids_below "$pid"; done)
    sleep "$POLL_SECS"
  done
  return 1
}

start_service() { # $1 release dir, $2 sha
  local tmp="$PLIST.tmp.$$"
  if ! { render_plist "$(template_of "$1")" "$1" "$2" > "$tmp" && plutil -lint "$tmp" >/dev/null; }; then
    echo "[deploy] ERROR: rendering the plist failed ($tmp)" >&2
    return 1
  fi
  mv -f "$tmp" "$PLIST" || return 1
  RENDERED_SHA="$2"
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
}

# The server answers /health with its version (FACTORY_VERSION = the sha it was started for); only that counts.
is_healthy() { # $1 sha
  local body
  body=$(curl -fsS --max-time 2 "$HEALTH_URL" 2>/dev/null) \
    && [[ "$(printf '%s' "$body" | jq -r '.status + " " + .version' 2>/dev/null)" == "ok $1" ]]
}

# The one-minute load average, whole number.
load_avg() { sysctl -n vm.loadavg 2>/dev/null | awk '{ printf "%d", $2 }'; }

# The deployed release answers /health: the gate protects a working service, so a service that is down has nothing to wait for.
live_is_up() { local sha; sha=$(read_sha "$SHA_FILE") && [[ -n "$sha" ]] && is_healthy "$sha"; }

# Returns 0 once the load is at or under LOAD_MAX, 1 when it stays above for LOAD_WAIT_SECS. Called before anything is stopped.
wait_calm_host() {
  local i=0 load
  (( LOAD_MAX > 0 )) || return 0
  live_is_up || return 0
  load=$(load_avg)
  while [[ "$load" =~ ^[0-9]+$ ]] && (( load > LOAD_MAX )); do
    if (( i >= LOAD_WAIT_SECS )); then
      echo "[deploy] host load $load stayed above $LOAD_MAX for ${LOAD_WAIT_SECS}s" >&2
      return 1
    fi
    (( i == 0 )) && log "host load $load is above $LOAD_MAX: waiting up to ${LOAD_WAIT_SECS}s before stopping the service"
    sleep "${LOAD_POLL_SECS:-10}"; i=$((i + ${LOAD_POLL_SECS:-10}))
    load=$(load_avg)
  done
  return 0
}

wait_healthy() { # $1 sha
  # By the clock, not by rounds: a round against a server that never answers takes curl's whole limit.
  local end=$((SECONDS + HEALTH_WAIT_SECS))
  while (( SECONDS <= end )); do
    is_healthy "$1" && return 0
    sleep "$POLL_SECS"
  done
  echo "[deploy] not healthy at ${1:0:12}" >&2
  return 1
}

# Starts a release that was healthy before and waits for it, again after a pause when it is not (stopping it first, so the
# next start finds the process lock free). Each failed attempt prints the log tails. Returns 0 once healthy.
restart_until_healthy() { # $1 release dir, $2 sha, $3 unload wait
  local attempt=1
  while :; do
    if start_service "$1" "$2" && wait_healthy "$2"; then return 0; fi
    (( attempt >= RESTART_ATTEMPTS )) && return 1
    echo "[deploy] ${2:0:12} did not become healthy (attempt $attempt of $RESTART_ATTEMPTS); trying again in ${RESTART_PAUSE_SECS}s" >&2
    tail_logs
    stop_service "$3" || echo "[deploy] WARNING: could not unload the service" >&2
    sleep "$RESTART_PAUSE_SECS"
    attempt=$((attempt + 1))
  done
}

is_sha() { [[ "$1" =~ ^[0-9a-f]{40}$ ]]; }

# The only place a release is deleted: the name must be a full sha, and both path parts are guarded against empty.
remove_release() { # $1 sha
  is_sha "$1" || die "refusing to remove '$1': not a 40-hex sha"
  rm -rf "${RELEASES:?}/${1:?}"
}

# Exports a commit and installs its dependencies beside the live release. A release with a `.complete` marker is
# reused untouched (a redeploy, a rollback target); anything else is a leftover of a failed build and is exported
# again from nothing. The marker is written last, so a half-built release can never be started.
build_release() { # $1 sha
  is_sha "$1" || die "'$1' is not a 40-hex sha"
  local dir="$RELEASES/$1"
  if [[ -f "$dir/.complete" ]]; then touch "$dir"; return 0; fi
  if [[ -e "$dir" ]]; then remove_release "$1"; fi
  mkdir -p "$dir"
  git -C "$REPO_DIR" archive --format=tar "$1" | tar -x -C "$dir" || { remove_release "$1"; die "exporting $1 failed"; }
  (cd "$dir" && bun install --frozen-lockfile) || { remove_release "$1"; die "bun install failed; the live release is untouched"; }
  build_console "$1" || { remove_release "$1"; die "the Console build failed; the live release is untouched"; }
  build_marks_bar "$1" || { remove_release "$1"; die "the marks toolbar build failed; the live release is untouched"; }
  build_cli "$1" || { remove_release "$1"; die "compiling the CLI failed; the live release is untouched"; }
  # The picker as one file beside the CLI entry: a machine with no checkout (the MacBook) pulls it from the live release (packages/accounts/docs/accounts.md). Not the service: a failure is a warning.
  (cd "$dir" && BUILD_COMMIT="${1:0:12}" bun packages/accounts/scripts/build.ts "$dir/packages/accounts/dist/claude-account" >/dev/null) || log "WARNING: building the single-file claude-account failed; the release has none"
  chmod +x "$dir"/scripts/*.sh "$dir/$CLI_ENTRY" "$dir/$ACCOUNTS_ENTRY"
  touch "$dir/.complete"
}

# Compiles the CLI of a release into one executable (`$dir/bin/factory`): bytecode, ESM (the entry has a top-level await), minified.
# A bun script entry transpiles its 289 modules on every call; the executable loads them precompiled. A release that has one is
# kept; a failed compile leaves nothing behind and returns 1, and nothing falls back to the source entry. The result is run once
# (`factory version`) and reads the release's role table with it (`factory role list`, the one file it reads from the release), so a binary that cannot start or find its files is never linked.
build_cli() { # $1 sha
  local dir="$RELEASES/$1" tmp="$RELEASES/$1/$CLI_BIN.tmp.$$"
  [[ -x "$dir/$CLI_BIN" ]] && return 0
  log "compiling the CLI of ${1:0:12}"
  mkdir -p "$dir/bin"
  if ! { (cd "$dir" && bun build --compile --bytecode --format=esm --minify "$CLI_ENTRY" --outfile "$tmp" >/dev/null) \
    && "$tmp" version >/dev/null && "$tmp" role list >/dev/null && mv -f "$tmp" "$dir/$CLI_BIN"; }; then
    rm -f "$tmp"
    return 1
  fi
}

# Builds the Console (apps/console) inside a release. A release without the app has nothing to build; a build that is there
# already is kept. Returns 1 when the build fails: the caller decides what that removes.
build_console() { # $1 sha
  local dir="$RELEASES/$1"
  [[ -f "$dir/apps/console/package.json" ]] || return 0
  [[ -f "$dir/apps/console/dist/index.html" ]] && return 0
  log "building the Console of ${1:0:12}"
  (cd "$dir" && bun run --cwd apps/console build)
}

# Builds the toolbar script of a release (packages/marks-bar/dist/toolbar.js, which the marks listener serves). Like the Console:
# a release without the package has nothing to build, a build that is there is kept, and 1 means the caller removes the release.
build_marks_bar() { # $1 sha
  local dir="$RELEASES/$1"
  [[ -f "$dir/packages/marks-bar/package.json" ]] || return 0
  [[ -f "$dir/packages/marks-bar/dist/toolbar.js" ]] && return 0
  log "building the marks toolbar of ${1:0:12}"
  (cd "$dir" && bun run --cwd packages/marks-bar build)
}

# Keeps the newest $KEEP_RELEASES completed releases plus the ones named in the arguments; removes older ones.
# Only entries named like a sha are considered (anything else in releases/ is left alone).
prune_releases() { # $@ shas never to remove
  local n=0 d keep k
  while IFS= read -r d; do
    is_sha "$d" || continue
    [[ -f "$RELEASES/$d/.complete" ]] || continue
    n=$((n + 1))
    (( n <= KEEP_RELEASES )) && continue
    keep=""
    for k in "$@"; do [[ "$k" == "$d" ]] && keep=1; done
    [[ -n "$keep" ]] && continue
    log "pruning release ${d:0:12}"
    remove_release "$d"
  done < <(ls -1t "$RELEASES" 2>/dev/null)
}

# A service left booted out must not come back at the next login (RunAtLoad) on a release that failed: the plist goes,
# but only one this deploy rendered for that failed sha.
remove_failed_plist() { # $1 failed sha
  [[ "$RENDERED_SHA" == "$1" ]] || return 0
  rm -f "$PLIST" && echo "[deploy] removed $PLIST (the service stays down)" >&2
}

# The new build never became healthy: say so with the log tails, then put the previous release back.
roll_back() { # $1 failed sha, $2 previous sha ("" = none), $3 unload wait, $4 live sha ("" = none)
  echo "[deploy] ERROR: ${1:0:12} did not become healthy within ${HEALTH_WAIT_SECS}s" >&2
  tail_logs
  if ! stop_service "$3"; then echo "[deploy] WARNING: could not unload the service" >&2; fi
  if [[ -z "$2" ]]; then
    if [[ -n "$4" && "$4" == "$1" ]]; then
      # A redeploy of the live sha: same release, so the plist on disk is the live one. Start it once more.
      echo "[deploy] redeploy of the live sha ${1:0:12}: starting again from its plist" >&2
      if restart_until_healthy "$RELEASES/$1" "$1" "$3" >/dev/null 2>&1; then
        mark_up
        echo "[deploy] ${1:0:12} is up again. deployed-sha unchanged." >&2
      else
        echo "[deploy] ${1:0:12} is still not healthy. deployed-sha unchanged." >&2
      fi
      return 0
    fi
    remove_failed_plist "$1"
    echo "[deploy] no previous release (first deploy): left booted out so KeepAlive does not loop a failing launch. deployed-sha unchanged." >&2
    return 0
  fi
  echo "[deploy] rolling back to ${2:0:12}" >&2
  if [[ ! -f "$(template_of "$RELEASES/$2")" ]]; then
    echo "[deploy] ${2:0:12} has no plist template: left booted out" >&2
    remove_failed_plist "$1"
    return 0
  fi
  if restart_until_healthy "$RELEASES/$2" "$2" "$3"; then
    mark_up
    echo "[deploy] rollback OK: ${2:0:12} is healthy again. deployed-sha unchanged." >&2
  else
    stop_service "$3"
    # The plist on disk is the one of whichever release was rendered last; with RunAtLoad it would start that release at
    # the next login. Remove it (each call matches only a plist this deploy rendered).
    remove_failed_plist "$2"
    remove_failed_plist "$1"
    echo "[deploy] ROLLBACK FAILED: ${2:0:12} did not become healthy either; left booted out, plist removed." >&2
  fi
}

# The door's health is its 401: an unauthenticated POST is refused by a door that is up, whatever its tokens are.
door_answers() {
  [[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 -X POST -H 'x-factory-probe: 1' -H 'content-type: application/json' -d '{}' \
    "http://127.0.0.1:$DOOR_PORT/alert/kuma" 2>/dev/null)" == "401" ]]
}

# Installs the door from the release and restarts it. Never fails the deploy: it says why the door is not up and goes on.
deploy_door() { # $1 release dir, $2 sha
  local template tmp i=0
  template=$(door_template_of "$1")
  if [[ ! -f "$template" ]]; then log "WARNING: $template missing: the door is left as it is"; return 0; fi
  door_plan "$1" "$2"
  if [[ ! -f "$1/.env.door.tpl" ]]; then
    log "WARNING: $1/.env.door.tpl is missing: the door cannot start"
  else
    local key ref
    while IFS='=' read -r key ref; do
      secrets-run read "$ref" >/dev/null 2>&1 || log "WARNING: the door's $key ($ref) does not resolve through secrets-run: the door will not start"
    done < <(grep -hoE '^[A-Za-z_][A-Za-z0-9_]*=op://[^[:space:]]+' "$1/.env.door.tpl")
  fi
  tmp="$DOOR_PLIST.tmp.$$"
  if ! { render_plist "$template" "$1" "$2" > "$tmp" && plutil -lint "$tmp" >/dev/null; }; then
    rm -f "$tmp"; log "WARNING: rendering the door's plist failed: the door is left as it is"; return 0
  fi
  if launchctl print "gui/$(id -u)/$DOOR_LABEL" >/dev/null 2>&1; then
    mark_deliberate_restart "$DOOR_LABEL"
    launchctl bootout "gui/$(id -u)/$DOOR_LABEL" 2>/dev/null
    while (( i < 15 )) && launchctl print "gui/$(id -u)/$DOOR_LABEL" >/dev/null 2>&1; do sleep 1; i=$((i + 1)); done
  fi
  mv -f "$tmp" "$DOOR_PLIST" || { log "WARNING: cannot write $DOOR_PLIST"; return 0; }
  launchctl bootstrap "gui/$(id -u)" "$DOOR_PLIST" || { log "WARNING: launchctl bootstrap of the door failed"; return 0; }
  i=0
  while (( i < DOOR_WAIT_SECS )); do
    if door_answers; then
      if [[ "$(door_runs_from)" == "$1/scripts/launch-door.sh" ]]; then
        log "door OK: the door (apps/door) of ${2:0:12} answers on 127.0.0.1:$DOOR_PORT (401 to an unauthenticated POST)"
      else
        log "WARNING: a door answers on 127.0.0.1:$DOOR_PORT but launchd runs '$(door_runs_from)', not $1/scripts/launch-door.sh: read launchctl print gui/$(id -u)/$DOOR_LABEL"
      fi
      return 0
    fi
    sleep 1; i=$((i + 1))
  done
  log "WARNING: the door does not answer on 127.0.0.1:$DOOR_PORT after ${DOOR_WAIT_SECS}s (make verify fails until it does; create its tokens with: factory door token new <source>)"
  local f="$HOME/Library/Logs/factory-door.err.log"
  if [[ -f "$f" ]]; then echo "--- tail -n 5 $f" >&2; tail -n 5 "$f" >&2; fi
  return 0
}

# A host-local hook that follows a healthy deploy: an executable at $POST_DEPLOY_HOOK is started in the background with the
# release dir and the sha, its output in ~/Library/Logs/factory-post-deploy.log. This is how a client of the factory that
# lives on another machine (the Herdr glance on the owner's laptop, integrations/herdr) learns that master moved; what it
# does and where is that host's own business, kept out of this public repo. It never delays or fails the deploy.
POST_DEPLOY_HOOK="${FACTORY_POST_DEPLOY_HOOK:-$HOME/.config/factory/post-deploy}"
post_deploy_hook() { # $1 release dir, $2 sha
  [[ -x "$POST_DEPLOY_HOOK" ]] || return 0
  ( "$POST_DEPLOY_HOOK" "$1" "$2" >>"$HOME/Library/Logs/factory-post-deploy.log" 2>&1 </dev/null & ) || true
  log "post-deploy hook started: $POST_DEPLOY_HOOK (log: ~/Library/Logs/factory-post-deploy.log)"
}

# The lead image and the release's kit on every lead host (scripts/lead-kit.ts, which calls no host without `leads`). In the
# background: a first image build takes minutes, and no failure of it touches a deploy. A rollback runs it too, so the
# release it put back is the newest kit again.
LEAD_KIT_LOG="$HOME/Library/Logs/factory-lead-kit.log"
lead_kit() { # $1 release dir, $2 sha
  [[ -f "$1/scripts/lead-kit.ts" ]] || return 0
  ( bun "$1/scripts/lead-kit.ts" --release "$1" --sha "$2" >>"$LEAD_KIT_LOG" 2>&1 </dev/null & ) || true
  log "lead kit started in the background (log: $LEAD_KIT_LOG)"
}

# Every ref of .env.tpl must resolve before anything is stopped: a missing secret refuses the deploy, never a rollback.
# The refs of .env.server.tpl are optional: an unresolved one is a warning.
check_refs() { # $1 release dir
  local key ref missing=""
  while IFS='=' read -r key ref; do
    secrets-run read "$ref" >/dev/null 2>&1 || missing="$missing $key($ref)"
  done < <(grep -hoE '^[A-Za-z_][A-Za-z0-9_]*=op://[^[:space:]]+' "$1/.env.tpl")
  if [[ -f "$1/.env.server.tpl" ]]; then
    while IFS='=' read -r key ref; do
      secrets-run read "$ref" >/dev/null 2>&1 || log "WARNING: optional $key ($ref) does not resolve: the server starts without it"
    done < <(grep -hoE '^[A-Za-z_][A-Za-z0-9_]*=op://[^[:space:]]+' "$1/.env.server.tpl")
  fi
  [[ -z "$missing" ]] || die "cannot read${missing} through secrets-run (seed them: make secrets-seed on the MacBook); nothing was changed"
}

# Behind the lock the newest commit is deployed, so merges that waited share one restart: the deploy that ran first took the
# newest it found, and the ones after it find that live and restart nothing. FACTORY_DEPLOY_FORCE=1 restarts anyway (a service
# that must be started again).
# The launcher reads the settings file at start only: a file touched since the live release started restarts it. No record
# (a live release from before this check) counts as changed, once; a settings file that does not exist changes nothing.
settings_changed() {
  local file="${FACTORY_ENV_FILE:-$HOME/.config/factory/env}" started mtime
  [[ -f "$file" ]] || return 1
  started=$(read_sha "$STARTED_FILE")
  [[ "$started" =~ ^[0-9]+$ ]] || return 0
  mtime=$(stat -c %Y "$file" 2>/dev/null || stat -f %m "$file" 2>/dev/null) || return 0
  [[ "$mtime" =~ ^[0-9]+$ ]] || return 0
  (( mtime >= started ))
}

already_live() { # $1 sha
  [[ -z "${FACTORY_DEPLOY_FORCE:-}" && "$(read_sha "$SHA_FILE")" == "$1" ]] || return 1
  is_healthy "$1" || return 1
  if settings_changed; then
    log "the settings file changed after ${1:0:12} started: it restarts to read the file"
    return 1
  fi
  return 0
}

# Tells the calls waiting at `factory deploy-lock` what this deploy ships, so one whose commit it holds does not wait
# (apps/cli/src/deploy-holder.ts). A branch being proved live says nothing. Best-effort: a failed write costs a wait.
declare_commit() { # $1 sha
  [[ -n "${FACTORY_DEPLOY_COMMIT_FILE:-}" && "${FACTORY_REF:-master}" == master ]] || return 0
  printf '%s\n' "$1" > "$FACTORY_DEPLOY_COMMIT_FILE" || log "WARNING: cannot write $FACTORY_DEPLOY_COMMIT_FILE; a waiting deploy waits"
}

# Prints the commit $REF is at now when it is not $1 (and succeeds); fails when it is $1, when a fetch fails (a hiccup never
# holds a deploy back) and under FACTORY_DEPLOY_FORCE (a redeploy of exactly what was asked).
newer_on_ref() { # $1 sha
  local newest
  [[ -z "${FACTORY_DEPLOY_FORCE:-}" ]] || return 1
  git -C "$REPO_DIR" fetch --quiet --prune origin "$REF" 2>/dev/null || return 1
  newest=$(git -C "$REPO_DIR" rev-parse FETCH_HEAD 2>/dev/null) || return 1
  [[ -n "$newest" && "$newest" != "$1" ]] || return 1
  echo "$newest"
}

# The release's pending migrations run against the live database in a transaction that is rolled back, before anything is
# stopped (apps/server/src/migrate-check.ts): a migration the database refuses refuses the deploy or rollback, instead of a stop, a
# failed start and a rollback of minutes. A lock the live server holds is only a warning: it says nothing about the migrations.
# Output that is not the check's own (secrets-run failing, a missing binary) is a warning too; check_refs already proved the refs.
migration_dry_check() { # $1 release dir
  local script="$1/apps/server/src/migrate-check.ts" out rc
  [[ -f "$script" && -f "$1/.env.tpl" ]] || return 0
  # Through the release's own launcher: it resolves the refs and builds DATABASE_URL from FACTORY_DB_PASSWORD, as the server's start does.
  [[ -f "$1/scripts/launch.sh" ]] || return 0
  out=$(FACTORY_LAUNCH_ENTRY=apps/server/src/migrate-check.ts /bin/bash "$1/scripts/launch.sh" 2>&1); rc=$?
  case "$rc" in
    0) log "migrations: $out" ;;
    3) log "WARNING: the migration dry check could not take a lock the live server holds; the migrations are judged for real after the stop" ;;
    *)
      if [[ "$out" == *"migrate-check:"* ]]; then
        echo "$out" >&2
        die "the migration check of ${1##*/} refuses this database; nothing was stopped"
      fi
      log "WARNING: the migration dry check did not run (exit $rc): ${out:0:300}"
      ;;
  esac
}

# The settings file (~/.config/factory/env) must be accepted by the release about to start: each release's launcher refuses a key its
# own allow-list lacks (exit 78), and a refused start loops under KeepAlive. Checked before anything is stopped.
env_file_ok() { # $1 release dir
  local file="${FACTORY_ENV_FILE:-$HOME/.config/factory/env}" out
  [[ -f "$1/scripts/env-file.sh" ]] || return 0
  out=$( (source "$1/scripts/env-file.sh" && load_env_file "$file") 2>&1 ) && return 0
  echo "$out" >&2
  return 1
}

# The lock is a symlink whose target is the holder's pid: `ln -s` creates it atomically with the pid in place, so there is
# no window in which the lock exists without a holder. FAIL CLOSED: a lock that cannot be read or created refuses the
# deploy; only a lock whose holder is a dead pid is reclaimed, and one reclaimer at a time (`$LOCK.reclaim`).
# A directory at the lock's path is no lock of this script: it has no holder, so it is refused.
lock_holder() {
  if [[ -L "$LOCK" ]]; then readlink "$LOCK" 2>/dev/null; fi
  return 0
}

# One line per deploy start and end beside the lock (`$DATA_DIR/deploys.log`). While the lock is held by a live pid the server
# answers /health ok with the reason `deploying` (apps/server/src/read/deploy-window.ts), so a deploy's restart is no outage.
# Best-effort: a failed write costs a line, never a deploy.
record_deploy() { # $1 start|end, $2 detail
  { mkdir -p "$DATA_DIR" && printf '%s %s pid=%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$$" "${2:-}" >> "$DATA_DIR/deploys.log"; } 2>/dev/null || true
}

# How long the server was unreachable: from the moment the old process is told to stop to /health answering ok at the version
# that runs. `mark_down` opens it, `mark_up` closes it (a rollback closes it too: the factory is back, on the old release). The
# `end` line carries it as `unreachable_s=N`; a deploy that ended with the server still down says `unreachable_s=N down=1`,
# N counted to the end. `factory read throughput` sums it per day.
# The two halves of it, to see where it goes: `stopped_s` (told to stop to the old server gone: the SIGTERM
# drain, whose slow steps the old server prints as `drain: step "…" took …`) and `started_s` (that to /health ok: the launcher, the lock,
# the migrations and the boot, which the new server prints as `listening … (boot …)`). Whole seconds; `mark_stopped` counts the
# first stop only, so a rollback's own stops do not move it.
# The one-minute load beside them (`load_down=N` when the old process was told to stop, `load_up=N` when /health answered), so a
# slow boot reads from the log: a restart that floods the host shows as load_up far above load_down. Only a window `mark_down`
# opened carries them.
DOWN_AT=""
STOPPED_AT=""
UP_S=""
STOPPED_S=""
STARTED_S=""
LOAD_DOWN=""
LOAD_UP=""
mark_down() { DOWN_AT=$(date +%s); STOPPED_AT=""; UP_S=""; STOPPED_S=""; STARTED_S=""; LOAD_DOWN=$(load_avg); LOAD_UP=""; }
mark_stopped() {
  [[ -n "$DOWN_AT" && -z "$STOPPED_AT" ]] || return 0
  STOPPED_AT=$(date +%s); STOPPED_S=$(( STOPPED_AT - DOWN_AT ))
}
mark_up() {
  [[ -n "$DOWN_AT" && -z "$UP_S" ]] || return 0
  local now; now=$(date +%s)
  UP_S=$(( now - DOWN_AT ))
  [[ -n "$STOPPED_AT" ]] && STARTED_S=$(( now - STOPPED_AT ))
  [[ -n "$LOAD_DOWN" ]] && LOAD_UP=$(load_avg)
  return 0
}
unreachable_detail() {
  [[ -n "$DOWN_AT" ]] || return 0
  local phases=""
  [[ -n "$STOPPED_S" ]] && phases=" stopped_s=$STOPPED_S"
  [[ -n "$STARTED_S" ]] && phases="$phases started_s=$STARTED_S"
  [[ -n "$LOAD_DOWN" ]] && phases="$phases load_down=$LOAD_DOWN"
  [[ -n "$LOAD_UP" ]] && phases="$phases load_up=$LOAD_UP"
  if [[ -n "$UP_S" ]]; then echo "unreachable_s=$UP_S$phases"; else echo "unreachable_s=$(( $(date +%s) - DOWN_AT ))$phases down=1"; fi
}

release_lock() {
  local rc=$?
  [[ "$(lock_holder)" == "$$" ]] || return 0
  local left=""
  (( LEFT_RUNNING > 0 )) && left="left_running=$LEFT_RUNNING"
  record_deploy end "rc=$rc $(unreachable_detail) $left ${DEPLOY_NOTE:-}"
  rm -rf "$LOCK"
}

# Exits through `die` unless this process holds the lock when it returns.
take_lock() {
  local holder
  if ln -s "$$" "$LOCK" 2>/dev/null; then
    if [[ -L "$LOCK" && "$(readlink "$LOCK")" == "$$" ]]; then record_deploy start "ref=$REF"; trap release_lock EXIT; return 0; fi
    # $LOCK is a directory: ln put the link inside it. Take that back and treat the lock as held.
    [[ -d "$LOCK" && ! -L "$LOCK" ]] && rm -f "$LOCK/$$"
  fi
  [[ -e "$LOCK" || -L "$LOCK" ]] || die "cannot create the deploy lock $LOCK"
  holder=$(lock_holder)
  [[ "$holder" =~ ^[0-9]+$ ]] || die "the deploy lock $LOCK cannot be read (holder: '${holder}'); not reclaiming it. Check that no deploy runs, then remove it"
  if kill -0 "$holder" 2>/dev/null; then die "another deploy is running (pid $holder)"; fi
  mkdir "$LOCK.reclaim" 2>/dev/null || die "$LOCK.reclaim exists: another deploy is reclaiming the lock, or a crashed reclaim left it; remove it by hand if no deploy runs"
  holder=$(lock_holder)
  if [[ -e "$LOCK" || -L "$LOCK" ]]; then
    if ! [[ "$holder" =~ ^[0-9]+$ ]]; then rmdir "$LOCK.reclaim"; die "the deploy lock $LOCK cannot be read (holder: '${holder}'); not reclaiming it"; fi
    if kill -0 "$holder" 2>/dev/null; then rmdir "$LOCK.reclaim"; die "another deploy is running (pid $holder)"; fi
    rm -rf "$LOCK"
  fi
  if ! ln -s "$$" "$LOCK" 2>/dev/null || [[ "$(readlink "$LOCK" 2>/dev/null)" != "$$" ]]; then
    rmdir "$LOCK.reclaim"; die "cannot take the deploy lock $LOCK"
  fi
  rmdir "$LOCK.reclaim"
  record_deploy start "ref=$REF"
  trap release_lock EXIT
}

# The release before the live one, back. Refuses (one line, exit 1) without a complete previous release on disk.
rollback() {
  local live prev release unload_secs tool started_at
  live=$(read_sha "$SHA_FILE")
  prev=$(read_sha "$PREV_FILE")
  [[ -n "$prev" ]] || die "no previous release recorded ($PREV_FILE is missing or empty); nothing to roll back to"
  is_sha "$prev" || die "$PREV_FILE does not hold a 40-hex sha"
  release="$RELEASES/$prev"
  [[ -f "$release/.complete" ]] || die "the previous release ${prev:0:12} is not on disk ($release); nothing to roll back to"
  [[ -f "$(template_of "$release")" ]] || die "$(template_of "$release") missing: ${prev:0:12} cannot be started"
  [[ "$prev" != "$live" ]] || die "the previous release is the live one (${prev:0:12}); nothing to roll back to"
  unload_secs=$(unload_wait_secs "$(template_of "$release")")
  env_file_ok "$release" || die "the settings file is refused by ${prev:0:12}'s launcher (remove the keys it names, then roll back); nothing was changed"

  if [[ -n "$DRY_RUN" ]]; then
    log "DRY RUN: nothing is stopped or started. The previous release's migration check runs against the live database (rolled back); its launcher rewrites ~/.software-factory/env.launch.tpl"
    log "the settings file is accepted by ${prev:0:12}'s launcher"
    log "would roll back ${live:-none} -> ${prev:0:12}, release $release"
    migration_dry_check "$release"
    log "rendered $PLIST (points at the release, not at current):"
    render_plist "$(template_of "$release")" "$release" "$prev"
    act "while the live service is healthy, wait up to ${LOAD_WAIT_SECS}s for the one-minute load average to be at most ${LOAD_MAX} (now $(load_avg)); still above: refuse, nothing changed"
    act "launchctl bootout $LABEL, wait up to ${unload_secs}s for the unload"
    act launchctl bootstrap "gui/$(id -u)" "$PLIST"
    act "wait up to ${HEALTH_WAIT_SECS}s for $HEALTH_URL = ok, version $prev"
    act "on failure: boot ${live:-none} again, exit 1"
    act ln -sfn "$release" "$CURRENT"
    act ln -sf "$CURRENT/$CLI_BIN" "$CLI_LINK"
    act "write $SHA_FILE ($prev), $PREV_FILE (${live:-none}) and $STARTED_FILE (the start of this rollback): the two shas trade places"
    log "rendered $DOOR_PLIST (the door of the previous release):"
    render_plist "$(door_template_of "$release")" "$release" "$prev"
    door_plan "$release" "$prev"
    act "launchctl bootout $DOOR_LABEL if loaded, then bootstrap it from $release (the door of the previous release)"
    return 0
  fi

  for tool in curl jq launchctl plutil; do
    command -v "$tool" >/dev/null 2>&1 || die "$tool not found on PATH"
  done
  if [[ -e "$CLI_LINK" && ! -L "$CLI_LINK" ]]; then die "$CLI_LINK is a regular file; refusing to replace it"; fi
  if [[ -e "$CURRENT" && ! -L "$CURRENT" ]]; then die "$CURRENT exists and is not a symlink; remove it, then roll back again"; fi

  # one deploy or rollback at a time
  mkdir -p "$DATA_DIR" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs" "$BIN_DIR"
  take_lock
  wait_calm_host || die "the host is starved (load above $LOAD_MAX); the live service was not touched. Retry when it calms, or set LOAD_MAX"
  migration_dry_check "$release"

  log "rolling back ${live:-none} -> ${prev:0:12}, stopping the service"
  started_at=$(date +%s)
  mark_down
  stop_service "$unload_secs" || die "still loaded ${unload_secs}s after bootout; not bootstrapping over it. Retry the rollback."
  mark_stopped
  if restart_until_healthy "$release" "$prev" "$unload_secs"; then
    mark_up
    ln -sfn "$release" "$CURRENT" || die "updating $CURRENT failed"
    ln -sf "$CURRENT/$CLI_BIN" "$CLI_LINK" || die "linking $CLI_LINK failed"
    [[ -z "$live" ]] || write_atomic "$PREV_FILE" "$live"
    write_atomic "$SHA_FILE" "$prev" || die "writing $SHA_FILE failed"
    write_atomic "$STARTED_FILE" "$started_at" || die "writing $STARTED_FILE failed"
    deploy_door "$release" "$prev"
    lead_kit "$release" "$prev"
    log "rollback OK: ${prev:0:12} healthy; factory -> $CLI_LINK"
    return 0
  fi
  echo "[deploy] ERROR: ${prev:0:12} did not become healthy within ${HEALTH_WAIT_SECS}s" >&2
  tail_logs
  stop_service "$unload_secs" || echo "[deploy] WARNING: could not unload the service" >&2
  if [[ -n "$live" && -f "$(template_of "$RELEASES/$live")" ]] && restart_until_healthy "$RELEASES/$live" "$live" "$unload_secs"; then
    echo "[deploy] ROLLBACK FAILED: ${live:0:12} is running again. deployed-sha unchanged." >&2
  else
    stop_service "$unload_secs" || true
    remove_failed_plist "$prev"
    [[ -z "$live" ]] || remove_failed_plist "$live"
    echo "[deploy] ROLLBACK FAILED: neither ${prev:0:12} nor the live release became healthy; left booted out, plist removed." >&2
  fi
  return 1
}

main() {
  if [[ "${1:-}" == "rollback" ]]; then rollback; return; fi
  local repo_url sha old prev="" release unload_secs tool started_at

  # --- preflight: everything that can refuse does so before anything is built, stopped or written
  for tool in git bun curl jq secrets-run launchctl plutil tar; do
    command -v "$tool" >/dev/null 2>&1 || die "$tool not found on PATH"
  done
  if [[ -e "$CLI_LINK" && ! -L "$CLI_LINK" ]]; then
    die "$CLI_LINK is a regular file; refusing to replace it (remove it, then deploy again)"
  fi
  if [[ -e "$CURRENT" && ! -L "$CURRENT" ]]; then
    die "$CURRENT exists and is not a symlink; remove it, then deploy again"
  fi
  repo_url="${FACTORY_REPO_URL:-$(git -C "$SELF_DIR" remote get-url origin 2>/dev/null)}"

  if [[ -n "$DRY_RUN" ]]; then
    if [[ -z "${FACTORY_REF:-}" ]] && ! REF=$(release_ref "$SELF_DIR" local); then
      log "WARNING: cannot read project.yaml of origin/master: the plan is for master"
      REF=master
    fi
    old=$(read_sha "$SHA_FILE")
    sha=$(git -C "$SELF_DIR" rev-parse "origin/$REF" 2>/dev/null) || sha="<origin/$REF>"
    log "DRY RUN: nothing is fetched, stopped, started or written"
    log "would deploy ${sha:0:12} (live: ${old:-none}) from ${repo_url:-<no origin url>}"
    act git -C "$REPO_DIR" fetch --prune origin "$REF"
    act "export $sha to $RELEASES/$sha and bun install --frozen-lockfile there"
    act "build the Console there (bun run --cwd apps/console build); a failed build removes the release and stops the deploy, the live release untouched"
    act "build the marks toolbar there (bun run --cwd packages/marks-bar build); a failed build removes the release and stops the deploy, the live release untouched"
    act "compile the CLI there (bun build --compile --bytecode --format=esm --minify $CLI_ENTRY to $CLI_BIN, then run it once); a failure removes the release and stops the deploy, the live release untouched, and nothing falls back to the source entry"
    act "build the single-file claude-account there (packages/accounts/scripts/build.ts to packages/accounts/dist/claude-account); a failure is a warning"
    act "check every ref of .env.tpl through secrets-run (those of .env.server.tpl only warn)"
    act "fetch master again once the release is built: a newer commit is built and deployed instead (up to $DEPLOY_ROUNDS releases); a sha that is live and healthy already restarts nothing, unless the settings file changed since it started (FACTORY_DEPLOY_FORCE=1 restarts it)"
    act "dry-run the release's pending migrations against the live database (rolled back, 3 s lock timeout): a refused migration stops the deploy before anything is stopped"
    if env_file_ok "$SELF_DIR/.."; then log "the settings file is accepted by the launcher of this tree"; else log "WARNING: the settings file is refused by the launcher of this tree (a real deploy stops before it changes anything)"; fi
    log "rendered $PLIST (points at the release, not at current):"
    render_plist "$(template_of "$SELF_DIR/..")" "$RELEASES/$sha" "$sha"
    act "while the live service is healthy, wait up to ${LOAD_WAIT_SECS}s for the one-minute load average to be at most ${LOAD_MAX} (now $(load_avg)); still above: refuse, nothing changed"
    act "launchctl bootout $LABEL, wait up to $(unload_wait_secs "$(template_of "$SELF_DIR/..")")s for the unload"
    act launchctl bootstrap "gui/$(id -u)" "$PLIST"
    act "wait up to ${HEALTH_WAIT_SECS}s for $HEALTH_URL = ok, version $sha"
    act "on failure: print the log tails, boot the previous release again (${old:-none}), exit 1"
    act ln -sfn "$RELEASES/$sha" "$CURRENT"
    act ln -sf "$CURRENT/$CLI_BIN" "$CLI_LINK"
    act "write $SHA_FILE ($sha), $PREV_FILE (${old:-none}) and $STARTED_FILE (the start of this switch)"
    log "rendered $DOOR_PLIST (the door, from the same release):"
    render_plist "$(door_template_of "$SELF_DIR/..")" "$RELEASES/$sha" "$sha"
    door_plan "$SELF_DIR/.." "$sha"
    act "launchctl bootout $DOOR_LABEL if loaded, then launchctl bootstrap it"
    act "wait up to ${DOOR_WAIT_SECS}s for an unauthenticated POST to 127.0.0.1:$DOOR_PORT/alert/kuma to answer 401; a door that does not start (no tokens file) is a warning, never a failed deploy"
    act "start the lead-kit step in the background (scripts/lead-kit.ts: the lead image and the release's kit on every step host with leads; its failure never fails the deploy)"
    if [[ -x "$POST_DEPLOY_HOOK" ]]; then
      act "start the post-deploy hook $POST_DEPLOY_HOOK in the background (release dir and sha as arguments; its failure never fails the deploy)"
    else
      act "post-deploy hook: none ($POST_DEPLOY_HOOK is not an executable file)"
    fi
    act "prune releases beyond the newest $KEEP_RELEASES"
    return 0
  fi

  # --- one deploy at a time
  mkdir -p "$DATA_DIR" "$RELEASES" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs" "$BIN_DIR"
  # The re-executed copy is the same process (exec keeps the pid), so it inherits the lock instead of taking it.
  if [[ -n "${FACTORY_DEPLOY_REEXEC:-}${FACTORY_DEPLOY_HELD:-}" && "$(lock_holder)" == "$$" ]]; then
    trap release_lock EXIT
  else
    take_lock
  fi

  # --- the release: exported and installed beside the live one
  if [[ -z "${FACTORY_DEPLOY_SHA:-}" && ! -d "$REPO_DIR/.git" ]]; then
    [[ -n "$repo_url" ]] || die "no origin url (set FACTORY_REPO_URL)"
    log "cloning the repository -> $REPO_DIR"
    git clone --quiet "$repo_url" "$REPO_DIR" || die "git clone failed"
  fi
  if [[ -z "${FACTORY_REF:-}" ]]; then
    REF=$(release_ref "$REPO_DIR" remote) || die "cannot tell which branch to release (project.yaml or green of origin/master unreadable); nothing was changed"
    [[ "$REF" == master ]] || log "release cadence set: releasing $REF, the last commit all tests passed on"
  fi
  if [[ -z "${FACTORY_DEPLOY_SHA:-}" ]]; then
    git -C "$REPO_DIR" fetch --quiet --prune origin "$REF" || die "git fetch origin $REF failed (network or credential helper)"
    sha=$(git -C "$REPO_DIR" rev-parse FETCH_HEAD)
    # Behind the lock the newest commit is deployed, so several merges that waited share one restart: the deploy that
    # ran first took the newest one it found, and the ones after it find that live and restart nothing.
    if already_live "$sha"; then
      log "deploy OK: ${sha:0:12} is live already; nothing restarted (FACTORY_DEPLOY_FORCE=1 restarts it anyway)"
      DEPLOY_NOTE="skipped=live"
      return 0
    fi
  else
    sha="$FACTORY_DEPLOY_SHA"
  fi
  declare_commit "$sha"
  release="$RELEASES/$sha"
  log "building release ${sha:0:12}"
  build_release "$sha"

  # Continue with the release's own copy of this script, once.
  if [[ -z "${FACTORY_DEPLOY_REEXEC:-}" && "$SELF" != "$release/scripts/deploy.sh" ]]; then
    trap - EXIT
    FACTORY_DEPLOY_REEXEC=1 FACTORY_DEPLOY_SHA="$sha" exec /bin/bash "$release/scripts/deploy.sh"
  fi

  [[ -f "$(template_of "$release")" ]] || die "$(template_of "$release") missing"
  wait_calm_host || die "the host is starved (load above $LOAD_MAX); the live service was not touched. Retry when it calms, or set LOAD_MAX"
  check_refs "$release"
  env_file_ok "$release" || die "the settings file is refused by ${sha:0:12}'s launcher (remove or rename the keys it names); nothing was changed"
  unload_secs=$(unload_wait_secs "$(template_of "$release")")
  # Master may have moved while this release was built (a build is a minute): deploy the newest, not the one fetched first.
  # Up to DEPLOY_ROUNDS rebuilds, so a busy hour cannot keep a deploy from ever stopping the service.
  local newest round="${FACTORY_DEPLOY_ROUND:-1}"
  if (( round < DEPLOY_ROUNDS )) && newest=$(newer_on_ref "$sha"); then
    log "$REF moved to ${newest:0:12} while ${sha:0:12} was built: deploying the newest (round $((round + 1)) of $DEPLOY_ROUNDS)"
    trap - EXIT
    FACTORY_DEPLOY_ROUND=$((round + 1)) FACTORY_DEPLOY_HELD=1 FACTORY_DEPLOY_REEXEC="" FACTORY_DEPLOY_SHA="" \
      exec /bin/bash "$SELF"
  fi
  migration_dry_check "$release"

  # The release that is live now is the rollback target, unless it is the one being deployed again.
  old=$(read_sha "$SHA_FILE")
  if [[ -n "$old" && "$old" != "$sha" && -f "$RELEASES/$old/.complete" ]]; then prev="$old"; fi

  # --- switch
  log "deploying ${sha:0:12} (live: ${old:-none}), stopping the service"
  started_at=$(date +%s)
  mark_down
  stop_service "$unload_secs" || die "still loaded ${unload_secs}s after bootout (ExitTimeOut + 10); not bootstrapping over it. It may still be shutting down: retry the deploy."
  mark_stopped
  if ! start_service "$release" "$sha"; then
    echo "[deploy] ERROR: launchctl bootstrap failed at ${sha:0:12}" >&2
    roll_back "$sha" "$prev" "$unload_secs" "$old"
    return 1
  fi
  log "waiting up to ${HEALTH_WAIT_SECS}s for $HEALTH_URL (version ${sha:0:12})"
  if ! wait_healthy "$sha"; then
    roll_back "$sha" "$prev" "$unload_secs" "$old"
    return 1
  fi
  mark_up
  log "unreachable for ${UP_S}s: stopping ${STOPPED_S}s, starting ${STARTED_S}s (the old process told to stop to /health at ${sha:0:12})"

  # --- healthy: current, the CLI, then the marker ("deployed" means the CLI is usable too)
  ln -sfn "$release" "$CURRENT" || die "updating $CURRENT failed"
  if [[ -n "$old" && "$old" != "$sha" ]]; then write_atomic "$PREV_FILE" "$old"; fi
  ln -sf "$CURRENT/$CLI_BIN" "$CLI_LINK" || die "linking $CLI_LINK failed"
  write_atomic "$SHA_FILE" "$sha" || die "writing $SHA_FILE failed"
  write_atomic "$STARTED_FILE" "$started_at" || die "writing $STARTED_FILE failed"
  deploy_door "$release" "$sha"
  lead_kit "$release" "$sha"
  post_deploy_hook "$release" "$sha"
  prune_releases "$sha" "$(read_sha "$PREV_FILE")"
  log "deploy OK: ${sha:0:12} healthy; factory -> $CLI_LINK"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
