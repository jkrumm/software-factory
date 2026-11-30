#!/usr/bin/env bash
# The live drill of a cutover window: one scratch Issue from filing to close on the running core, read only through the
# read API and the CLI. The Issue is admitted and built by a lead in the scratch repo; the
# run is green when the Issue closes `done` and its commit is on the scratch remote (verdict.sh: an Issue that shipped must
# also have passed its watch; one closed by the lead's `close`, the scratch repo's normal shape, is not asked to). With --kill-server the server is
# killed once the lead works, to show that the Issue goes on after the LaunchAgent brings the server back. With --kill-program the
# lead's program is killed in its terminal (`hc kill`) once it runs, to show that the factory starts the session again.
# Usage: scratch.sh [--kill-server|--kill-server=lead|--kill-program] [run-id]   (=lead: the kill waits until the lead's terminal runs)      (setup.sh first; teardown.sh after the evidence is written)
# shellcheck disable=SC1091
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
# shellcheck disable=SC1091
source "$GAMEDAY_DIR/verdict.sh"

kill_server=0 kill_program=0
kill_at=working
if [[ ${1:-} == --kill-server || ${1:-} == --kill-server=lead ]]; then kill_server=1; [[ $1 == *=lead ]] && kill_at=lead; shift; fi
if [[ ${1:-} == --kill-program ]]; then kill_program=1; shift; fi
run=${1:-$(date -u +%m%d%H%M)}
[[ $run =~ ^[a-z0-9]{1,8}$ ]] || { echo "scratch: the run id must be 1-8 characters of [a-z0-9]" >&2; exit 2; }
repo=$SOURCE_ROOT/$REPO_NAME remote=$REMOTES/$REPO_NAME.git
key=gd-$run
out=$EVIDENCE/$key
mkdir -p "$out"
export TIMELINE=$out/timeline.txt
marker=MARK-$key
ask="Scratch gameday $key, marker $marker. Do exactly this and nothing else: write the file out/$key.txt with the single line $marker; git add it, commit with the message 'chore: gameday $key', run 'git push origin master', then close the Issue with 'factory issue close' as the standing orders say."

[[ -e $repo/.git/factory-gameday ]] || { echo "scratch: $repo is not a gameday repo; run setup.sh" >&2; exit 1; }
healthy || { echo "scratch: the factory is not healthy" >&2; exit 1; }
log "run $key: release $(fx health get --format json | jq -r .version | cut -c1-12), server pid $(server_pid || echo '?'), base commit $(git -C "$ROOT" rev-parse --short HEAD)"

filed=$(fx issue new --repo "$REPO_NAME" --title "Scratch: $key" --text "$ask" --key "$key" --format json)
issue=$(jq -r '.issue // .id' <<<"$filed")
number=${issue#issue_}
log "run $key: filed $issue"

never_admitted() { # $1 card
  jq -e '(.state == "queued" or .state == "settling") and ([.timeline[]? | select(.kind == "admitted")] | length == 0)' <<<"$1" >/dev/null 2>&1
}
# The rule of the queue order that keeps the Issue out now (the card's summary does not name it).
held_by() { # $1 issue ref
  local order
  order=$(fx queue order --format json 2>/dev/null) || order=""
  jq -er --arg issue "$1" '.queue | map(select(.issue == $issue)) | if length == 0 then "not in the queue order at the last look" elif .[0].reason == null then "held by no rule at the last look" else "held by the \(.[0].reason.kind) rule" end' <<<"$order" 2>/dev/null ||
    echo "the rule that holds it could not be read"
}

# However the run ends (its wait is over, or the drill is terminated), an Issue that never started is withdrawn, so it
# starts no lead later. An admitted Issue is left alone: its lead owns it.
# shellcheck disable=SC2329 # called by the EXIT trap
withdraw_unstarted() {
  local last_card
  last_card=$(card "$number")
  if [[ -z $last_card ]]; then
    log "run $key: $issue could not be read as the run ended; if it never started, cancel it by hand" || true
    return 0
  fi
  never_admitted "$last_card" || return 0
  if fx issue cancel "$issue" --reason "drill $key: the run ended and this Issue never started" --call "gd-cancel-$key" >/dev/null 2>&1; then
    log "run $key: withdrew $issue, which never started" || true
  else
    log "run $key: $issue never started and could not be withdrawn; cancel it by hand" || true
  fi
}
trap withdraw_unstarted EXIT
trap 'exit 143' HUP INT TERM

killed=0 state="" last="" program_killed=0
for _ in $(seq 1 "${GAMEDAY_WAIT_TICKS:-360}"); do
  sleep 5
  c=$(card "$number")
  [[ -n $c ]] || { log "run $key: the server is unreachable"; continue; }
  state=$(jq -r '.state' <<<"$c")
  now="$state/$(jq -r '.reason // .outcome // "-"' <<<"$c") phase=$(jq -r '.phase // "-"' <<<"$c") lead=$(jq -r '.lead // "-"' <<<"$c")"
  [[ $now == "$last" ]] || log "run $key: $now"
  last=$now
  lead_now=$(jq -r '.lead // "-"' <<<"$c")
  if ((kill_server && !killed)) && [[ $state == working ]] && [[ $kill_at == working || $lead_now != - ]]; then
    killed=1
    "$GAMEDAY_DIR/kill-server.sh" "$kill_at" "$issue" || { log "run $key: the server did not come back"; break; }
  fi
  if ((kill_program && !program_killed)) && [[ $state == working ]]; then
    terminal=$(jq -r '[.sessions[]? | select(.state == "working") | .terminal.id // empty] | first // empty' <<<"$c")
    if [[ -n $terminal ]]; then
      program_killed=1
      if hc kill "$terminal" >/dev/null 2>&1; then
        log "kill: the program of the lead's terminal $terminal ended (hc kill) for Issue $issue"
      else
        log "run $key: hc kill $terminal failed"
        break
      fi
    fi
  fi
  [[ $state == closed ]] && break
  # Waiting on a person is an answer the drill cannot give: stop and say what it holds.
  if [[ $state == waiting ]]; then
    reason=$(jq -r '.reason // ""' <<<"$c")
    case $reason in decision | review | errand) log "run $key: waits on the owner ($reason); answer it or cancel the Issue" ; break ;; esac
  fi
done

fx read issue "$number" --format json | jq 'del(.about, .summary)' | scrub >"$out/issue.json" || true
# Never admitted: no admitted event on the card, still queued or settling after the whole wait. No lead ever ran, so the case
# proved nothing about the factory: SKIPPED with the summary the factory gives (exit 3). A lead that was admitted and then lost
# (killed by the drill or by the server) is a failure, not a wait, and falls through to the verdict.
if never_admitted "${c:-}"; then
  reason=$(jq -r '.summary // empty' <<<"${c:-}" 2>/dev/null || true)
  log "run $key: SKIPPED: $issue was never admitted in the wait ($state), $(held_by "$issue"), its summary: ${reason:-none}"
  exit 3
fi
landed=$(commit_on_remote "$remote" "gameday $key")
outcome=$(jq -r '.outcome // "-"' "$out/issue.json" 2>/dev/null || echo "-")
if ((kill_program && !program_killed)); then
  log "run $key: NOT GREEN: the Issue ended $state/$outcome before the lead's program could be killed"
  exit 1
fi
log "run $key: ended $state/$outcome, commit on the scratch remote: $landed"
if result=$(verdict "$out/issue.json" "$landed"); then
  log "run $key: $result"
  exit 0
fi
log "run $key: $result"
exit 1
