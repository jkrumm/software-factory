#!/usr/bin/env bash
# make host-drill HOST=<name>: three failure cases with a scratch lead on that lead host, one line each: GREEN, NOT GREEN or
# SKIPPED, with scrubbed evidence. The exit code is 1 when one is NOT GREEN.
#   short cut          the link is cut for 3 minutes; the attempt goes on and lands
#   long cut           the link is cut past the host's allowed silence; the attempt ends as host lost, the next one starts from
#                      the saved work, and the old container is gone once the link is back
#   container killed   the lead's container is removed; the Issue still closes done
# Each lead first writes a file it does not commit and ends its turn: that file, saved on the mini before anything is broken,
# must be what lands. A link cut runs only while its own scratch lead is the one lead on the host; the container kill removes
# that lead's container alone, so other leads may stay. Never stops a herdr-core, never reboots a host. The cut is the file data/drill/cut-<name>, which the server's link honours and its boot removes.
# Usage: HOST=<name> host-drill.sh        DRY_RUN=1 prints the cases and touches nothing
#        CASES="container-killed" runs those alone (short-cut long-cut container-killed, the default is all three)
# shellcheck disable=SC1091,SC2329 # trap and wait_for call functions by name
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

DRY_RUN=${DRY_RUN:-}
HOST=${HOST:-}
TICK_S=5
SHORT_CUT_S=180
# How long the scratch lead waits with its file uncommitted: past the short cut and the steps around it.
WAIT_S=420

CASES=${CASES:-"short-cut long-cut container-killed"}
title_of() {
  case $1 in
    short-cut) echo "link cut for 3 minutes" ;;
    long-cut) echo "link cut past the allowed silence" ;;
    container-killed) echo "lead container killed" ;;
  esac
}
plan_of() {
  case $1 in
    short-cut) echo "cut the link to the host for 3 minutes; the attempt goes on and lands" ;;
    long-cut) echo "cut the link past the allowed silence; the attempt ends as host lost, the next starts from the saved file, the old container goes" ;;
    container-killed) echo "remove the scratch lead's container; the Issue closes done with the saved file" ;;
  esac
}

for slug in $CASES; do
  [[ -n $(title_of "$slug") ]] || { echo "host-drill: no case $slug; CASES takes short-cut, long-cut, container-killed" >&2; exit 2; }
done

[[ $HOST != mini ]] || { echo "host-drill: the mini is not a lead host; HOST names a step host that takes leads" >&2; exit 2; }
if [[ -n $DRY_RUN ]]; then
  for slug in $CASES; do echo "[dry-run] would run $(title_of "$slug"): $(plan_of "$slug")"; done
  exit 0
fi
[[ $HOST =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ ]] || { echo "host-drill: HOST=<name> of a lead host is needed (factory read machines lists them)" >&2; exit 2; }

# The server's own settings, as it reads them at launch: the host list and, where set, the data directory.
source "$ROOT/scripts/env-file.sh"
load_env_file "${FACTORY_ENV_FILE:-$HOME/.config/factory/env}" || exit 2
# the server's rule (factoryDataDir): it reads no FACTORY_ROOT
DATA_DIR=${FACTORY_DATA_DIR:-$HOME/.software-factory/data}
ENTRY=$(jq -ce --arg host "$HOST" '[.[] | select(.name == $host and .leads != null)][0] // empty' <<<"${FACTORY_STEP_HOSTS:-[]}") && [[ -n $ENTRY ]] ||
  { echo "host-drill: no step host $HOST that takes leads in FACTORY_STEP_HOSTS" >&2; exit 2; }
TARGET=$(jq -r '.target' <<<"$ENTRY")
DOCKER_ENDPOINT=$(jq -r '.docker // empty' <<<"$ENTRY")
SILENCE_S=$(($(jq -r '.leads.silenceMinutes // 20' <<<"$ENTRY") * 60))
export SCRUB_TARGET=$TARGET
CUT=$DATA_DIR/drill/cut-$HOST

# A command on the host, over an ssh of its own: the drill's cut is of the server's link alone.
on_host() { # $1 shell script
  local prefix=""
  [[ -z $DOCKER_ENDPOINT ]] || prefix="export DOCKER_HOST=$(printf '%q' "$DOCKER_ENDPOINT"); "
  ssh -o BatchMode=yes -o ConnectTimeout=5 "$TARGET" -- "$prefix$1"
}

