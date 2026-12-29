# The states of an Issue

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../pictures/states.dark.svg">
  <img src="../pictures/states.light.svg" alt="Settling, queued, working, watching and closed, moved by triage done, a lead starts, shipped and verified. Working pauses in waiting; a regression sends watching back to working. A screen says Queued, At work and Proving.">
</picture>

State is derived from the events an Issue has stored, never the other way. Select a box to jump to its section.

An Issue is one unit of work: one repo, one branch, one ship. A GitHub issue is a signal, not an Issue. Its kind is `feature`, `bug`, `chore`, `docs` or `incident`.

One table answers, for every pair of state and event, what happens: move, refuse with a named reason, or ignore with the reason. It is total, so a new state or event fills every cell or the typecheck fails. Every event, who may send it and every move are in the [events reference](reference/events.md).

Code: [`table.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/work/table.ts), [`events.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/work/events.ts).

## Settling

Filed, and triage is not done. A rule settles an incident or an alert's Issue at once. Others ask `factory-triage` for kind and size, which pick the seat. Triage names no edge.

## Queued

Settled and waiting for a lead. The [limits](limits.md) page says why it waits.

## Working

A lead is on it. A **claim** is its place in the repo, except in the watch, where it holds the claim but no place.

## Waiting

The Issue pauses on something named, and every wait has a named exit. A machine wait ends without a person.

- **A defer** is the lead's own wait: until a time (24 hours at most, 30 days with `--dated` and a reason naming the dated event), until other Issues close, until a release or pull request it names has passed (`--gate`), or until its pull request is reviewed. None is a stall, and the claim goes back until it ends.
- **A stall** is a wait with a machine cause: a lead that is walled, blocked or gone. The **steward** ends it: it wakes, requeues or backs off by rule first and asks a workflow only for what the rules cannot read. It never asks you a question, and raises an Errand only where your hands alone can end the stall. A stall that outlives every backoff is dropped once its work is filed as another Issue; until then it stays open. A lost lead is started again at most three times: then the steward files one signal for the cause, and the Issue waits for a note (`factory issue note <id> --wake`).
- **A wait on you** is a Decision, a review, an Errand or your own pause.

A wait with no way out once held three Issues for six hours. Since then a test fails on any wait without an exit. The list is in the [waits reference](reference/waits.md).

Code: [`issue.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/work/issue.ts) (`WAITS`), [`stall.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/planning/stall.ts).

## Watching

Shipped. The factory runs Verify and the probes. A regression sends the Issue back to its lead; a later ship starts a new watch.

## Closed

An Issue closes with one outcome: `done` (shipped and verified, or finished with no commit), `dropped` (given up, with a reason), `healed` (an incident that went away before a lead started) or `cancelled`. A closed Issue opens again only by `reopened`, within 30 days.

## What a screen says

A screen never shows the stored names. It shows three counts, and no count stands without its reason.

| Screen | Stored states |
|-|-|
| Queued | settling, queued |
| At work | working (shown as Running), waiting (with its reason) |
| Proving | watching |

A plan row not yet filed is **Planned** and is never part of a count. One table of reasons says what a screen shows and who ends each, and `make check` fails when a screen shows a stored name such as `waiting` or `watching`.

Code: [`reasons.ts`](https://github.com/jkrumm/software-factory/blob/master/packages/contract/src/reasons.ts).
