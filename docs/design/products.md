# All products (`/products`)

Target: `clear.md` "The pages" and the scene `#products` of the drawing.

## The three lines

- The owner, to see how all products stand: what moves, what waits and what is his.
- The answer is one sentence, "N of M products have agents at work", with what waits for him, what is broken and what
  shipped in 24 hours under it. The first and the last open their lists.
- DESIGN.md: working screen, full width, tabular figures; no card around the table.

## One row a product

36 px, so 23 products end above 1,100 px at 1800 by 1200. The columns: the name with its sign (broken, stuck, or
something open in production); its 24 hours, shipped as bars on one scale over all rows and under them a 6 px strip of
agents at work (none, 1, 2–3, 4+); at work, shipped, queued, the next plan by name ("Stopped by you" where he
stopped it), open chats, the last ship and the matters that wait for him. A zero is blank, a figure not read is a dash.
A number opens what it counts; a last ship older than 29 days is its day alone, as the list goes back 30.

Rows stand as: broken, then what asks him, what has agents, what shipped today, then below "Quiet for a day" the rest.
"A to Z" is the other order. The order of the first whole reading holds while the page is open, so no row moves under
the pointer. The work repos are one last row of figures alone. One hover marks its hour in every row and the day column's
head reads it. A row, its hours included, opens the product; a right click gives the product's acts.

What has no column (how long the work lasts, the plan's steps and end, live since, findings to tidy up) is on the
row's hover and on the product's Setup tab. A product with nothing shipped and no agent for 24 hours says so on its own
page with its last ship and a link to its ended agents, in place of flat charts.

## Surface

The page's width decides the columns. Below 800: name (with "N at work, M queued" under it), hours, shipped, yours, and
the key of the strip on a line of its own. From 800: at work, queued, chats, last ship. From 900: the next plan.

## Data

Every figure of a product is its head's, `GET /v1/products`, the same board its own page reads. Beside it: `/v1/at-work`
(what is stuck), `/v1/faults` (what is broken), `/v1/projects` (what is open in production, what he paused),
`/v1/plan-roadmap` (the next plan), `/v1/products/live` (live since), `/v1/now` (the work repos' row).

## Where each thing of the older parts stands

| Was | Stands now |
|-|-|
| Figures, Projects: production sentence | the sign before the name; the sentence on the product's Setup tab |
| Figures, Projects: hygiene findings | the row's hover; the findings on the product's Setup tab |
| Figures, Projects: Issues left | At work and Queued |
| Figures, Projects: a line opens the repo's setup | the row opens the product; its Setup tab |
| How fast, "How long the work lasts": runs dry in, per project | the row's hover and Setup, "Work lasts" |
| The same: at work, can start, blocked | At work, Queued; can start and cannot yet on the product's page and Work |
| The same: planned rows | the product's open plans |
| The same: dated checks | Work, cannot start yet, "A date" |
| The same: shipped in 24 h against the mean day | Shipped, by the hour |

## Where the page differs from the drawing

- Hours: the column takes less width, the axis names its first hour and "now", and no rule marks midnight (the shared
  `MiniBars` time axis).
- Search, Only and Order stand on the page's tool row with basalt's controls, not on the head line; at 390 the two picks
  are one "Filters" button.
- The sign's words stand under the name from 1200 px, where the drawing puts them beside it.
- Rows are 36 px, not 40: there are more products than the drawing's 22.
- The shipped total of the head counts the work repos too, as the list behind the number does.
- Yours figures are ink: blue is a status tone, which app code takes from a status part alone.

## Pass criteria

1. Each figure equals the product's page.
2. All products answer in under 200 ms.
3. At 390 nothing scrolls sideways.
4. No work repo's name is on the page.

## Shot rounds

- 2026-12-30 seeded: detect 20 (P0 0, P1 8); reviewer: 5 P1 on the round before, strip shades, sign words and the 24 hours named since. The cuts left are one-line names; a name's target is its whole row, the plan marks are the shared strip
- 2026-12-31 review-2: detect P0 0, P1 3, P2 0, P3 0 (the name links, whose target is their row). Reviewer on the round before: 5 P1; the key is one line and no longer moves the rows, the counts under a name are whole at 390; the sign stays a dot with no word below 1200 px, and a read still on its way shows blank
