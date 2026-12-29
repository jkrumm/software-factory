# Runway and plan lists

Folds of "How fast" (`fast.md`): "How long the work lasts" holds the runway, "Plans" the paused line, Building, Done and
Later. The page the Pulse was is gone (`/pulse` leads to `/results/fast`); these lists keep their rules until the product
pages hold them.

A paused product is one neutral line over the lists (`<Alert>`), in the server's words: since when, by whom, that only
security fixes start there, and how many Issues wait. No paused product: nothing.

Later's question is what waits and when it could start: Plan, Group, Rows and When are its columns. About and Release
stand in the row's side panel where the column has no room.

## Runway

A `DataPanel` whose strip holds four figures, each the pulse read's own so the strip and the rows never name two numbers
for one fact:

- **Runs dry in**: all filed work together, at every lead's pace, the low end of its range; its verdict (Supplied, or
  Under a day). Dated checks and what waits on him are not in it.
- **Leads at work**: Issues a lead works on now, the watch left out, against the 24 h mean, with the last 24 hours as a line.
- **Shipped in 24 h**: against the mean of the full days before today, with 14 days as a line. It shows the base on its
  own line and no delta: beside a figure of three digits a delta of any form is cut in a quarter of a narrow card.
- **Queued**: ready and blocked Issues, with how many are free to start.

Under it a `DataTable` with every project that has work filed, the soonest dry first, none cut: the project (a link to its
page), Runs dry in as a meter of the low end of its range against one day (warn under a day: the one to plan next), Running, Ready and Blocked as plain counts under their own headers (Blocked, mostly zero, moves to the row's details on a
narrow card; the half-width card at 1800 keeps it, which is why the headers carry no kind icon), and Planned, the rows
of an active plan not filed yet (`planned` of `GET /v1/plan-roadmap`; a paused or drained plan's rows are in none).
A project with rows planned and none filed is no row: its plan files them. The footer holds two facts: the projects with no
work filed, and the dated checks, on a date (in no figure). An Issue in the watch has shipped: it is not filed work and carries no lead's
minutes.

## Building

A `DataTable` of the plans a lead builds (state Building) and the ones waiting for him, in his order: the plan
(name over product), Shipped as the plan's count ("N of M shipped"), Stands (Building, or Waiting for you in the warn hue), when
it ends as the read says it ("about 3 January", or what makes it unknown), and the rows at work now. The state is the `now` of the read
(docs/language.md "Phase"). A plan with no `name:` shows its title when short, else the title's first clause, else its
folder. The footer counts the rows at work and the plans he paused, which are on neither table.

A group of plans (an initiative, docs/plan.md "An initiative") is one line in the table its state belongs to, here and on
Done, and its plans stand nowhere else on the page: its name over the number of its plans, Shipped as the count of its steps (build rows,
finished plans included), and the state the server derives from its plans. A later group has no line, so its
plans stand as themselves. The footers still count plans.

## Done

A `DataTable` of the plans that are not being built: first the plans whose last row closed in the last 14 days (a joined
Issue counts in what shipped, never in the date), the latest first (`recent` of `GET /v1/plan-roadmap`; Over), then the open
ones by their nearest date (Proving until the measurements' date, or Waiting with what for: another plan, a release, a pull
request, a date, a held row). A row's product stands under its name, and a long name wraps, so Shipped is whole on a phone. Every row shows; the card scrolls nothing. The footer counts the finished plans and the ones
still open. A plan stays open while a row is held, also one held for a paused product.

## The plan panel

A row of Building or Done opens the plan beside the page (the table's detail door, `detailById`), the page staying live
under it: the outcome, the rows as one parts meter (done, at work, queued, cannot yet) with its key, the facts (product,
standing, build rows, the end or proof date, the projects it builds), the rows shipped per day over 14 days, the chunks
with their progress, the dates and gates ahead, and a link to every row of the plan. A finished plan shows when it finished
and the Issues it shipped, then at most three pictures of its changes, the newest ship first, each with its Issue's title as
the link (no picture, nothing there). A group's line opens its plans, each with its state and steps and a link to its rows; once the
group is over it opens one card: the verdict over all of them, only the plans that are missed, unclear or leave something
for him, and the others counted. An over group leaves the page 14 days after its last close.

