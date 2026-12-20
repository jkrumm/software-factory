# Projects

## On the Factory page

Who opens it: the owner, checking whether any project needs a look.
The question: which projects have something, and what. The answer is a list, the worst first, of the projects that have Issues left, hygiene findings or something in production; the clean ones are one folded line.

- Row: a project that has something.
- Measures: three figures per line, none of them added across projects.
  - Issues left is a count (not started and in work; Issues in Watch are shipped and are not left).
  - Hygiene is the findings of the newest full pass that made a checkout (the probes' and the document judgment's) with the age of the oldest: "5 findings, oldest 3 d", "Clean", "No findings" with a note, or "Not checked yet". Probes that could not run and a judgment that failed or was skipped ("docs not checked") are a muted note beside it, never a finding and never "Clean". A daily or steady pass changes none of it.
  - Production is one sentence, the first that holds: "Incident open since 6 Dec" (an incident open, however old), "Regressed, fix not started | fix in work | fix in Watch" (a regression whose Issue is still open; with several, the fix furthest off is the one said), "2 Issues in Watch" (shipped Issues whose check is on), or nothing. The project page, its Overview and its Health tab read the same definitions (`read/project-page.ts` `checksOf`, `read/production.ts`).
- Dimensions: project and Herdr group.
- Time: current state; the finding's age is measured to now.
- Reference: none drawn; the age against 7 days decides whether a finding is standing (it takes the bad tone). Amber is spent on a regression waiting for its fix and nothing else: once its fix is in Watch the lamp is neutral.
- Relationship: a line opens the project's Health tab; the page keeps its tabs (plan, health, marks, setup) and is reached from here, the roadmap and the palette.

A line reads Project, Production, Hygiene, Issues left: why it stands high is beside its name. Exceptions come first: an incident, a regression (fix not started before in work before in Watch), a finding standing for over 7 days, then the project with the most Issues left. A project under the owner's switch shows its Issues as behind it. A project with nothing but Issues in Watch stays folded. The index's sparklines, cycle, queue wait, leads and command footer are gone: the factory's figures live on the Factory page, a project's own on its page.

## What the line says

**Projects.** Worst first: an open incident, a regression, a finding older than 7 days, then the most Issues left. Held by your switch means the owner stopped the project's queue. The red dot is an incident or a finding older than 7 days; amber is a regression whose fix has not shipped; grey is a fix in Watch, shipped and still being checked. Hygiene is what the newest full check of the repo found. Issues left are those not started or in work. A line opens the project's Health tab.

## The project page

The operator opens one project to investigate. Each tab makes one kind of evidence easier to read. Five tabs: Overview,
Plan (how far the plan is beside the tab), Health (how many findings stand), Marks (how many are open,
`docs/design/marks.md`), Setup. What is open and what shipped is Work,
filtered to the project (its Done tab for what closed); the old `/projects/<name>/work` and `/shipped` redirect there.
Plan's and Health's figures beside the tabs come from the list of projects the switcher reads; Marks' comes from the tab's
own read.

- Row: an Issue, plan row, probe or configuration key in a detail tab.
- Measures: open and shipped counts add; medians, ratios and status do not.
- Time: daily ships over seven days; current work and health are snapshots.
- Reference: the prior seven days for medians; the recorded total for progress.

## Overview

Who opens it: the owner, to see in one look whether this project needs him and what it is doing.
The question: is it all right, what moves, what comes next, what shipped. The answer at rest is three lamps with a verdict
each, then three lists; no figure of a tab is told again.

- Row: an Issue (In work, Not started, newest shipped); a lamp is production, the checks or the plan.
- Measures: counts of Issues and plan rows add; ships per day add to the week; a runway and an age do not.
- Dimensions: the count an Issue stands in, its kind, why it waits.
- Time: current state; ships are seven days of 24 hours ending now.
- Reference: the seven days before for ships; the plan's own total for progress; one day of filed work for the runway (under it the plan lamp warns, and says so first in the warn tone).
- Relationship: each lamp opens its tab, each line its Issue, each "N more in Work" Work filtered to the project (under Shipped, what its Done tab lists beyond the three: the last day).

The lamps, the lists and the card are the whole screen. Moving now and Next show five lines with the reason under a line
that waits, in the reason table's few words (a queue's whole message is the line's tooltip) (an empty one is its count alone, "0 not started"); Shipped shows seven daily bars, the change against the week before and the newest three. A `project.yaml` that
does not parse is a warn line above the lamps; there is no other line about the files. Three columns on the desk; below it
two, with the plan lamp and Shipped across both; one on a phone.

## Plan

Who opens it: the owner, to see how far the plan is and why a row waits.
The question: how far is it, and what is in the way. The answer is the meter with its sentence, then the rows.

- Row: a plan row, by its title; in flight first, done last.
- Measures: rows done of all rows; the rows in flight, free to file and waiting add up with the done ones.
- Dimensions: state.
- Time: current state; a "not before" is a day.
- Reference: the plan's own total.
- Relationship: a row with an Issue opens it; "Open as chain" shows who waits on whom.

Why names a row it waits for by title. The rows' keys, what each waits for by key, the parser's warnings and the pruned
rows are the agents', in the closed fold "Plan keys" on Setup. A plan that does not parse is a warn line here.

## Setup

Who opens it: the owner or the orchestrator, to see where the factory reads the project from and what it applies.
The question: what is in force. The answer is the repo's facts, the merge window's medians, the monitors, then the file.

- Row: a configuration key; a monitor.
- Measures: windows and merged are counts; the medians and the slowest tenth do not add.
- Time: the merge window reads the last 7 days; the file's age is since it was last read.
- Reference: none drawn.
- Relationship: the file sits last, it is long; what is short and changes sits above it.

## Health

Who opens it: the owner, to see whether the project is all right.
The question: is it healthy, what is wrong, and who is on it. The answer is two sentences with a lamp, production's and the checks', each followed by what is wrong.

- Row: an open incident or regression (Production), a finding of the newest full sweep (Checks); a row is its Issue's link.
- Measures: counts of what is open and of findings, in the lamp sentence; they do not add across the two cards.
- Dimensions: incident or regression, and the probe a finding came from; the stand of the Issue ("Waits on you" is the one that takes a tone).
- Time: how long a problem has been open or a finding has stood; one open finding per key.
- Reference: 7 days. A finding older than that takes the red chip.
- Relationship: the cards sit side by side from the `@wide` container; under them, closed, History (closed incidents, healed regressions, ships in Watch), the checks that did not run, what agents did on their own and the probe settings.

A check that did not run is never a finding: the lamp says it only where nothing was found, and the fold lists it.

## Remaining lint findings

- **Setup (`setup.tsx`):** The configuration table displays a static read-only schema in file order. It needs native row headers but not sorting, selection or a column menu, so it uses the static table even though the server provides the rows.
- Formatting, query preloading and route-search findings are reserved for `console-baseline-data`.
