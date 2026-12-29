# Figures (`/factory`)

**Who and question.** The owner, at 1800 by 1200 and on a phone: what holds the factory back, and is it getting better
against its targets? His account controls are on the Subscriptions page (`docs/design/subscriptions.md`).

**Answer at rest.** The subscriptions' answer (the Subscriptions page's heading) at the top, with the likely limit in one line under Machines.
Whether the factory gets better against its targets is on "How fast" (`fast.md`).

**Surface.** One column of four sections, each with its own phase:
1. Subscriptions: that heading, a link to the Subscriptions page.
2. Machines: one sentence with each machine's share of the test work and the likely limit in a line, then three parts
   over the window (24 h, 7 d, 14 d, in the section's head): who does the work (a row a machine; the MacBook says in use,
   idle, away or off), CPU hours by machine stacked over time with a strip per other machine for when it was away, and
   what stays on the mini by cause, each with its largest steps in a fold. Every part calls a machine by the owner's word
   (mini, VPS, MacBook; `lib/machine-names.ts`), an unknown one by its own name. At the foot of the page, after Team, closed
   folds (`MachineDetails`) hold the host over time (with the mini's CPU and memory together), the queue over time, the
   queue's reasons, the cost and the capacity loop.
3. Projects: the projects that need a look (`docs/design/projects.md`), the worst first, each line with its Issues left, hygiene
   and production; the clean ones are one folded line.
4. Team: each standing member and the line its last shift ended on.

No figure of pace appears anywhere on the page.

**Data lines.** Machines: row = machine; steps running of slots, CPU hours, red runs of the window (the shares are the sentence's). The chart: row = hour or day; CPU hours per
machine, which add up.

**States.** Each section takes its own query's phase; a slow read holds up no other part. A detail with no rows says why.

**Old addresses.** `/capacity`, `/throughput` and `/projects` (to `#projects`) redirect here with their filters
(`tests/e2e/shell.e2e.ts`).

## What the line says

**Team.** The lamp is lit only while a shift runs. A grey line ended with nothing done. The week's spend shows once it passes 80 % of the member's budget.
