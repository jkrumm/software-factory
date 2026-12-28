# What limits throughput

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../pictures/limits.dark.svg">
  <img src="../pictures/limits.light.svg" alt="The rules in the order the code checks them, each with the reason a screen names, then room: an account, the host, a place in its repo.">
</picture>

Select a box to jump to its section.

**Admission** is a pure function over the host's readings and the Issue. It decides again at every claim, takes them as arguments and records the outcome in one transaction. No count of leads per account is set by hand. A fix for a red production passes the test line and the lane cap, and takes one place beyond the repo's. A **drain** may be set on the queue or one project; it starts nothing new, though an incident still starts in a drained project. A **paused** project is a drain with no end that starts security fixes only, so its incidents wait too.

The figures of each reading appear in the reason's sentence. Every reason, and who ends it, is in the [waits and reasons reference](reference/waits.md#queue-reasons); every number tuned by a setting is in the [settings reference](reference/settings.md).

Code: [`admission.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/capacity/admission.ts), [`queue.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/planning/queue.ts).

## On another Issue

An edge to an Issue that is still open. [What runs when](plan-to-work.md#what-runs-when).

## Not before a date

The Issue was filed for a date still ahead. It queues like any other until the instant passes.

## On a gate

The Issue waits for something outside the chain: a date, a pull request's review, a package release or your answer. The planning pass reads the gate (a pull request or a release every 15 minutes) and the Issue queues like any other once it has passed. The queue names the gate, what it waits for and when it is read next.

## Cannot run here

No project describes the repo, the last attempt is still finishing, or the project's `doctor:` command reports a missing prerequisite. The Issue the factory filed to fix a red doctor is admitted despite it.

## Red line

The repo has an unsolved incident: a monitor alert, a red check on its default branch, or an Issue you filed as one. While that incident is queued or working, only fixes start in the repo. Once every alert of a monitor's incident is up again, other work starts at once, while the fix and its watch go on; a new down or a reopening stops the line again. An Issue you filed as an incident holds until it closes or waits.

## Your switch

The queue or the project drains, set by you or your delegate, with who set it, why and when it ends. Or you paused the Issue's plan (`factory plan pause`): its queued Issues stay where they are until `factory plan resume`.

## The host

The machine the leads run on, read once a minute.

- **Boot.** The host started recently and has not been calm for five minutes yet.
- **Memory** is two numbers, swapouts over five minutes and swap in use. Free-page counts mislead: 65 % free with swap nearly full.
- **Load** is a tripwire, per core. It refuses only when over the ceiling now and in each of the last five minute samples, the reading of the moment counting as the newest sample once the recorded one is half a minute old. It lets go only when the newest samples are well under, because a gate that reopens on one dip reopens into the next peak.
- **Disk.** A worktree of the repo, with its build output, must fit.
- **Tests.** More steps wait for a test slot than run, for longer than a step takes.
- **A finished change** handed to a light session starts no new work: load, disk, tests and the lead aim do not hold it.
- **Lead aim.** The count of leads the host takes, moved once a minute: down once when the test line turns long or the tripwire trips, and down to below the leads running when memory shows trouble (swap growing, swapouts over the ceiling, pressure level 4, or a level 2 that takes a test slot), up one after two clear minutes. After memory trouble it stays under the number of leads that ran when the trouble began until 30 minutes pass without any, or 10 when it was only a level 2 that took a test slot. None is added while the test slots stand below the count they were lowered from and steps wait, and after memory trouble the leads do not get back to their earlier count before the slots have. A woken lead waits for it like a new one and goes ahead of new ones, and starts are paced at two in any two minutes (`FACTORY_LEAD_PACE`; a handed-over landing is outside this pace and the aim's hold, and counts as running for the aim until its claim). Looked at last.

Code: [`host.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/capacity/host.ts), [`slot-aim.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/capacity/slot-aim.ts).

### Test slots

A **test slot** is a lease on the host's test capacity that `factory slot run` takes for a check, a test or an end-to-end step. A step is sized by what its name used before. The first step always starts. Up to the base count (`FACTORY_SLOTS`, 2 by default) a step needs steady swap and room in memory, and while the load tripwire holds only one starts every five minutes; more need the load under its ceiling (an Apple step does not: it already holds the lock other builds wait for) and room in the cores. A short step may pass a long one in the line, and a step passed for ten minutes has its memory reserved. A run of a few test files (`--quick`) takes no slot.

Code: [`slots.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/capacity/slots.ts).

## The repo

- **Places.** `leads: N` in `project.yaml` caps the leads that build in the repo (one in its watch does not count), plus one place only a fix may use. Unset, the maximum (64) applies and the host decides. A repo that lands by pull request also has a places count under that cap: it starts at 2 and is judged each hour against a turn, the mean hold of its merges that were held two minutes or longer: down by at most one an hour when a wait is over two turns, up by at most two when an Issue wants a place and the wait is short.
- **Lanes** cap a class of work inside a repo (`lanes: {apple: 1}`), within `leads`.
- **Owed first.** A lead that waits on a person, a clock or another Issue gives its claim back. When the wait ends it is served before any new lead. A stalled lead keeps its claim.

Code: [`claims.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/capacity/claims.ts), [`lanes.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/capacity/lanes.ts).

## The accounts

An account takes a lead or not by the rules of [`packages/accounts`](https://github.com/jkrumm/software-factory/blob/master/packages/accounts): its windows, reset timing, drain and pause modes and weekly pace. Among the open ones the first in that order wins. A usage sample older than 30 minutes admits nothing, and a project may limit its leads to named accounts. With every account closed the Issue waits for the first opening. It **never** spills to a metered key.

Code: [`accounts.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/capacity/accounts.ts).
