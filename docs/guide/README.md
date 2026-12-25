# Software Factory

You write plans and answer questions. Each task, called an Issue, gets one agent session, its lead, which finds the cause, makes the change, deploys it and checks it in production. This guide goes from the whole into each part of one working factory: six pictures below, one page behind each, then the [reference](reference/words.md) for every list. This is one developer's own working factory, shared under the MIT licence without support. Copy whichever parts help you.

<!-- sections:start (the README's, written by scripts/guide-reference.ts: edit README.md) -->

## Where you come in

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../pictures/where-you-come-in.dark.svg">
  <img src="../pictures/where-you-come-in.light.svg" alt="From plan to Report, with no person between.">
</picture>

You write the plan with a planning session before the work, and read a Report on what shipped after it. In between, nobody reads a diff or presses merge. You hear only for a Decision (with a default), an owner gate you placed, or an Errand.

[Read more: where you come in →](where-you-come-in.md)

## What it is made of

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../pictures/parts.dark.svg">
  <img src="../pictures/parts.light.svg" alt="The server, leads and workflows on one host.">
</picture>

The server owns the state, the queue and the loops. A lead is one Claude Code or OpenCode session that owns one Issue until it is verified in production. A workflow is one model call made outside the server, and the server checks the answer.

[Read more: what it is made of →](parts.md)

## From a plan to parallel work

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../pictures/plan-to-work.dark.svg">
  <img src="../pictures/plan-to-work.light.svg" alt="Plan rows become Issues and leads.">
</picture>

A plan is a file of rows. Each row is a brief: why, what to touch, the change, what is decided, and how to tell it is done. A row names only the rows whose output it uses, and rows with no edge between them run side by side.

[Read more: from a plan to parallel work →](plan-to-work.md)

## The states of an Issue

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../pictures/states.dark.svg">
  <img src="../pictures/states.light.svg" alt="Settling to closed.">
</picture>

Only a recorded event moves an Issue. An Issue is settling, queued, working, waiting, watching or closed, and a regression in the watch sends it back to its lead. Where the web console counts Issues, each one shows what it is waiting for and who can end that wait.

[Read more: the states of an Issue →](states.md)

## What limits throughput

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../pictures/limits.dark.svg">
  <img src="../pictures/limits.light.svg" alt="Rules in order, then room.">
</picture>

An Issue that hasn't started is checked against rules first, then against room, and the first check that says no is the reason shown. Rules are another Issue, a date, a stopped line, or your switch that drains a project. Room is quota, host memory and load, and a place in its repo.

[Read more: what limits throughput →](limits.md)

## Who supervises

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../pictures/loops.dark.svg">
  <img src="../pictures/loops.light.svg" alt="Four bands of loops, signal to verified.">
</picture>

Four kinds of loop supervise the factory. Drive moves work along. Ask a model calls a workflow, only for what no lead can answer. Improve turns outcomes into new work. Heal restarts what hung and files a fix for what is red.

[Read more: who supervises →](loops.md)

<!-- sections:end -->

## The result

The scarce resource is the owner's attention, so the factory counts it.

<!-- results:start -->
From 2026-11-23 11:29 UTC to 2026-12-23 11:29 UTC, all projects. Read on 2026-12-23 with `factory read kpis` and `factory read friction`; `bun scripts/readme-results.ts --refresh` reads them again.

| What | Result |
|-|-|
| Issues filed | 6,820, of which the factory's own loops filed 584 |
| Issues closed | 6,841 |
| Median time from filed to closed | 110 minutes (the target is at most 3.0 h) |
| Queue wait, 90th percentile | 6.0 h (the target is at most 8.0 h) |
| First verifications that passed | 93.3 % of 5,888 (the target is at least 90 %) |
| Decisions answered | 80: the Judge 14, a default 24, the owner 35, his delegate 7 |
| Acts of the owner on what the factory ran | 139 (2.2 per 100 Issues shipped; the target is at most 2) |
| Errands that took the owner | 6.6 a day (197; the target is at most 1) |
<!-- results:end -->

No person read a diff in this window.

## Go further

- [Running a factory](running.md): what a host needs and how to start it.
- The reference: [words](reference/words.md), [events](reference/events.md), [waits and reasons](reference/waits.md), [loops](reference/loops.md), [settings](reference/settings.md), [project file keys](reference/project-file.md), [CLI commands](reference/cli.md).
- [The architecture](https://github.com/jkrumm/software-factory/blob/master/docs/architecture.md) and [the decisions](https://github.com/jkrumm/software-factory/blob/master/docs/decisions.md): what is where, and why.