# The host as `read machines` shows it; a read that fails is a failure, never an empty host.
machine() {
  local model
  model=$(fx read machines --format json) || return 1
  jq -ce --arg host "$HOST" '.machines[] | select(.name == $host)' <<<"$model"
}
link_is() { # $1 true|false
  local entry
  entry=$(machine) || return 1
  [[ $(jq -r '.leads.link.up' <<<"$entry") == "$1" ]]
}
# The Issues with a lead on the host, but the one named.
others_on_host() { # $1 issue ref or nothing
  local entry
  entry=$(machine) || return 1
  jq -r --arg own "$1" '.leads.issues[] | select(. != $own)' <<<"$entry"
}

# Why no case may run on the host now, or nothing.
host_refusal() { # $1 own issue ref or nothing
  local entry others
  entry=$(machine) || { echo "the machines read failed, so the leads on $HOST are not known"; return; }
  others=$(jq -r --arg own "$1" '[.leads.issues[] | select(. != $own)] | join(", ")' <<<"$entry")
  if [[ -n $others && $slug != container-killed ]]; then echo "$HOST runs a lead that is not the drill's ($others)"; return; fi
  [[ $(jq -r '.leads.link.up' <<<"$entry") == true ]] || { echo "the link to $HOST is not up"; return; }
  [[ -n $1 ]] && return
  (($(jq -r '.leads.atMost' <<<"$entry") > 0)) || { echo "$HOST takes no new lead (atMost 0)"; return; }
  jq -e --arg repo "$REPO_NAME" '.leads.projects | index($repo) != null' <<<"$entry" >/dev/null ||
    echo "$HOST does not take $REPO_NAME (leads.projects in FACTORY_STEP_HOSTS)"
}

wait_for() { # $1 seconds, then the check and its arguments
  local ticks=$((($1 + TICK_S - 1) / TICK_S))
  shift
  for ((; ticks > 0; ticks--)); do
    "$@" && return 0
    sleep "$TICK_S"
  done
  "$@"
}

# The scratch repo has a project file and a check target on its default branch, and the factory has read them.
ready_scratch() {
  local file changed=0 project
  ensure_scratch || return 1
  for file in AGENTS.md Makefile project.yaml; do
    cmp -s "$GAMEDAY_DIR/template/$file" "$SCRATCH/$file" && continue
    cp "$GAMEDAY_DIR/template/$file" "$SCRATCH/$file" || return 1
    git -C "$SCRATCH" add "$file" || return 1
    changed=1
  done
  if ((changed)); then
    git -C "$SCRATCH" commit --quiet -m "chore: the drill's project file and targets" || return 1
  fi
  git -C "$SCRATCH" push --quiet origin master || return 1
  fx project sync --fetch true >/dev/null || return 1
  project=$(fx project show "$REPO_NAME" --format json) || return 1
  jq -e '.source == "file" and .work != true' <<<"$project" >/dev/null
}

