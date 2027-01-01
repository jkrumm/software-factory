# Where you come in

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../pictures/where-you-come-in.dark.svg">
  <img src="../pictures/where-you-come-in.light.svg" alt="Plan, then Build, Review, Merge, Deploy and Verify in a box with no person in it, then Report, which feeds the next plan. In between only a Decision, an owner gate or an Errand reaches you.">
</picture>

You plan before the work and read after it. In between, code checks the lead's report against git, CI and production, and only a Decision, an owner gate or an Errand reaches you. Select a box to jump to its section.

## Plan

You and a planning session settle what the product does and write it as a plan: one row file per Issue-to-be, in a folder `docs/plan/<plan>/` of a project. A row carries its own brief, because the lead that builds it sees neither the plan nor the session that wrote it. [From a plan to parallel work](plan-to-work.md) shows what happens to a row.

## Build

One lead owns the Issue from root cause to verified production, on its own branch. [Leads](parts.md#leads) shows what it is told and what it may do.

## Review

A review is the lead's own check of its change, run once per ship range through `agw`, standard or deep. No person reads the diff.

- **The lead runs it, the factory never does.** `factory land` refuses a range no review covers. The ship records the status, and an unreviewed ship counts as friction.
- **One thread per range.** `agw` allows three rounds in a row with a finding, then one verify round once the findings are fixed. When that does not hold, the way on is a redesign: take the contested part out and review the range on a new thread.
- **A held review is a wait.** When `agw` holds a deep review at its cap, the lead defers until the cap resets. It never ships without the review.

Code: [`brief.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/leads/brief.ts), [`land.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/cli/src/land.ts).

## Merge

Parallel leads merge into one default branch, so two gates stand in front of it.

- **The merge window** is one lead at a time per repo. `factory land` proves the head green first, then takes the window for the rebase, one confirming CI read and the merge; where the repo's `make merge-disjoint` clears a rebase that brought in only disjoint files, or the repo tests its default branch in batches and the rebase was clean, the merge follows the rebase without that read. Without it, leads rebase against each other for ever.
- **The merge guard** is the repo's `make merge-guard`. It refuses a branch without master, a migration number master already uses, a head with no finished green CI run (unless `factory land` proved that very tree: on the step hosts while a CI job waited for a runner, or by a CI run of the lands stacked with it), and a red master. Each refusal names its reason and the next command.

Code: [`deploy-lock.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/cli/src/deploy-lock.ts) (the lock behind the window), [`merge-guard.ts`](https://github.com/jkrumm/software-factory/blob/master/scripts/merge-guard.ts).

## Deploy

The lead deploys from the main checkout, under a host-local **deploy lock**, so two leads of one project never deploy at once. The lock is a symlink naming its holder's pid. An unreadable lock refuses the deploy, and only a dead holder is reclaimed.

Then it **ships**: it reports what landed, one line per acceptance line, `met` or `not met`. The ship gate checks the report against git, not against the lead.

- Git finds the commits the Issue's branches landed.
- A `not met` line is honest and never refuses. A ship that states nothing counts as friction.
- A ship is refused while production does not hold the landed commit, or while a Spec the Issue owes is missing.
- After a regression, the same commits are refused while the CI check or the alert that caused it is still red.

Code: [`gate.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/quality/gate.ts), [`quality-ship.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/app/quality-ship.ts).

## Verify

The **watch** is the time after a ship. **Verify** ends it: the project's `make verify`, its probes and the CI of the landed commit.

- A red check is retried with a doubling delay before it counts. A host that cannot be reached is rechecked later, not blamed on the change.
- A change that reaches nothing that runs (documents, tests) is not blamed for a red probe.
- A regression returns to the lead as a note, and the lead fixes forward. The third stalls the Issue.

Code: [`watch.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/quality/watch.ts).

## Report

An artifact is what a lead hands to a person. There are four kinds.

| Kind | What it is | Does it wait for you? |
|-|-|-|
| **Report** | what shipped and what was found | never |
| **Spec** | the lead's plan, written before the code it governs, at most one page | only an owner gate's |
| **Concept** | a direction for a whole product or architecture | yes, a verdict |
| **Decision** | one question | yes, an answer |

A lead's Spec is its plan: it submits it and builds at once. You may comment at any time, and the comment reaches it as a note, as does a verdict of **Changes**. A Spec waits for you only at an [owner gate](#owner-gate), and for a replan that changes the plan row of one. Every other replan is settled by rule. A document you file with an Issue is a Report: the lead reads it, and nothing waits.

The verdicts are Looks good, Changes and No longer applies.

A comment is anchored to a quote of one revision, and the lead answers each with `applied`, `deferred` (naming the Issue it filed) or `declined` (with its reason). A Concept, or a waiting Spec that is no owner gate, with no verdict after 24 hours gets Looks good by rule.

No workflow reads a Spec to decide whether you should: the lead, who has read the code, decides.

Code: [`artifact.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/checkpoints/artifact.ts), [`spec-path.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/checkpoints/spec-path.ts).

## Decision

A Decision is one question with its case, and the only way a lead asks you. No model answers it.

- **A reason it is yours:** spend, direction, irreversible, people or security (a choice of taste on what you will see is the lead's). An ask without one stores nothing and tells the lead to decide it itself.
- **One question,** two to four options with what each leads to and costs, a recommendation, what was checked, and what happens with no answer. One figure may show the change: prose does not count.
- **What can be taken back does not wait.** A direction or irreversible question with a reversible recommendation is answered with it at once. It is not on your list: "Settled without you" says what was taken, for seven days, with the other options. The lead waits instead when it says why, or when you decided the same question otherwise before.
- **A default is reversible** and carries its wait, at most a day. Any other Decision with no default pages you and waits.
- **You can change any answer** with `factory decision change`. The lead hears it; for a closed Issue the factory files one to undo the work.
- **Waiting is not an option.** "Keep waiting" is refused: a wait is a defer, and a chore is an Errand.

What the repo, its standards or an earlier answer settle is settled. For the rest the lead takes the option a revert undoes. A default taken is not your ruling.

Code: [`decision.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/checkpoints/decision.ts).

## Owner gate

An owner gate is a stop you place yourself: an Issue or plan row with the checkpoint `gate`, the one checkpoint there is. Its Spec waits for your verdict, with no default and no settling by rule. It holds only what needs your answer.

## Errand

An Errand is something only your hands can do: a portal step, a device run, a password-manager prompt. The lead says what it needs (`secret`, `hands` or `place`) and what it tried.

- **Turned away** before it reaches you when a token or a CLI could do it: rules first, then a workflow. A request to approve one's own pull request is no Errand; the lead defers on the review.
- **A check closes it.** An Errand may carry a command that exits 0 while it is still needed. A loop reruns it with no model and closes the Errand once it is not. A check that never said the step was needed closes nothing.

Every touch of yours that was not needed is counted as waste, and the weekly retro files work for the repeating ones.

Code: [`errand.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/errands/errand.ts), [`need.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/errands/need.ts).
