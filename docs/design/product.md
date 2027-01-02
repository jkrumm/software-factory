# A product's page (`/products/<key>`)

Target: `clear.md` "The pages" and the scenes `#product` and `#product-plans` of the drawing. Five views, each an address:
Overview, Plans, Work, Documents and Setup.

## The three lines

- The owner, to see how one product stands: the sentence, what came out in pictures, its open plans and its day.
- The answer is the server's sentence under the path, with one line of facts: shipped in 24 hours, and how much is queued
  and can start.
- DESIGN.md: working screen, full width, tabular figures; no card around a section but the day's chart.

## What came out and the plans

A change that only updates a dependency stands in "Came out" only when nothing else came out. An open plan is at most
two lines: its name, the built steps as one grey length (one scale over the plans) with "N of M built", the open steps as
marks, what comes next and when it ends. A plan with every step built is its count and what comes next, with its date.
Every built step is on the plan's page, which the name and the length open.

## Plans (`/products/<key>/plans`)

- The owner, to see which plans of one product move and when they end.
- The sentence: how many plans are open and how many of them move; facts: who has how many steps at work, and how many
  finished plans were never read against their targets.
- One row a plan (`GET /v1/plan-roadmap`, filtered to the product): name and outcome, what is shipped as a grey length and
  the open steps as marks, "shipped N of M", the last 8 days, what comes next, "ends". A plan with every step shipped has
  no bar. Groups: Open, Paused by you, Finished lately (targets met "6 of 7", what it missed, ended) and Later. A row
  opens the plan's page; its "..." and right click are the plan's acts. Below 800 the row keeps name, count, steps, what
  comes next and the end.
- The old address `/projects/<repo>/plan` leads here (a repo of no product keeps its row table at that
  address; no tab leads there). A plan's page no longer carries "Every row of the plan".

## Work and Documents (`/products/<key>/work`, `/products/<key>/documents`)

Work's list and the Library over this product's changes and documents alone: same filters, search and groups, the product
filter and the product on each row gone. The queue's factory-wide chart is not drawn. The writing box is set to the product.

## Surface

From 800 px of page: two columns. Left: came out, open plans, the last 24 hours. Right: yours, at work, chats,
documents, its parts. Below 800 one column in that order. The writing box stands at the foot, set to the product. The
page's acts are the "..." at the sentence: no button stops all work.

## Data

- Head, came out, plans, hours, yours, parts: `GET /v1/products/:key`, one read.
- Beside it: `/v1/projects` (which repo is stopped, and why), `/v1/at-work` (the changes and which is stuck), `/v1/plan-roadmap` (one mark a step), `/v1/threads`,
  `/v1/library`, `/v1/faults` (the cards of an open fault).
- The hours: one row an hour of one product; shipped adds, at work and queued are means; three charts on one axis, shipped
  as bars and the two means as lines.

## Where each thing of the older page stands

| Was on the page | Stands now |
|-|-|
| What its users have | Its parts, per repo: the live change, its age, what waits behind it |
| Came out this week (rows) | Came out (pictures); all of them behind "N shipped this week" |
| Moves: open plans | Open plans |
| Moves: at work | At work, at the side |
| Moves: can start, with Build it next | "The queue" at At work opens the Work view; Build it next is on a change's menu |
| Its way, last 7 days | "How fast it ships" under the hours (Results, How fast) |
| Stop all work here, Go on | the product's menu |
| Checks and Setup at the foot | the Setup tab; and Its parts: the row opens the live change, "Setup" beside it; with no change the row opens the repo's setup |
| Who stopped a repo, since when and why | the head's facts, one per stopped repo |

## Pass criteria

1. The sentence says what happens now in one line.
2. A read that failed says "not read"; an empty part is one line, a quiet day one line.
3. At 390 no text is cut off the right edge.
4. No work repo's name or title is on the page.

## Setup (`/products/<key>/setup`)

- The owner, to change how one repo is shipped and checked and to see whether it is healthy.
- The answer is the sentence under the name: healthy, not healthy or regressed, and how many findings wait. Figures: when it was checked, what is open in production, how often each alarm rang with no change needed.
- DESIGN.md: working screen, full width; fields are rows, no card around a section.

Left, 2 of 3: the settings that matter in groups (how it ships, what a check may cost, what comes in by itself, weekly
care), then folded: every other setting, the file itself, the plan keys. A group or a field the repo's file does not have
is not drawn. "How it ships" opens with two derived sentences, how the repo tests and how it releases, and why (none on a work repo). Right: what is open in production, findings with "Fix it now", the checks of each day or week, the alarms,
then folds (what agents did, what went wrong before, landing, probe settings, marks). Narrow: one column, settings first.
A product of several repos has a switch for the repo beside the head.

- Row: one setting; one finding; one alarm. Nothing adds. Time: now; alarms count all they rang. Reference: the value in the file, which a changed field names ("was 0m") beside its dot.
- The page never writes the file: a foot bar over both columns says how many settings change, with Undo and one button that says the change to the product's chat. Without a chat it copies the sentence. Cmd or Ctrl and Enter sends.
- Lists: `/v1/projects/:name`, `/v1/projects/:name/setup`, `/v1/projects/:name/hygiene`.

Plans against the drawing, named: shipped steps are one grey length, not a cell each (the Overview's plan row does the
same; live plans have up to 93 steps); the finished group is "Finished lately" (the roadmap holds 14 days) with no "What
came before" link; targets are words, not squares.

Against the drawing, named: a field's hint stands under its label and the control right (basalt's row field), not label,
control, hint; a repo's own findings and probes replace the
drawing's example names; "Open in production" and "Probe settings" are added.

## Shot rounds

- 2026-12-27 seeded, the page before this one: see the history of this file.
- 2026-12-29 seeded, `/products/argo`: looked at at 1800 and 390 beside the drawing. Differences kept: the chart of the
  day sits in a card; the plan rows are not headed by column names; no tab row; the rail is the older one (`cl-frame-rail`).
- 2026-12-29 seeded: detect -220 (P0 0, P1 32); reviewer findings (P1 11). Two rounds; the page passed as a whole. Left as they are: the cut sub-lines
  and 20 px links of the shared row parts (`RowList`, the Library's document row), the 12 and 14 px marks of basalt-ui,
  and the counts of the shared chat row and plan key, which read the same on every page.
- 2026-12-30 live reads through a local preview, `/products/argo/{plans,work,documents}`: 1800, 1280, 800, 390, light and dark. Argo's plan page: 11,984 words before, 566 words and 62 controls after.