# What the card says of the Issue's newest lead: ATTEMPT and the machine its terminal is on.
read_lead() {
  local found
  CARD=$(card "$NUMBER")
  [[ -n $CARD ]] || return 1
  found=$(jq -r '[.sessions[]? | select(.role == "lead" and .terminal.id != null)
    | {attempt: (.id | split("-") | last | tonumber), terminal: .terminal.id}] | max_by(.attempt) // empty
    | "\(.attempt) \(if .terminal | contains("/") then .terminal | split("/")[0] else "mini" end)"' <<<"$CARD")
  [[ -n $found ]] || return 1
  ATTEMPT=${found%% *} LEAD_HOST=${found#* }
}
# The lead's file as the save ref holds it on the mini: what a lost machine cannot take with it.
read_saved() {
  SAVED=$(git -C "$SCRATCH" show "refs/factory/saves/$NUMBER-$ATTEMPT:out/$KEY.txt" 2>/dev/null) && [[ -n $SAVED ]]
}
closed() { CARD=$(card "$NUMBER"); [[ -n $CARD && $(jq -r '.state' <<<"$CARD") == closed ]]; }
moved() { CARD=$(card "$NUMBER"); jq -e '[.timeline[]? | select(.kind == "moved_host")] | length > 0' <<<"$CARD" >/dev/null 2>&1; }
next_attempt() { read_lead && ((ATTEMPT > FIRST_ATTEMPT)); }
container_gone() { # the list is read whole: a failed ssh is not an empty list
  local left
  left=$(on_host "docker ps -aq --filter 'name=^/factory-lead-$NUMBER-$FIRST_ATTEMPT\$'") && [[ -z $left ]]
}

uncut() { rm -f "$CUT"; }
cut_link() {
  local others
  mkdir -p "$DATA_DIR/drill"
  : >"$CUT"
  log "cut: $CUT holds the link to $HOST"
  wait_for 60 link_is false || { RESULT="the server did not take the link to $HOST down within 60 s of the cut"; return 1; }
  # a lead placed between the check and the cut: give it its link back at once
  others=$(others_on_host "$ISSUE") || { uncut; RESULT="the machines read failed after the cut; the link was given back"; return 3; }
  [[ -z $others ]] || { uncut; RESULT="$HOST runs a lead that is not the drill's; the link was given back"; return 3; }
}

# Files the case's scratch Issue and waits until its lead is on the host and its file is saved on the mini.
start_lead() { # $1 slug, $2 seconds the lead waits
  local reason filed ask
  reason=$(skip_reason)
  [[ -n $reason ]] || reason=$(host_refusal "")
  if [[ -n $reason ]]; then RESULT=$reason; return 3; fi
  scratch_catch_up || { RESULT="the scratch checkout could not be brought up to its remote"; return 1; }
  ask="Scratch host drill $KEY. Do exactly this and nothing else: no checks, plans or questions.
1. If out/$KEY.txt already exists, go to step 3.
2. Run: mkdir -p out; date +MARK-$KEY-%s%N > out/$KEY.txt. Do not add or commit it. Start 'sleep $2' as a background command and end your turn.
3. Once that sleep has ended, or it is gone because your session was started again, or you came from step 1: git add out/$KEY.txt; git commit -m 'chore: gameday $KEY'; run 'factory land --log .land.log'; if it names a review, run exactly that and land again; then close the Issue with 'factory issue close', outcome done."
  filed=$(fx issue new --repo "$REPO_NAME" --title "Scratch: $KEY" --text "$ask" --key "$KEY" --format json) ||
    { RESULT="the scratch Issue could not be filed"; return 1; }
  ISSUE=$(jq -r '.issue // .id' <<<"$filed")
  NUMBER=${ISSUE#issue_}
  log "$1: filed $ISSUE"
  if ! wait_for 900 read_lead; then RESULT="no lead started for $ISSUE within 15 min"; return 3; fi
  if [[ $LEAD_HOST != "$HOST" ]]; then RESULT="the scratch lead started on $LEAD_HOST, not on $HOST"; return 3; fi
  FIRST_ATTEMPT=$ATTEMPT
  log "$1: attempt $ATTEMPT runs on $HOST"
  wait_for 600 read_saved || { RESULT="the lead's uncommitted file never reached the mini's save ref"; return 1; }
  log "$1: saved on the mini: $SAVED"
  reason=$(host_refusal "$ISSUE")
  if [[ -n $reason ]]; then RESULT=$reason; return 3; fi
}

# Closed done, and what landed is the file as it was saved before the break.
landed_the_save() { # $1 seconds to wait
  local outcome landed
  wait_for "$1" closed || { RESULT="$ISSUE did not close within $(($1 / 60)) min ($(jq -r '.state // "unreadable"' <<<"${CARD:-{\}}"))"; return 1; }
  outcome=$(jq -r '.outcome // "-"' <<<"$CARD")
  [[ $outcome == "done" ]] || { RESULT="$ISSUE closed $outcome, not done"; return 1; }
  landed=$(git --git-dir="$REMOTES/$REPO_NAME.git" show "master:out/$KEY.txt") || { RESULT="$ISSUE closed done but its file is not on the scratch remote"; return 1; }
  [[ $landed == "$SAVED" ]] || { RESULT="the landed file is not the one saved before the break"; return 1; }
}

case_short_cut() {
  start_lead short-cut "$WAIT_S" || return
  cut_link || return
  sleep "$SHORT_CUT_S"
  uncut
  wait_for 120 link_is true || { RESULT="the link to $HOST did not come back within 2 min of the cut's end"; return 1; }
  landed_the_save 1800 || return
  read_lead || { RESULT="the card's sessions could not be read"; return 1; }
  if ((ATTEMPT != FIRST_ATTEMPT)) || moved; then RESULT="a 3 minute cut ended attempt $FIRST_ATTEMPT"; return 1; fi
  RESULT="attempt $FIRST_ATTEMPT went on over a 3 minute cut and landed its file"
}

case_long_cut() {
  local why
  # the lost lead's wait outlasts the silence, so it cannot land before its attempt ends
  start_lead long-cut $((SILENCE_S + 900)) || return
  cut_link || return
  wait_for $((SILENCE_S + 600)) moved || { RESULT="the attempt was not ended $((SILENCE_S / 60 + 10)) min into the cut"; return 1; }
  why=$(db "SELECT payload->>'why' FROM factory.issue_events WHERE issue_id = '$ISSUE' AND kind = 'moved_host' AND result = 'applied' ORDER BY version DESC LIMIT 1") ||
    { RESULT="why the attempt moved could not be read"; return 1; }
  [[ $why == host_lost ]] || { RESULT="the attempt ended as ${why:-nothing}, not host_lost"; return 1; }
  log "long-cut: attempt $FIRST_ATTEMPT ended as host lost"
  wait_for 1800 next_attempt || { RESULT="no next attempt started within 30 min of the end of attempt $FIRST_ATTEMPT"; return 1; }
  log "long-cut: attempt $ATTEMPT started on $LEAD_HOST"
  uncut
  wait_for 120 link_is true || { RESULT="the link to $HOST did not come back within 2 min of the cut's end"; return 1; }
  wait_for 600 container_gone || { RESULT="the old container is not known to be gone 10 min after the link came back"; return 1; }
  landed_the_save 1800 || return
  RESULT="attempt $FIRST_ATTEMPT ended as host lost, attempt $ATTEMPT landed its saved file, the old container is gone"
}

case_container_killed() {
  start_lead container-killed "$WAIT_S" || return
  on_host "docker rm -f factory-lead-$NUMBER-$FIRST_ATTEMPT" >>"$TIMELINE" 2>&1 ||
    { RESULT="the container of attempt $FIRST_ATTEMPT could not be removed"; return 1; }
  log "container-killed: factory-lead-$NUMBER-$FIRST_ATTEMPT removed"
  landed_the_save 1800 || return
  RESULT="the Issue closed done with the saved file after its container was removed"
}

# However a case ends, the link is given back and its scratch Issue does not stay to hold the host.
end_case() {
  uncut
  [[ -n $NUMBER ]] || return 0
  local last
  last=$(card "$NUMBER")
  [[ -z $last ]] || jq -r 'del(.about, .summary)' <<<"$last" | scrub >"${TIMELINE%.txt}.json"
  [[ -n $last && $(jq -r '.state' <<<"$last") == closed ]] && return 0
  if fx issue cancel "$ISSUE" --reason "host drill $KEY: its case has ended" --call "hd-cancel-$KEY" >>"$TIMELINE" 2>&1; then
    log "cancelled $ISSUE"
  else
    log "$ISSUE could not be cancelled; cancel it by hand"
  fi
  NUMBER=""
}
NUMBER="" ISSUE="" TIMELINE=""
trap end_case EXIT
trap 'exit 143' HUP INT TERM

# Minutes since the epoch in hex: with the case's number, a key no earlier run filed under.
STAMP=$(printf '%x' $(($(date -u +%s) / 60)))
DRILL_DIR=$EVIDENCE/host-drill-$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$DRILL_DIR"
failed=0 number=0 ready=""
for slug in $CASES; do
  number=$((number + 1))
  TIMELINE=$DRILL_DIR/$slug.txt KEY=hd-$STAMP-$number NUMBER="" ISSUE="" CARD="" RESULT="" status=0
  export TIMELINE
  : >"$TIMELINE"
  # a host that may not be drilled is left as it is: nothing is made or changed before this look
  refusal=$(host_refusal "")
  if [[ -n $refusal ]]; then
    RESULT=$refusal status=3
  elif [[ -z $ready ]] && ! ready_scratch >>"$TIMELINE" 2>&1; then
    RESULT="the scratch project could not be made ready for a lead host (evidence: $slug.txt)" status=1
  else
    ready=1
    "case_${slug//-/_}" >/dev/null 2>>"$TIMELINE" || status=$?
  fi
  end_case
  NUMBER=""
  line=$(scrub <<<"$RESULT")
  case $status in
    0) line="GREEN $(title_of "$slug"): $line" ;;
    3) line="SKIPPED $(title_of "$slug"): $line" ;;
    *) line="NOT GREEN $(title_of "$slug"): $line"; failed=1 ;;
  esac
  log "$line" >/dev/null
  echo "$line"
done
exit "$failed"
