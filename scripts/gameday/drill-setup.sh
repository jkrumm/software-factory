#!/usr/bin/env bash
# make drill-setup: renders deploy/com.jkrumm.software-factory-drill.plist.template for this checkout and installs it as the
# weekly schedule of the drill (a jobrun under launchd, Sunday 04:30). Run it from the main checkout: a job whose program lives in
# a worktree breaks when the worktree is removed. DRY_RUN=1 prints the rendered plist and installs nothing.
# Usage: drill-setup.sh
set -euo pipefail

LABEL=com.jkrumm.software-factory-drill
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
TEMPLATE=$ROOT/deploy/$LABEL.plist.template
PLIST=$HOME/Library/LaunchAgents/$LABEL.plist
DRY_RUN=${DRY_RUN:-}

[[ -f $TEMPLATE ]] || { echo "drill-setup: $TEMPLATE is missing" >&2; exit 1; }
[[ $(git -C "$ROOT" rev-parse --git-dir) == "$(git -C "$ROOT" rev-parse --git-common-dir)" ]] \
  || { echo "drill-setup: $ROOT is a worktree; run it from the main checkout" >&2; exit 1; }

render() { sed -e "s|__HOME__|$HOME|g" -e "s|__CHECKOUT__|$ROOT|g" "$TEMPLATE"; }

if [[ -n $DRY_RUN ]]; then
  echo "[dry-run] would install $PLIST and load it; nothing was written:"
  render
  exit 0
fi

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
render >"$tmp"
plutil -lint "$tmp" >/dev/null
install -m 644 "$tmp" "$PLIST"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "drill-setup: $LABEL installed (Sunday 04:30); the program is make -C $ROOT drill"
