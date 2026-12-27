#!/bin/bash
# Fails when an enabled Claude account's settings.json lacks an entry of hooks.json: a deploy does not render settings, so a
# changed hook reaches no account until the dotfiles render runs. `make verify` runs it against the live release's hooks.json.
# An entry is compared whole, so a changed command or timeout is a missing one. Exit 1 names each account and entry and the
# render command; a registry, hooks file or settings file that cannot be read fails too.
# Usage: hooks-rendered.sh <release dir> [registry.json] (default ~/.config/claude-accounts/registry.json). Plain bash 3.2.
set -euo pipefail

release=$1
registry=${2:-$HOME/.config/claude-accounts/registry.json}
hooks="$release/integrations/claude-code/hooks.json"

accounts=$(jq -r '.accounts | to_entries[] | select(.value.enabled) | "\(.value.id // .key)\t\(.value.dir // "~/.claude")"' "$registry") ||
  { echo "cannot read the account registry $registry" >&2; exit 1; }
[ -n "$accounts" ] || { echo "no enabled account in $registry" >&2; exit 1; }
[ -r "$hooks" ] || { echo "cannot read $hooks" >&2; exit 1; }

bad=0
while IFS=$'\t' read -r id dir; do
  dir=${dir/#\~/$HOME}
  # One line per missing entry: the event and its commands.
  if ! missing=$(jq -r --slurpfile want "$hooks" '
    . as $have | $want[0].hooks | to_entries[] | .key as $event | (.value - ($have.hooks[$event] // []))[] |
    "\($event): \([.hooks[].command] | join(" ; "))"' "$dir/settings.json"); then
    echo "account $id: cannot read $dir/settings.json" >&2
    bad=1
  elif [ -n "$missing" ]; then
    while IFS= read -r entry; do echo "account $id lacks the hooks.json entry $entry" >&2; done <<<"$missing"
    echo "  render it: make -C $HOME/SourceRoot/dotfiles _render-settings SETTINGS_DIR=$dir FACTORY_DIR=$release" >&2
    bad=1
  fi
done <<<"$accounts"
[ "$bad" -eq 0 ] || exit 1
echo "every enabled account's settings.json holds each entry of hooks.json"
