<!-- about:start -->
# Software Factory

Reference software factory with maximal agent autonomy.

[![CI](https://github.com/jkrumm/software-factory/actions/workflows/ci.yml/badge.svg)](https://github.com/jkrumm/software-factory/actions/workflows/ci.yml) [![Scan](https://github.com/jkrumm/software-factory/actions/workflows/security.yml/badge.svg)](https://github.com/jkrumm/software-factory/actions/workflows/security.yml) [![Licence](https://img.shields.io/github/license/jkrumm/software-factory)](https://github.com/jkrumm/software-factory)

[Website](https://software-factory.jkrumm.com) · [GitHub](https://github.com/jkrumm/software-factory)

Built with [Basalt UI](https://basalt-ui.com).
<!-- about:end -->

<img src="docs/brand/master-1024.png" width="96" height="96" alt="">

You write the plan; AI agents build, deploy and verify it in production, asking you for decisions and occasional human-only chores, like password prompts.

- One developer built and runs it; it builds itself through its own Issues.
- 23 November to 23 December 2026: 6,820 Issues filed, 6,841 closed, median 110 minutes.
- Needs an always-on host and one Claude Code account.
- MIT licence, no support promised.

Agents: read [AGENTS.md](AGENTS.md) first, and [the CLI reference](docs/guide/reference/cli.md) for every command.

## Where you come in

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/where-you-come-in.dark.svg">
  <img src="docs/pictures/where-you-come-in.light.svg" alt="From plan to Report, with no person between.">
</picture>

You write the plan with a planning session before the work, and read a Report on what shipped after it. In between, nobody reads a diff or presses merge. You hear only for a Decision (with a default), an owner gate you placed, or an Errand.

## What it is made of

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/parts.dark.svg">
  <img src="docs/pictures/parts.light.svg" alt="The server, leads and workflows on one host.">
</picture>

The server owns the state, the queue and the loops. A lead is one Claude Code or OpenCode session that owns one Issue until it is verified in production. A workflow is one model call made outside the server, and the server checks the answer.

## From a plan to parallel work

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/plan-to-work.dark.svg">
  <img src="docs/pictures/plan-to-work.light.svg" alt="Plan rows become Issues and leads.">
</picture>

A plan is a file of rows. Each row is a brief: why, what to touch, the change, what is decided, and how to tell it is done. A row names only the rows whose output it uses, and rows with no edge between them run side by side.

## The states of an Issue

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/states.dark.svg">
  <img src="docs/pictures/states.light.svg" alt="Settling to closed.">
</picture>

Only a recorded event moves an Issue. An Issue is settling, queued, working, waiting, watching or closed, and a regression in the watch sends it back to its lead. Where the web console counts Issues, each one shows what it is waiting for and who can end that wait.

## What limits throughput

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/limits.dark.svg">
  <img src="docs/pictures/limits.light.svg" alt="Rules in order, then room.">
</picture>

An Issue that hasn't started is checked against rules first, then against room, and the first check that says no is the reason shown. Rules are another Issue, a date, a stopped line, or your switch that drains a project. Room is quota, host memory and load, and a place in its repo.

## Who supervises

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/loops.dark.svg">
  <img src="docs/pictures/loops.light.svg" alt="Four bands of loops, signal to verified.">
</picture>

Four kinds of loop supervise the factory. Drive moves work along. Ask a model calls a workflow, only for what no lead can answer. Improve turns outcomes into new work. Heal restarts what hung and files a fix for what is red.

## What it has done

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

## Read on

[The guide](docs/guide/README.md), [running a factory](docs/guide/running.md), [the language](docs/language.md), [the architecture](docs/architecture.md) and [the decisions](docs/decisions.md).

[MIT](LICENSE).
