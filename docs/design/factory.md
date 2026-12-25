# Factory (`/factory`)

**Who and question.** The owner, at 1800 by 1200 and on a phone: what holds the factory back, and is it getting better
against its targets? The page also holds his account controls (Pause and Fill first).

**Answer at rest.** The accounts and their week at the top, with the likely limit in one line under Machines. The targets
below say whether the factory gets better.

**Surface.** One column of seven sections, each with its own phase:
1. Accounts: one row per account (week used, when its login ends, likely full as a range, reset, routing, Fill first and
   Pause). A row opens its detail (logins, limits, lanes, last resets, all four intents) in a sheet; the URL names it
   (`?account=`).
2. Machines: one sentence with each machine's share of the test work and the likely limit in a line, then three parts
   over the window (24 h, 7 d, 14 d, in the section's head): who does the work (a row a machine; the MacBook says in use,
   idle, away or off), CPU hours by machine stacked over time with a strip per other machine for when it was away, and
   what stays on the mini by cause, each with its largest steps in a fold. Every part calls a machine by the owner's word
   (mini, VPS, MacBook; `lib/machines.ts`), an unknown one by its own name. At the foot of the page, after Friction and Team, closed folds (`MachineDetails`) hold the host over time (with
   the mini's CPU and memory together), the queue over time, the queue's reasons, the cost and the capacity loop.
3. Projects: the projects that need a look (`docs/design/projects.md`), the worst first, each line with its Issues left, hygiene
   and production; the clean ones are one folded line.
4. Targets: the six KPIs against their targets, compact, with the window (7, 30, 90 days) in the section's head; the seats,
   finders and judges in a closed fold.
5. Agents: one row per loop and team member that filed in the last 14 days (filed, shipped, dropped, still open, noise,
   the owner's acts it caused, cost); the ones that filed nothing are one line under the table. No verdict word.
6. Friction: the ranked list.
7. Team: each standing member and the line its last shift ended on.

Friction and Team stand side by side where the container is wide. No figure of pace appears anywhere on the page.

**Data lines.** Accounts: row = account; week used against 100, login end, likely full (range of two paces), reset.
Machines: row = machine; steps running of slots, CPU hours, red runs of the window (the shares are the sentence's). The chart: row = hour or day; CPU hours per
machine, which add up. KPIs: row = KPI; value against its target over the
window. Agents: row = agent; filed against what shipped. Friction: row = kind; count against the window before.

**States.** Each section takes its own query's phase; a slow read holds up no other part. A detail with no rows says why.

**Old addresses.** `/capacity`, `/targets`, `/accounts`, `/throughput`, `/improve` and `/projects` (to `#projects`) redirect here with their filters
(`tests/e2e/shell.e2e.ts`).

## What the line says

**Team.** The lamp is lit only while a shift runs. A grey line ended with nothing done. The week's spend shows once it passes 80 % of the member's budget.
