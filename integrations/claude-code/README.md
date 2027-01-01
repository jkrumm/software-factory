# Claude Code hooks

`hooks.json` is the source of the factory hook entries, for six events. A factory session reports its life through them; the server
derives the lead's state from the events.

| Event | Command | What it reports |
|-|-|-|
| `SessionStart` | `factory hook session-start` | the session began (or resumed, or compacted) |
| `UserPromptSubmit` | `factory hook user-prompt-submit` | a prompt arrived |
| `Stop` | `factory hook stop` | the turn ended; the one hook that can answer |
| `StopFailure` (every error type) | `factory hook stop-failure` | the turn ended on an API error: a rate limit is the account's wall, any other error (a Cloudflare 403, overloaded, a 401) is an `api_error` the server reads and answers (a context that refills after each compact gets one fresh conversation) |
| `Interrupt` | `factory hook interrupt` | an interrupt ended the turn (the stop key, `issue pause --now`): no `Stop` follows, so it is the turn's end |
| `SessionEnd` | `factory hook session-end` | the session ended |
| `Stop`, `StopFailure`, `Interrupt` (a second entry, 60 s) | `factory hook save` | a remote lead alone (`FACTORY_LEAD_ACCOUNT`): commits the worktree, uncommitted and untracked files as `.gitignore` leaves them, onto `refs/factory/saves/<issue>-<attempt>` of its out repo and posts `saved`; the branch and index stay as they are (`apps/cli/src/hook-save.ts`) |

`Notification` has no entry: nothing reads a permission, idle or quota prompt. A host that merged an earlier `hooks.json` still
carries one; `factory hook notification` does nothing and exits 0, so it is harmless, and
`jq '.hooks.Notification |= (. // [] | map(select(any(.hooks[]; .command | contains("factory hook notification")) | not)))' settings.json`
takes it out (drop an empty `Notification` array by hand).

## Behaviour

Every command starts with `[ -n "$FACTORY_SESSION" ]`: outside a factory session the hook does nothing, and so does it
when `factory` is not installed. Inside one, `factory hook <event>` appends the fact to the spool first, then posts it
to the server over a unix socket (300 ms, best effort), and exits 0 whatever happens. The one exception is the `Stop`
send-back: when the server holds a note for the session, the hook exits 2 and Claude Code keeps the session going. The
hook prints nothing on stdout, because Claude Code injects a hook's stdout into the session, bar one line: a lead's `SessionStart` after a compaction tells it to re-read its Issue. See `apps/cli/src/hook.ts`.

## Credential

None in the hook line. The hook socket (mode 0600) is the credential: a same-user boundary, not a per-session one.

## Merge

`hooks.json` holds `{ "hooks": { "<Event>": [ … ] } }`. Each event's entries are appended to the same event in a
settings file as their own array elements, other hooks stay. Running it twice does not duplicate the entries.

```sh
jq --slurpfile f hooks.json '.hooks = reduce ($f[0].hooks | keys[]) as $e ((.hooks // {}); .[$e] = (((.[$e] // []) - $f[0].hooks[$e]) + $f[0].hooks[$e]))' settings.json > settings.merged.json
```

Check the result, then replace `settings.json`.

## Rendering

The settings of an account are rendered by dotfiles, not by a deploy. `make verify` (`scripts/hooks-rendered.sh`) fails
when an enabled account's `settings.json` lacks an entry of the live release's `hooks.json`, and names the account, the
entry and the render command.

## Test

`scripts/test/integrations-hooks.test.ts` checks that the file is valid JSON, covers exactly these six events, and that
every command is guarded by `$FACTORY_SESSION`.
