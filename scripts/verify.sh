#!/bin/bash
# software-factory verify (`make verify`): exit 0 only if the deployed server is healthy, is the commit that was
# deployed, that commit is origin/master (or only behind it by changes that need no deploy, or by a merge younger than
# FACTORY_VERIFY_DEPLOY_GRACE_S, default 30 min, whose deploy is its lead's), the installed `factory` CLI reaches the server,
# `factory mark doctor` walks the marks path with a probe mark, and `scripts/file-views.ts` files the factory's own views
# (config/views) or revises one whose file changed.

set -u

ROOT="${FACTORY_ROOT:-$HOME/.software-factory}"
REPO_DIR="$ROOT/repo"
SHA_FILE="$ROOT/data/deployed-sha"
PORT=7793
DOOR_PORT=8796
DOOR_TOKENS_FILE="${FACTORY_DOOR_TOKENS_FILE:-$HOME/.config/factory/door-tokens.json}"
# Must be the ref `make deploy` was given (FACTORY_REF; unset, both ask release-ref.sh below).
REF="${FACTORY_REF:-master}"
[[ "$REF" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] || { echo "FACTORY_REF is not a plain branch name: $REF" >&2; exit 1; }
HEALTH_URL="http://127.0.0.1:$PORT/health"

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

# shellcheck source=scripts/release-ref.sh
source "$(dirname "${BASH_SOURCE[0]}")/release-ref.sh"

fail() { echo "verify: FAIL: $*" >&2; exit 1; }
ok() { echo "verify: ok: $*"; }

# A path nothing deploys. Mirrors `isInert` in apps/server/src/domains/quality/evidence.ts (what the ship gate reads as no deploy): keep them equal. A project's `deploy.paths` (project.yaml) narrows the server's reading further; this script is the factory's own, which sets none.
inert_path() {
  case "$1" in
    docs/* | project.yaml | *.md | *.mdx | *.txt | LICENSE* | */LICENSE* | .gitignore | */.gitignore) return 0 ;;
    test/* | */test/* | tests/* | */tests/* | __tests__/* | */__tests__/*) return 0 ;;
    *.test.* | *.spec.*) return 0 ;;
  esac
  return 1
}

for tool in git curl jq factory secrets-run bun; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool not found on PATH"
done

# 1. health
# Not -f: an unhealthy server answers 503 with its reason in the body.
answer=$(curl -sS --max-time 5 -w '\n%{http_code}' "$HEALTH_URL") || fail "no answer from $HEALTH_URL"
code=${answer##*$'\n'}
health=${answer%$'\n'*}
if [[ "$code" == "503" ]]; then
  fail "$HEALTH_URL is not healthy: $(jq -r '.reason // .status' <<<"$health" 2>/dev/null || echo "$health")"
fi
[[ "$code" == "200" ]] || fail "$HEALTH_URL answered $code"
[[ "$(echo "$health" | jq -r '.status')" == "ok" ]] || fail "/health is not ok: $health"
version=$(echo "$health" | jq -r '.version')
ok "/health ok (version ${version:0:12})"

# 2. the deployed build is origin/$REF, and it is the one serving
deployed=$(cat "$SHA_FILE" 2>/dev/null) || fail "$SHA_FILE missing: nothing was deployed"
if [[ -z "${FACTORY_REF:-}" ]]; then
  REF=$(release_ref "$REPO_DIR" remote) || fail "cannot tell which branch is released (project.yaml or green of origin/master unreadable in $REPO_DIR)"
fi
remote=$(git -C "$REPO_DIR" ls-remote origin "refs/heads/$REF" | awk '{print $1}')
[[ -n "$remote" ]] || fail "cannot read origin/$REF from $REPO_DIR (run make deploy first)"
[[ "$version" == "$deployed" ]] || fail "the running server reports ${version:0:12}, deployed is ${deployed:0:12}"
if [[ "$deployed" == "$remote" ]]; then
  ok "deployed sha is origin/$REF (${deployed:0:12})"
else
  # origin/$REF moved past the deploy. That is fine when every changed path needs no deploy (the factory's own `isInert` list,
  # apps/server/src/domains/quality/evidence.ts: docs, project.yaml, markdown, text, licences, tests); a deployable path not deployed still fails.
  git -C "$REPO_DIR" fetch --quiet origin "$REF" || fail "git fetch origin $REF failed in $REPO_DIR"
  git -C "$REPO_DIR" cat-file -e "$remote^{commit}" 2>/dev/null || fail "origin/$REF ${remote:0:12} is not in $REPO_DIR after a fetch"
  git -C "$REPO_DIR" merge-base --is-ancestor "$deployed" "$remote" 2>/dev/null \
    || fail "deployed ${deployed:0:12} is not an ancestor of origin/$REF ${remote:0:12}"
  changed=$(git -C "$REPO_DIR" diff --name-only "$deployed" "$remote") || fail "cannot diff ${deployed:0:12}..${remote:0:12}"
  pending=""
  while IFS= read -r path; do
    [[ -z "$path" ]] && continue
    inert_path "$path" || { pending="$path"; break; }
  done <<<"$changed"
  if [[ -z "$pending" ]]; then
    ok "deployed ${deployed:0:12} is behind origin/$REF ${remote:0:12} only by changes that need no deploy (docs, markdown, tests)"
  else
    # Another lead's merge that is still being deployed is that lead's to deploy (its own watch reads the deployed version), not a
    # failure of the change this verify watches: master may be ahead of the deploy for the grace. A merge nobody deployed fails after it.
    # The age is the oldest commit that changed a deployable path: an older docs-only commit needs no deploy and sets no clock.
    first=""
    while IFS= read -r sha; do
      [[ -z "$sha" ]] && continue
      while IFS= read -r touched; do
        [[ -z "$touched" ]] && continue
        inert_path "$touched" || { first=$(git -C "$REPO_DIR" log -1 --format=%ct "$sha"); break; }
      done < <(git -C "$REPO_DIR" diff-tree --no-commit-id --name-only -r --root "$sha")
      [[ -n "$first" ]] && break
    done < <(git -C "$REPO_DIR" rev-list --reverse "$deployed..$remote")
    age=$(( $(date +%s) - ${first:-0} ))
    grace="${FACTORY_VERIFY_DEPLOY_GRACE_S:-1800}"
    (( age < grace )) \
      || fail "deployed ${deployed:0:12} is not origin/$REF ${remote:0:12}: $pending changed and needs a deploy (merged $((age / 60)) min ago, longer than the ${grace}s grace)"
    ok "deployed ${deployed:0:12} is behind origin/$REF ${remote:0:12}: $pending changed and its deploy is pending (merged $((age / 60)) min ago, inside the ${grace}s grace)"
  fi
fi

# 3. the API refuses a caller without the token: every route but GET /health needs a bearer
# (the probe header keeps this deliberate refusal out of the friction count: `api/refusals.ts`)
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H 'x-factory-probe: 1' "http://127.0.0.1:$PORT/v1/overview")
[[ "$code" == "401" ]] || fail "GET /v1/overview without a token answered $code, expected 401"
ok "GET /v1/overview without a token is 401"

# 4. the installed CLI reaches it with the token, which secrets-run resolves from the deployed release's .env.tpl
export FACTORY_URL="http://127.0.0.1:$PORT"
factory health get >/dev/null || fail "factory health get failed"
secrets-run run --env-file="$ROOT/current/.env.tpl" -- factory capacity get >/dev/null || fail "factory capacity get failed"
ok "factory health get and factory capacity get (with the owner's token)"

# 5. the door answers an unauthenticated POST with 401 (it has no health route: the 401 is the health check). When it does not,
#    the reason is the one its launcher left: most often the tokens file, which `make deploy` does not create.
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -X POST -H 'x-factory-probe: 1' -H 'content-type: application/json' -d '{}' \
  "http://127.0.0.1:$DOOR_PORT/alert/kuma")
if [[ "$code" != "401" ]]; then
  reason="POST /alert/kuma without a token answered $code, expected 401"
  if [[ ! -e "$DOOR_TOKENS_FILE" ]]; then
    reason="$reason: the tokens file $DOOR_TOKENS_FILE does not exist (factory door token new <source>)"
  elif [[ -f "$HOME/Library/Logs/factory-door.err.log" ]]; then
    reason="$reason: $(tail -n 1 "$HOME/Library/Logs/factory-door.err.log")"
  fi
  fail "the door on 127.0.0.1:$DOOR_PORT: $reason"
fi
ok "the door answers an unauthenticated POST /alert/kuma with 401"

# 6. the Console's listener: GET /health 200, GET / serves the app, POST /health 405 (the tailnet door is the mini's dev door, dotfiles' Caddyfile, not checked here)
# a port of the deployed server: `setting <name> <default>` reads it from the env file through the release's loader
setting() {
  local value=""
  if [[ -f "$ROOT/current/scripts/env-file.sh" ]]; then
    value=$( # shellcheck source=scripts/env-file.sh
      source "$ROOT/current/scripts/env-file.sh" && load_env_file "${FACTORY_ENV_FILE:-$HOME/.config/factory/env}" 2>/dev/null || exit 0
      printenv "$1")
  fi
  echo "${value:-$2}"
}
console_port=$(setting FACTORY_CONSOLE_PORT 7795)
console_url="http://127.0.0.1:$console_port"
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$console_url/health")
[[ "$code" == "200" ]] || fail "the Console on $console_url answered $code to GET /health, expected 200"
page=$(curl -s -w '\n%{http_code}' --max-time 5 "$console_url/")
[[ "${page##*$'\n'}" == "200" ]] || fail "the Console on $console_url answered ${page##*$'\n'} to GET /, expected 200"
[[ "$page" == *'<div id="root"'* ]] || fail "the Console on $console_url answered GET / without the app (no <div id=\"root\">)"
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -X POST "$console_url/health")
[[ "$code" == "405" ]] || fail "the Console on $console_url answered $code to POST /health, expected 405"
ok "the Console on $console_url answers 200 to GET /health, serves the app, and answers 405 to POST /health"

# 7. the marks path, walked with a probe mark: the toolbar fails silently, so a broken path looks like a quiet page
marks_port=$(setting FACTORY_MARKS_PORT 7796)
# The holder step is the last and says how a session holds marks right now, not how the release behaves: it never fails a deploy.
if doctor=$(FACTORY_MARKS_PORT="$marks_port" secrets-run run --env-file="$ROOT/current/.env.tpl" -- factory mark doctor 2>&1); then
  ok "factory mark doctor: 8 steps"
elif grep -q '^holder: FAIL ' <<<"$doctor"; then
  ok "factory mark doctor: the marks path; $(grep -m1 '^holder: FAIL ' <<<"$doctor")"
else
  fail "factory mark doctor: $(grep -m1 ': FAIL ' <<<"$doctor" || tail -n 1 <<<"$doctor")"
fi

# 8. the views: each file of config/views is one artifact of the format view, filed once and revised when the file changes
#    (the script of the live release, under the owner's token like step 7)
views=$(secrets-run run --env-file="$ROOT/current/.env.tpl" -- bun "$ROOT/current/scripts/file-views.ts" 2>&1) \
  || fail "the views: $(tail -n 1 <<<"$views")"
ok "views: $(paste -sd, - <<<"$views" | sed 's/,/, /g')"

# 9. every enabled Claude account's settings.json holds the live release's hook entries: a deploy renders none
"$(dirname "${BASH_SOURCE[0]}")/hooks-rendered.sh" "$ROOT/current" || fail "the factory hooks are not rendered into every account (the lines above name the command)"
ok "the factory hooks are rendered into every enabled account"

echo "verify: all checks passed"
