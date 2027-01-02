# OpenCode lead plugin

`factory-lead` is the plugin an OpenCode lead loads (the launcher's `OC_LEAD_PLUGINS`; the server sets it to this directory in the live release). It does for OpenCode what
`integrations/claude-code/hooks.json` does for Claude Code: it reports a factory session's turns through `factory hook`, with the payload `apps/cli/src/hook.ts` reads, so the server
derives the lead's state the same way.

| OpenCode | `factory hook` | Notes |
|-|-|-|
| the first prompt of the root session | `session-start` (source `startup`), then `user-prompt-submit` | the root is the first session that takes a prompt; a session a tool opens later reports nothing |
| a later prompt (a note sent into the terminal, a slash command) | `user-prompt-submit` | |
| `session.execution.started` with no prompt before it (a turn OpenCode opens itself, a synthetic message) | `user-prompt-submit` | once per turn: a turn a prompt opened is not reported again |
| `session.execution.succeeded`, `.interrupted` | `stop` | exit 2 (the server sends the stop back): its line becomes the next input, once; the next stop carries `stop_hook_active`; a shell of the root session still running (`shell.created` with its `metadata.sessionID`, until `shell.exited` or `shell.deleted`) is sent as `background_tasks`: the events carry no background flag, and a turn cannot end while it waits on a shell |
| `session.execution.failed` | `stop-failure` | the error's own type as OpenCode names it (`provider.quota` in the tests; one type, `rate_limit`, is sent as `provider_rate_limit`): a provider's quota error is no Claude Code account's wall, so the word `rate_limit` is never sent |
| `session.compaction.ended` | `session-start` (source `compact`) | the server's one re-read line is put back in as input |
| the process exits | `session-end` | OpenCode has no session-end event; a process killed by a signal says nothing, and the factory finds the lost terminal itself |

## Behaviour

Inert without `FACTORY_SESSION`. A hook that fails, times out or is not installed never fails a turn. Calls go out one at a time, in order.

## Long shells

OpenCode 2.0.32 drops a directory's services after 60 minutes without a durable session event that names the directory (log line `location services evicted`) and kills their shells with them: no `shell.exited`, no completion message, and its output answers 404. A running command emits no such event, so a `factory land` that waited in the merge line died this way (Issues 5158, 5275). The 60 minutes cannot be configured. While any shell runs, the plugin therefore creates and removes an empty session every 10 minutes: it starts no turn. Updating the root session from the plugin does not count (OpenCode publishes it without the directory), so check this again, with a real run, when the pinned OpenCode version moves: a copy of the binary with its `60 minutes` strings changed to `02 minutes` and ad-hoc signed shows the result in minutes.

## The re-prompt

The line of a sent-back stop, and the one after a compaction, go back with `ctx.session.prompt`. It runs the `prompt` hook before it resolves, so it is never awaited inside the reporter's queue (an await there left every later report unsent, Issue 4451).
A sent-back stop is not recorded by the server; where the line cannot be put back (no such function, or it fails) the reporter says the stop again with `stop_hook_active`, which is let through.

The shared `gh` (`integrations/claude-code/bin`) is not on an OpenCode lead's PATH.

## Test

`factory-lead/server.test.ts` drives the reporter with a recording `factory hook`.
