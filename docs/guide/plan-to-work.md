# From a plan to parallel work

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../pictures/plan-to-work.dark.svg">
  <img src="../pictures/plan-to-work.light.svg" alt="A plan row becomes an Issue, meets the rules, waits for room, gets a lead, ships and closes, which makes the next rows eligible. Four rows on a time axis: A and B start together, C after A, D after B and C.">
</picture>

A plan row waits only for what it needs, so unrelated rows run side by side. Select a box to jump to its section.

## Plan row

A plan is a project's `docs/plan.yaml`: the work not yet filed. The server reads it from the repo's default branch.

- **The row is the brief.** `facts` holds why, what, change, acceptance, what is decided and what is not.
- **Conditions are keys:** `after`, `after_needs: shipped`, `after_days`, `not_before`, `lane`, `repo`, `checkpoint`.
- **Four states, derived, never stored:** `waiting`, `filable`, `open` (an Issue exists) and `done`.
- **Strict and checked offline.** `factory plan check` reports every problem with its line. The server keeps the last valid plan in force.

Many leads append rows at once, faster than CI runs. A git merge driver keeps appends from conflicting; a change to an existing line stays a conflict a person reads.

**Replan** is an Issue whose lead rereads a project's plan against its open and closed Issues and proposes changes as a Spec. The edit lands on a Looks good, which the factory gives by rule unless the replan changes an owner gate's row.

The file's format: [`docs/plan.md`](https://github.com/jkrumm/software-factory/blob/master/docs/plan.md). Code: [`plan.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/planning/plan.ts), [`plan-merge.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/cli/src/plan-merge.ts), [`replan.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/planning/replan.ts).

## Issue

A row whose conditions hold is filed once, as an Issue: one repo, one branch, one ship. Work also comes from [signals](parts.md#signals) and from you directly. An Issue starts `settling` until triage has given it a kind and size. [The states of an Issue](states.md) follows it from there.

## Rules

Before an Issue may start, it meets a fixed list of rules: the Issues it waits for, a date, a repo that can run it, a stopped line, your drain switch, a red doctor. The first that says no is the reason a screen names. [Limits](limits.md) lists them.

## Room

An Issue past the rules waits for room: an account with quota left, a host with memory and load to spare, a place in its repo. Eligible is not running.

## Lead

A lead starts on the Issue's seat and owns it until it is verified. [Leads](parts.md#leads) shows how. A wait it can name (a time, other Issues, a review) it takes as a [defer](states.md#waiting) and gives its place back.

## Merge, deploy, verify

The lead lands through the [merge gates](where-you-come-in.md#merge), deploys and stays through the [watch](where-you-come-in.md#verify).

## Close

An Issue closes as done, dropped, healed or cancelled. Closing is what an edge waits for, so the rows after it become eligible.

## What runs when

The four rows of the picture are the whole idea: A and B start together, C starts when A closes, D when B and C have closed.

- **An edge waits for a close,** in any outcome. A row that needs the blocker to have shipped says `after_needs: shipped`; work the owner shipped outside the factory ends its Issue with `factory issue cancel --shipped-elsewhere`, which counts as shipped.
- **Satisfied once.** A blocker that reopens holds nobody back. No cycles, and edges cross repos (`other-project:key`).
- **An edge names real need.** An `after` belongs where one row uses the other's output. A shared file or topic is no reason: triage once chained an incident fix behind unrelated work that way, and it adds no edge now.
- **Inferred edges are measured and taken back.** The planning pass removes one when both Issues shipped with no file in common, or when the blocker waited on you for more than 6 hours.

Code: [`chain.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/planning/chain.ts).
