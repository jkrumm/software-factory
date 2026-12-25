#!/bin/bash
# software-factory launcher: the ProgramArguments of the LaunchAgent. Never point launchd at a Homebrew binary
# directly (macOS BTM silently disallows it); this wrapper is the indirection, and it fails closed (exit 78) unless
# every ref in .env.tpl resolves. Runs from a release (~/.software-factory/releases/<sha>, the one the plist names),
# never the dev checkout. No secret is printed: refs are named, values never.

set -u

# ef_err <message>: a line on stderr that starts with an ISO time (also defined by env-file.sh, which a deploy sources alone).
ef_err() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR" || { ef_err "software-factory: cannot cd to $DIR"; exit 78; }

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

SECRETS_RUN="$HOME/.local/bin/secrets-run"
TPL="$DIR/.env.tpl"

[[ -x "$SECRETS_RUN" ]] || { ef_err "software-factory: $SECRETS_RUN missing"; exit 78; }
[[ -f "$TPL" ]] || { ef_err "software-factory: $TPL missing"; exit 78; }
command -v bun >/dev/null 2>&1 || { ef_err "software-factory: bun not on PATH"; exit 78; }

# The factory's own non-secret settings (see env-file.sh): ~/.config/factory/env (FACTORY_ENV_FILE), see env-file.sh. Applied here, so the
# secrets-run child inherits them; a file that is not mode 0600 and the user's refuses the start.
# shellcheck source=scripts/env-file.sh
source "$DIR/scripts/env-file.sh"
# A path set on purpose that is not there is a typo, not "no settings".
[[ -z "${FACTORY_ENV_FILE:-}" || -e "$FACTORY_ENV_FILE" ]] || { ef_err "software-factory: FACTORY_ENV_FILE $FACTORY_ENV_FILE does not exist; refusing to start."; exit 78; }
load_env_file "${FACTORY_ENV_FILE:-$HOME/.config/factory/env}" || exit 78

# A hung secrets-run must not hang the launch; `timeout` is a Homebrew coreutils binary, so it is optional.
# macOS /bin/bash is 3.2: under `set -u` an empty array must be expanded as ${limit[@]+"${limit[@]}"}.
limit=()
if command -v timeout >/dev/null 2>&1; then limit=(timeout 20); elif command -v gtimeout >/dev/null 2>&1; then limit=(gtimeout 20); fi

# .env.server.tpl holds the refs only the server reads, each optional, and its literal non-secret settings. One ref that resolves joins
# the template the rest of the launch reads, one that does not is said once on stderr and the server starts without it; a literal
# line is copied as it is. The effective template holds no secret, at a fixed path because exec below leaves no moment to remove a temp file.
SERVER_TPL="$DIR/.env.server.tpl"
if [[ -f "$SERVER_TPL" ]]; then
  EFFECTIVE="$HOME/.software-factory/env.launch.tpl"
  mkdir -p "$HOME/.software-factory"
  cp "$TPL" "$EFFECTIVE"
  chmod 600 "$EFFECTIVE"
  while IFS='=' read -r key ref; do
    if ${limit[@]+"${limit[@]}"} "$SECRETS_RUN" read "$ref" </dev/null >/dev/null 2>&1; then
      echo "$key=$ref" >> "$EFFECTIVE"
    else
      ef_err "software-factory: optional $key ($ref) does not resolve; starting without it."
    fi
  done < <(grep -hE '^[A-Za-z_][A-Za-z0-9_]*=op://[^[:space:]]+' "$SERVER_TPL")
  # A literal line (no op:// ref) is a setting that is not a secret, such as the host agent's loopback endpoint: copied as it is.
  grep -hE '^[A-Za-z_][A-Za-z0-9_]*=' "$SERVER_TPL" | grep -v '=op://' >> "$EFFECTIVE" || true
  TPL="$EFFECTIVE"
fi

# Every ref must resolve BEFORE the hand-off: an unresolved ref would otherwise reach the process as nothing at all.
rendered=$(${limit[@]+"${limit[@]}"} "$SECRETS_RUN" export --env-file="$TPL" 2>/dev/null | grep -c '^export ')
want=$(grep -hoE '^[A-Za-z_][A-Za-z0-9_]*=' "$TPL" | sort -u | wc -l | tr -d ' ')
if [[ -z "$rendered" || "$rendered" -lt "$want" ]]; then
  ef_err "software-factory: only ${rendered:-0}/$want refs of .env.tpl resolved; refusing to start."
  grep -hoE '^[A-Za-z_][A-Za-z0-9_]*=op://[^[:space:]]+' "$TPL" | while IFS='=' read -r key ref; do
    ${limit[@]+"${limit[@]}"} "$SECRETS_RUN" read "$ref" >/dev/null 2>&1 || ef_err "  unresolved: $key ($ref)"
  done
  exit 78
fi

# A ref can resolve to an empty value; that is as unusable as a missing one. Checked inside the child, where the
# values exist: the key is named, the value never printed.
keys=$(grep -hoE '^[A-Za-z_][A-Za-z0-9_]*=' "$TPL" | tr -d =)
# shellcheck disable=SC2016,SC2086 # the child script is single-quoted on purpose; the keys are plain identifiers
exec "$SECRETS_RUN" run --env-file="$TPL" -- /bin/sh -c '
  for key in "$@"; do
    eval "value=\${$key-}"
    [ -n "$value" ] || { printf "%s %s\n" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "software-factory: $key resolved to an empty value; refusing to start." >&2; exit 78; }
  done
  # The password is spliced into a URL: hex needs no encoding, anything else could change the host or the database.
  case "$FACTORY_DB_PASSWORD" in
    *[!0-9a-f]*) printf "%s %s\n" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "software-factory: FACTORY_DB_PASSWORD is not hex; refusing to start." >&2; exit 78 ;;
  esac
  # FACTORY_DB_ADDR points a launch at another address (a private cluster on another port); it is not on the allow-list of the settings file.
  export DATABASE_URL="postgres://factory:${FACTORY_DB_PASSWORD}@${FACTORY_DB_ADDR:-127.0.0.1:5432}/shared"
  unset FACTORY_DB_PASSWORD
  # FACTORY_LAUNCH_ENTRY runs another entry of this release with the same environment: the deploy'"'"'s migration dry check
  # (apps/server/src/migrate-check.ts) gets its DATABASE_URL from the one place that builds it. Unset, the server starts.
  exec bun "${FACTORY_LAUNCH_ENTRY:-apps/server/src/main.ts}"
' sh $keys
