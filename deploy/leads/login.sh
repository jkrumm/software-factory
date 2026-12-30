#!/usr/bin/env bash
# login.sh <account>: signs one Claude account in for the leads of this host, by Claude Code's own login. Run it on the
# host (scripts/lead-kit.ts puts it at ~/factory-leads/kit/<sha>/login.sh). Nothing is copied from another machine.
set -euo pipefail
account="${1:?usage: login.sh <account>}"
[[ "$account" =~ ^[a-z0-9]+$ ]] || { echo "an account id is lowercase letters and digits" >&2; exit 2; }
image=$(docker images --filter label=factory.image=lead --format '{{.Repository}}:{{.Tag}}' | head -n 1)
[[ -n "$image" ]] || { echo "no lead image on this host: run scripts/lead-kit.ts on the mini first" >&2; exit 1; }
dir="$HOME/factory-leads/accounts/$account"
mkdir -p "$dir"
chmod 700 "$HOME/factory-leads/accounts" "$dir"
flags=(--network factory-leads --cap-drop ALL --security-opt no-new-privileges --memory 1g --pids-limit 512 -v "$dir:/home/lead/account")
docker run --rm -it "${flags[@]}" "$image" claude auth login
# the status names the account's e-mail: left out
docker run --rm "${flags[@]}" "$image" claude auth status --json | grep -v -i email
