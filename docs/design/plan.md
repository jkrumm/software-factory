# A plan's page (`/products/<key>/plans/<plan>`)

## The three lines

- The owner, to see when a plan ends and what it hangs on; then he stops it, asks about it or opens a step.
- The answer is the sentence under the path: what the plan is for, then "3 of 17 shipped" and when it ends, or why no end can be said.
- Figures: the steps as one mark each, shipped of all, hours of work left, shipped each day, the targets of a finished plan.

## Surface

Wide (1800, 1280): head, the plan's bar over the full width, then 8 to 4: left the order (under 25 open steps a drawing, from 25 the chapters) and the groups, right its chat, documents, shipped each day, about it, what was decided. What it left stands open on a finished plan and is one line on an open one. A finished plan leads with its targets.
Narrow (800, 390), one column: head, bar, what the end hangs on in one line (how many steps and the first by name, the others in a fold), the groups, the order in a fold.

## Data

- Row: one build step of one plan; measures: none; states: shipped, stuck, at work, can start, cannot yet; relationship: waits for.
- Reads: `GET /v1/plan-roadmap?plan=` (bar, end, documents, targets), `/v1/plan-graph` (waits, names, days), `/v1/plan-words`, `/v1/threads`, `/v1/at-work`, `/v1/left`.

## Pass criteria

1. Plans of 5, 17 and 98 steps are readable; from 25 open steps a finished chapter is one line.
2. One count of the steps, the same as on the chat's card and the product's list. A finished plan that shipped more than its steps names that number as changes, follow-ups included.
3. With no known end no chain is drawn bold.
4. At 390 the line "The end waits for …" stands under the bar.
