<img src="docs/brand/master-1024.png" width="96" height="96" alt="">

# Software Factory

**You plan and decide. Agents build, ship and verify. Code supervises them.**

A software factory is the system around coding agents. It takes a plan, an alert or a request, gives each piece of work to one agent, and counts the work done only when it is verified in production. It stops for a person only where a person must decide. This repo is one working factory, built and run by one developer, and it builds itself through its own Issues.

It asks three things of you: a host that stays on, at least one Claude Code account for the agents to run on (more accounts run more agents at once), and a plan of what to build.

<!-- results:start -->
From 2026-11-22 09:45 UTC to 2026-11-29 09:45 UTC, all projects. Read on 2026-11-29 with `factory read kpis` and `factory read friction`; `bun scripts/readme-results.ts --refresh` reads them again.

| What | Result |
|-|-|
| Issues filed | 577, of which the factory's own loops filed 77 |
| Issues closed | 583 |
| Median time from filed to closed | 63 minutes (the target is at most 3.0 h) |
| Queue wait, 90th percentile | 2.3 h (the target is at most 8.0 h) |
| First verifications that passed | 95.5 % of 471 (the target is at least 90 %) |
| Decisions answered | 22: the Judge 16, a default 1, the owner 4, his delegate 1 |
| Acts of the owner on what the factory ran | 38 (7.4 per 100 Issues shipped; the target is at most 2) |
| Errands that took the owner | 12.6 a day (88; the target is at most 1) |
<!-- results:end -->

The last two lines are the owner's part: every act of his is counted as waste the factory has yet to remove.

## Where you come in

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/where-you-come-in.dark.svg">
  <img src="docs/pictures/where-you-come-in.light.svg" alt="Plan, then Build, Review, Merge, Deploy and Verify in a box with no person in it, then Report, which feeds the next plan. In between only a Decision, an owner gate or an Errand reaches you.">
</picture>

**You come in before the work and after it.** Before, you and a planning session settle what the product does and write it down as a plan. After, a Report says what shipped and what it found, and that feeds the next plan. In between no person reads a diff or presses merge: dark for code, lit for decisions. Only three things reach you there. A Decision is one question with options and the default the lead takes if you do not answer. An owner gate is a stop you placed in the plan yourself. An Errand is something only your hands can do. A lead answers its own questions: what the repo, the plan or an earlier answer settles is settled.

## What it is made of

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/parts.dark.svg">
  <img src="docs/pictures/parts.light.svg" alt="On the host: the factory server with the Issues, the queue and the loops; the leads it starts; the workflows it asks, with the plan steward drawn apart. Outside: you, signals, accounts, GitHub and production. Beside the host: a step host.">
</picture>

**The server owns the state and who may start.** It holds every Issue as a list of events, keeps the queue and runs the loops; nothing else decides whether work may begin. **A lead owns one Issue until it is verified in production.** It is one agent session, Claude Code or OpenCode in a terminal of its own: it finds the cause, builds, reviews its change, merges, deploys and stays through the watch. **A workflow answers one bounded question.** It is one model call made outside the server, and the server checks the answer before it records it. The plan steward is drawn apart because it answers with typed changes to the plan instead of a verdict. Accounts give the leads their quota; a step host beside the host takes the test steps declared for it.

## From a plan to parallel work

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/plan-to-work.dark.svg">
  <img src="docs/pictures/plan-to-work.light.svg" alt="A plan row becomes an Issue, meets the rules, waits for room, gets a lead, ships and closes, which makes the next rows eligible. Four rows on a time axis: A and B start together, C after A, D after B and C.">
</picture>

**A row is a brief.** A plan is a file of rows. Each row holds what a lead needs to start alone: why, what to touch, the change, what is decided and how to tell it is done. **A row waits only for what it needs.** An edge names the rows whose output it uses, so rows with no edge between them run side by side. An edge the factory infers between two Issues goes again once their files prove disjoint. When an Issue closes, the rows after it become eligible. **Eligible is not running:** an eligible row still meets the rules and waits for room, as the picture after next shows.

## The states of an Issue

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/states.dark.svg">
  <img src="docs/pictures/states.light.svg" alt="Settling, queued, working, watching and closed, moved by triage done, a lead starts, shipped and verified. Working pauses in waiting; a regression sends watching back to working. A screen says Not started, In work and Checking.">
</picture>

**Only a recorded event moves an Issue.** One table derives its state from its events and covers every pair of state and event. An Issue is settling until triage is done, queued until a lead starts, then working, watching once shipped and closed once verified. A working Issue may wait on something named: a timer, another Issue, you. A regression in the watch sends it back to its lead. A screen does not show these words; it says Not started, In work and Checking. **A count never stands without its reason.** Every Issue in a count carries why it stands there and who ends that reason. So a number on a screen says what would move it.

## What limits throughput

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/limits.dark.svg">
  <img src="docs/pictures/limits.light.svg" alt="The rules in the order the code checks them, each with the reason a screen names, then room: an account, the host, a place in its repo.">
</picture>

**Rules first, then room.** An Issue that has not started meets the rules in a fixed order. It may wait for another Issue, for a date, for a repo it can run in, for a repo whose line is stopped, or for your switch that drains a project. Then it waits for room: an account with quota left, a host with memory and load to spare, and one of the places its repo has for leads. **The first that says no is the reason shown.** A waiting Issue names one cause, and the cause says what to change.

## Who supervises

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/loops.dark.svg">
  <img src="docs/pictures/loops.light.svg" alt="The path of work from signal to verified, with four bands of loops under the steps they act on: Drive, Ask a model, Improve and Heal.">
</picture>

**A loop moves work, asks a model only what no lead can answer, turns outcomes into new work, or repairs what is red.** Each runs on a timer or when something it watches changes, and has one way to act. Drive is plain code that moves work along. Ask a model calls a workflow, and only for a question no lead is placed to answer, such as triage or the plan. Improve reads outcomes, finds waste and files it as Issues. Heal restarts what hung and files a fix for what is red. A finder is one kind of finding a loop files as work. **A finder pays for what it files, or it goes.** Its Issues' outcomes are its evidence, and a finder whose Issues are mostly dropped or change nothing stops filing.

## Read on and run it

- [The guide](docs/guide/README.md) ([software-factory.jkrumm.com](https://software-factory.jkrumm.com)): one page behind each picture, and a reference generated from the code.
- [Running a factory](docs/guide/running.md): what a host needs and how to start the server, the Console and the leads.
- [The language](docs/language.md): every word, and what it retires.
- [The architecture](docs/architecture.md) and [the decisions](docs/decisions.md): what is where, and why.
- [The product](docs/product.md): for whom, and how we know it works.
- [AGENTS.md](AGENTS.md): the rules a contributing agent follows.

On software factories: [StrongDM](https://factory.strongdm.ai/) on code that no person writes or reviews, [Simon Willison](https://simonwillison.net/2026/jan/28/the-five-levels/) on the five levels, [Warp](https://www.warp.dev/blog/adapting-for-a-world-of-software-factories) on keeping a person in the loop, [Anthropic](https://www.anthropic.com/research/building-effective-agents) on workflows against agents. This page teaches the way [Domain-Driven Hexagon](https://github.com/Sairyss/domain-driven-hexagon) does: the idea first, the implementation last.

[MIT](LICENSE). One owner's setup, published as a reference, with no promise of support.
