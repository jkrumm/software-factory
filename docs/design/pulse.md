# Plan lists

The "Plans" fold of "How fast" (`fast.md`) holds the paused line, Building, Done and
Later. The page the Pulse was is gone (`/pulse` leads to `/results/fast`); these lists keep their rules until the product
pages hold them.

A paused product is one neutral line over the lists (`<Alert>`), in the server's words: since when, by whom, that only
security fixes start there, and how many Issues wait. No paused product: nothing.

Later's question is what waits and when it could start: Plan, Group, Rows and When are its columns. About and Release
stand in the row's side panel where the column has no room.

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

