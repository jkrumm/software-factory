# A product's page (`/products/<key>`)

Target: `clear.md` "The pages" and the scene `#product` of the drawing. This is its Overview; the tabs Plans, Work,
Documents and Setup are not built (row `cl-product-tabs`), so there is no tab row.

## The three lines

- The owner, to see how one product stands: the sentence, what came out in pictures, its open plans and its day.
- The answer is the server's sentence under the path, with one line of facts: shipped in 24 hours, and how much is queued
  and can start.
- DESIGN.md: working screen, full width, tabular figures; no card around a section but the day's chart.

## Surface

From 800 px of page: two columns. Left: came out, open plans, the last 24 hours. Right: yours, at work, chats,
documents, its parts. Below 800 one column in that order. The writing box stands at the foot, set to the product. The
page's acts are the "..." at the sentence: no button stops all work.

## Data

- Head, came out, plans, hours, yours, parts: `GET /v1/products/:key`, one read.
- Beside it: `/v1/projects` (which repo is stopped, and why), `/v1/at-work` (the changes and which is stuck), `/v1/plan-roadmap` (one mark a step), `/v1/threads`,
  `/v1/library`, `/v1/faults` (the cards of an open fault).
- The hours: one row an hour of one product; shipped adds, at work and queued are means; three charts on one axis, the
  counts drawn as steps.

## Where each thing of the older page stands

| Was on the page | Stands now |
|-|-|
| What its users have | Its parts, per repo: the live change, its age, what waits behind it |
| Came out this week (rows) | Came out (pictures); all of them behind "N shipped this week" |
| Moves: open plans | Open plans |
| Moves: at work | At work, at the side |
| Moves: can start, with Build it next | "The queue" at At work opens Work with the product; Build it next is on a change's menu |
| Its way, last 7 days | "How fast it ships" under the hours (Results, How fast) |
| Stop all work here, Go on | the product's menu |
| Checks and Setup at the foot | Its parts: the row opens the live change, "Checks" beside it (Setup is a tab there); with no change the row opens Checks, "Setup" beside it |
| Who stopped a repo, since when and why | the head's facts, one per stopped repo |

## Pass criteria

1. The sentence says what happens now in one line.
2. A read that failed says "not read"; an empty part is one line, a quiet day one line.
3. At 390 no text is cut off the right edge.
4. No work repo's name or title is on the page.

## Shot rounds

- 2026-12-27 seeded, the page before this one: see the history of this file.
- 2026-12-29 seeded, `/products/argo`: looked at at 1800 and 390 beside the drawing. Differences kept: the chart of the
  day sits in a card; the plan rows are not headed by column names; no tab row; the rail is the older one (`cl-frame-rail`).
- 2026-12-29 seeded: detect -220 (P0 0, P1 32); reviewer findings (P1 11). Two rounds; the page passed as a whole. Left as they are: the cut sub-lines
  and 20 px links of the shared row parts (`RowList`, the Library's document row), the 12 and 14 px marks of basalt-ui,
  and the counts of the shared chat row and plan key, which read the same on every page.
