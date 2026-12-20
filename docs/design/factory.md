# Factory (`/factory`)

**Who and question.** The owner, at 1800 by 1200 and on a phone: what holds the factory back, and is it getting better
against its targets? The page also holds his account controls (Pause and Fill first).

**Answer at rest.** The accounts and their week at the top, with the likely limit in one line under Machines. The targets
below say whether the factory gets better.

**Surface.** One column of seven sections, each with its own phase:
1. Accounts: one row per account (week used, when its login ends, likely full as a range, reset, routing, Fill first and
   Pause). A row opens its detail (logins, limits, lanes, last resets, all four intents) in a sheet; the URL names it
   (`?account=`).
2. Projects: the projects that need a look (`docs/design/projects.md`), the worst first, each line with its Issues left, hygiene
   and production; the clean ones are one folded line.
3. Machines: the likely limit in a line; each machine as available, constrained or off (the MacBook with its last contact)
   beside the mini's CPU and memory together; closed folds with the host over time, the queue over time, the queue's
   reasons, the cost and the capacity loop. The window (24 h, 7 d, 14 d) is in the section's head.
4. Targets: the six KPIs against their targets, compact, with the window (7, 30, 90 days) in the section's head; the seats,
   finders and judges in a closed fold.
5. Agents: one row per loop and team member that filed in the last 14 days (filed, shipped, dropped, still open, noise,
   the owner's acts it caused, cost); the ones that filed nothing are one line under the table. No verdict word.
6. Friction: the ranked list.
7. Team: each standing member and the line its last shift ended on.

Friction and Team stand side by side where the container is wide. No figure of pace appears anywhere on the page.

**Data lines.** Accounts: row = account; week used against 100, login end, likely full (range of two paces), reset.
Machines: row = machine; CPU, memory, load, steps; reference = ceiling. KPIs: row = KPI; value against its target over the
window. Agents: row = agent; filed against what shipped. Friction: row = kind; count against the window before.

**States.** Each section takes its own query's phase; a slow read holds up no other part. A detail with no rows says why.

**Old addresses.** `/capacity`, `/targets`, `/accounts`, `/throughput`, `/improve` and `/projects` (to `#projects`) redirect here with their filters
(`tests/e2e/shell.e2e.ts`).

## What the line says

**Team.** The lamp is lit only while a shift runs. A grey line ended with nothing done. The week's spend shows once it passes 80 % of the member's budget.
