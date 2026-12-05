# What it is made of

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../pictures/parts.dark.svg">
  <img src="../pictures/parts.light.svg" alt="On the host: the factory server with the Issues, the queue and the loops; the leads it starts; the workflows it asks, with the plan steward drawn apart. Outside: you, signals, accounts, GitHub and production. Beside the host: a step host.">
</picture>

One server owns the state and who may start. One lead owns each Issue. A workflow answers one bounded question. Select a box to jump to its section.

## You

You plan, set priorities and answer. The server tells you apart from a lead by the bearer token alone, and one table of routes decides what each caller may do. A route with no row is shut to everyone. [Running a factory](running.md#callers) lists the callers.

## Signals

Anything that may become work arrives as a **signal**: a monitor's `down`, a GitHub issue, a voice note, a lead's follow-up. The receiving side sets its kind, origin and **trust** (`owner`, `machine`, `agent` or `outside`), never the payload.

**Triage** decides what a signal becomes before any lead spends a token: a new Issue, a note on an open one, part of an incident, held, or dropped. Rules go first:

1. **The gate.** An unknown repo hears no one. A work repo hears you and a lead. A project hears the automatic sources its `signals:` list names.
2. **A match.** A title that clearly names an open Issue amends it. A **fingerprint** (repo and title, digits and punctuation removed) finds the same ask under another day's words.
3. **A finding's key.** Every loop files under a stable key, so a repeat is a note, not a second Issue.

Only when the rules cannot say does a workflow, `factory-triage`, choose among the Issues it was shown. An unanswered workflow files a new Issue: a duplicate costs a note, a lost request costs the work.

- **Incidents.** Alerts of one host join one Issue, so a server that is down opens one, not three. The failing checks of one CI workflow on a default branch are one Issue too. A `down` waits out a grace first, and an `up` inside it files nothing.
- **Outside text is quarantined.** It reaches a lead only after you or the **Judge** promote it, and the Judge decides it at the first look.
- **The door** is a separate process for alerts and feedback from outside. It holds only its own token, picks the repo from its own route registry and never from the payload, and writes to no database.

Code: [`intake-receive.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/app/intake-receive.ts), [`rules.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/intake/rules.ts), [`apps/door`](https://github.com/jkrumm/software-factory/tree/master/apps/door).

## Factory server

The server is one Bun and Elysia process on Postgres. It holds every Issue as a list of events, keeps the queue and runs the [loops](loops.md). Nothing else decides whether work may start, and it never calls a model.

- **One writer.** An event, the new state and the effects it asks for are stored in one transaction, guarded by the Issue's version.
- **No port inside a transaction.** A pass claims a row and commits, calls the outside, and records the outcome in a new transaction.
- **Deterministic keys.** Every event, effect and note has a key built from its parts, so a replayed pass finds the first one and acts once.
- **One copy.** An advisory lock in Postgres lets one server run; a second waits, then exits.

Code: [`machine.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/work/machine.ts), [`keys.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/kernel/keys.ts).

## Accounts

An account is a Claude Code login with a 5-hour and a weekly window. Whether it takes a lead, why not and when it opens again are decided by `packages/accounts`; the server keeps no limit of its own. [Limits](limits.md#the-accounts) says how a lead gets one.

## Leads

A lead is an interactive session of an agent program in a herdr-core terminal, Claude Code or OpenCode. It owns one attempt of one Issue, on the branch `factory/<issue>-<attempt>`, and acts only through the factory's verbs. The factory never takes its word that work is done: git, CI and the watch are read.

### The brief

The factory types the brief into the lead first: the operating contract, then the Issue as filed. The contract is one constant, byte-identical in every brief so the prompt cache serves it. It holds six orders (done, decide and note it, find your own answer, work around a blocker, land, file for another lead), the rules that always hold and one line per verb; a verb's rules live in its own `--help`. Only a note introduced as yours is an instruction. Everything else, alert text and history included, is data.

### Seats

A **seat** is the tier and effort a lead starts on, read from [`config/roles.json`](https://github.com/jkrumm/software-factory/blob/master/config/roles.json). The file names roles, never model ids. A rule picks the cheap seat for mechanical work a check proves, and a lead that struggles (a second stall or refused ship, a regression, or it says the work is beyond it) is **moved up**: the next one starts on a stronger row with the leaving one's handover. A seat above the lead row needs a stated reason.

### Verbs

A verb is a plain `factory` command that reports one outcome of an attempt: ship, defer, block, close or ask. Every stop reports one. A stop with nothing reported is sent back once, and a lead that stays quiet gets a note from the steward. The [command reference](reference/cli.md) has every verb.

### Hooks and notes

A hook, `factory hook <event>`, tells the server what a session does. It appends to a spool file first and posts after, so a server that is down loses nothing. It never fails the session and writes nothing into its context, with two exceptions: the send-back of a silent stop, and the one line that tells a lead after a compaction to read its Issue again.

Notes and answers are typed into the terminal, keyed so a replay types nothing twice.

### Programs

A lead program is described by a profile: how it is started with a brief, how a note reaches it, how it is resumed and which events it reports. Claude Code and OpenCode are the two, and everything else is the same for both.

Code: [`ports.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/leads/ports.ts), [`light.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/leads/light.ts), [`hook.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/cli/src/hook.ts).

## Workflows

A workflow is one model call with one narrow question, made through `agw` outside the server, and the server checks the answer before it records it. It is asked only where no lead is placed to answer: triage of a signal, a stall the rules cannot read, a quarantined signal, an Errand that may not need you, a document's judgment. The [loops reference](reference/loops.md) shows which loop asks which.

Code: [`workflows.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/kernel/workflows.ts).

## Plan steward

The plan steward is drawn apart because it answers with typed changes to the plan instead of a verdict. It reads what waits behind a head that stopped, and an Issue no lead has started that waits after an open Issue. It may remove an edge the factory inferred, raise a priority, or amend, seat or close a duplicate of an Issue nobody works on. An edit to the plan file itself it files as an Issue.

Code: [`plan-steward.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/planning/plan-steward.ts).

## Step host

A second machine can take a test step when the mini's line is long: one declared for it (`remote: true` on a step in `project.yaml`), or any step with no need only the mini has, which tries it on trial until it has two green runs there (`remote: false` keeps a step home, and a step the file does not name stays home where another step needs a browser). The step runs there in a container and reads as on the mini. A step that fails off the mini runs again on the mini, and only that result counts.

Code: [`remote.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/capacity/remote.ts); the details are in [`docs/operations.md`](https://github.com/jkrumm/software-factory/blob/master/docs/operations.md).

## GitHub

Branches, pull requests and CI live on GitHub. A lead pushes, opens the pull request and merges through [the merge gates](where-you-come-in.md#merge). The server reads CI for the merged commit, keeps a ledger of runs and counts its own share of the API budget, so one watcher cannot spend the hour for everyone.

## Production

Production is whatever the project's `project.yaml` says it is: a `make deploy` to a host, a push that deploys itself, or nothing. The server [verifies and watches](where-you-come-in.md#verify) it after each ship. The keys are in the [project file reference](reference/project-file.md).
