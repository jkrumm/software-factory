# Who supervises

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../pictures/loops.dark.svg">
  <img src="../pictures/loops.light.svg" alt="The path of work from signal to verified, with four bands of loops under the steps they act on: Drive, Ask a model, Improve and Heal.">
</picture>

A loop is a recurring job inside the server with one way to act. Select a box to jump to its section.

- **Trigger:** an interval, or a kick when something changed. The clock runs from the last recorded pass, so a restart does not skip one.
- **One pass at a time** (`leads`, `shifts` and `threads` run several), and a filing loop files at most five signals per pass.
- **A pass claims, commits, calls, records,** so a replayed pass acts once. A change a loop made never kicks it again.
- **Code first.** The counting is deterministic. A model is asked, through a workflow, only where a judgment is left.

Every loop, its interval and the workflows it asks are in the [loops reference](reference/loops.md). Code: [`runner.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/app/loops/runner.ts).

## The path of work

The loops act under the step they move: a [signal](parts.md#signals) is triaged into an [Issue](states.md), which [queues](limits.md), is built by a [lead](parts.md#leads), [ships](where-you-come-in.md#deploy) and is [verified](where-you-come-in.md#verify).

## Drive

Plain code on a timer that moves work along.

- `planning` files plan rows whose edges closed and ends timer and dependency waits.
- `host` reads the machine every minute and moves the lead aim.
- `leads` replays spooled hooks, starts leads, delivers notes and finishes attempts.
- `send` pages you for what waits on you.
- `reviews` reads the pull requests that wait on a review.
- `ci-ledger` stores finished CI runs.
- `batch` starts all tests on the default branch once for about ten landed changes.
- `watch` runs Verify and the probes.
- `letter` builds your daily letter in code at 07:00 and sends it on ntfy.

## Ask a model

The loops that ask a workflow, and only for what no lead can answer.

- `screen` decides quarantined signals.
- `hygiene` checks each project's health. Probes read a throwaway checkout; a project declares its own probes in `project.yaml`; a finding has a stable key, so next week's repeat files nothing while its Issue is open, and reopens it when it closed as done within the last 29 days. A workflow judges the documents against the code. The catalogue is [`docs/hygiene.md`](https://github.com/jkrumm/software-factory/blob/master/docs/hygiene.md).
- `triage` sorts signals, see [Signals](parts.md#signals).
- `steward` ends stalls, see [Waiting](states.md#waiting).
- `checkpoints`, `errands` and `desk` recheck what waits on a person, turn away the Errands a token could do and push the rest when you are back at your desk.

## Improve

Loops that read outcomes, find waste and file it as work.

- `friction` counts a week of refusals, avoidable touches and undelivered notes against a table of thresholds. A pattern over its rule goes on the reading list of the weekly **retro**.
- `fix-causes` follows ships whose lines a later fix rewrote.
- `basalt-drift` reads npm, the consumers' pins and basalt changes and the libraries' Issues once a day and stores a diff only when something moved; it files a bump Issue for each consumer behind within its major.
- `throughput` reads where the host's memory and the leads' hours go, once a day, and looks again after its own ships.
- `telemetry-review` asks, once a week for each product with an upkeep plan, what its production telemetry shows against its code, and files what comes back into that plan, within its budget and no-gos, through the same gate as every finder.

The **retro** is a review written by a lead: it reads the numbers and lead transcripts, writes a Report, files what the list calls for and states what each earlier finding did. A preference you showed twice becomes a rule in the repo's `AGENTS.md`.

**A finder pays for what it files.** A finder is one kind of finding a loop files. A few days after its Issue closes, the figure it was filed against is read again: moved, flat or worse. When more than half of its ten newest decided Issues were dropped, cancelled, flat or worse, it is muted for 14 days, then runs one Issue at a time until one holds. For the host's own conditions (load, swap, the capacity lock) a dropped or cancelled Issue does not count. `factory read finders` shows each yield.

Code: [`thresholds.ts`](https://github.com/jkrumm/software-factory/blob/master/packages/contract/src/thresholds.ts), [`friction.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/improve/friction.ts), [`finders.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/improve/finders.ts).

## Heal

Loops and guards that repair what is red.

- `selfwatch` checks the factory itself every few minutes: waits past their exit, a stopped tick, a line that does not move, a process storm. A condition that stays true files its own fix, once.
- `reaper` ends the processes of closed attempts, and never an unknown one. A job that must run on is started [without the lead's variables, outside its worktree](https://github.com/jkrumm/software-factory/blob/master/docs/project.md#a-job-that-must-outlive-its-lead).
- The **watchdog** ends a hung server, launchd's **KeepAlive** starts it again, and the weekly **drill** proves both.

Code: [`selfwatch-model.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/improve/selfwatch-model.ts), [`reaper.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/leads/reaper.ts).
