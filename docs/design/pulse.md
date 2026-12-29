# Pulse

The owner opens the Pulse to see, in one look, whether the factory has work, what it did, what is being built and what
needs him. It is a condensed view he keeps open on a landscape tablet and the desk screen at 1800 by 1200.

- Surface: `/pulse`, the Console's home until the Overview took `/` (`docs/design/overview.md`); it is a view of Results until its parts have moved. Three compositions by window class: desk (1200 px up), tablet (840 to 1199) and phone.
  The team's lines and the machines are on the Figures page, not here.
- Question: does the factory have work, and if not, what do I plan next?
- Answer at rest: the runway's Runs dry in figure with its verdict (Supplied, or Under a day), and Not started in Activity over time.
- Rows: a bucket of time (Activity); a project with work filed (Runway); a plan a lead builds (Building); a plan built or
  finished (Done); a plan waiting in git (Later); one act or hold of his (Needs you).
- Measures: the runway in hours or days, leads at work, Issues shipped (24 h, per bucket, per day), Issues not started; build
  rows done of all per plan.
- Reference: one day of filed work, under which a project or the whole factory is the one to plan next; the mean of the
  full days before today for what shipped; the 24 h mean for leads at work.

Five blocks with one word each: **Activity**, **Runway**, **Building**, **Done**, **Later**, and Needs you beside them.

| Region | Desk | Tablet | Phone |
|-|-|-|-|
| Activity: shipped bars and leads at work (left axis, Issues), Not started (right axis); 24 h by the hour, 7 d in 3 h, 30 d by the day | left column (6 of 12), 448 px tall | under the runway | under the runway |
| Building: one row per plan a lead builds | left, under Activity | under Activity | under Activity |
| Done: plans finished in 14 days, then those built or set for a date | left, under Building | under Building | under Building |
| Later: plans written and waiting in git, each initiative's in its order, then by product; not drawn when there is none | left, under Done | last | last |
| Runway: four figures over one row per project with work | right column (6 of 12), on top | under Needs you | under Needs you |
| Needs you: his acts, four lines, and the Issues held behind them | right, under the runway | first | first |

The page bar holds the title only: no action and no control. The one control on the page is Activity's window.

A paused product is one neutral line over the blocks (`<Alert>`), in the server's words: since when, by whom, that only
security fixes start there, and how many Issues wait. No paused product: nothing.

Later's question is what waits and when it could start: Plan, Group, Rows and When are its columns. About and Release
stand in the row's side panel where the half column has no room, as do the outcome on the phone, where the group stands under the name, and Rows on a narrow card.

## Activity

One `ChartCard` with a `CartesianChart` on two axes. The left axis counts Issues: the bars are what shipped per bucket
(the quiet ink at half strength, the ground the lines read against), the line is leads at work, the bucket's average (series
slot 1). The right axis is Not started (slot 4): the filed Issues no lead has taken yet, a project drained now left out, the
bucket's average (`startable` of `GET /v1/flow/trend`). A planning session lifts it; how fast it falls back is how fast the
leads work it off. The window is the card's own control, kept in the address: 24 hours by the hour, 7 days in 3 hours
(default), 30 days by the day, so a window draws 24 to 56 bars. The figure is what shipped in the window and the mean per
bucket. There is no alert above the page: Not started and the runway say when work runs low, and Needs you carries a
product that runs dry.

## Runway

A `DataPanel` whose strip holds four figures, each the pulse read's own so the strip and the rows never name two numbers
for one fact:

- **Runs dry in**: all filed work together, at every lead's pace, the low end of its range; its verdict (Supplied, or
  Under a day). Dated checks and what waits on him are not in it.
- **Leads at work**: Issues a lead works on now, the watch included, against the 24 h mean, with the last 24 hours as a line.
- **Shipped in 24 h**: against the mean of the full days before today, with 14 days as a line. It shows the base on its
  own line and no delta: beside a figure of three digits a delta of any form is cut in a quarter of a narrow card.
- **Not started**: ready and blocked Issues, with how many are free to start.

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
it ends as the read says it ("about 3 January", or what makes it unknown), and the rows in work now. The state is the `now` of the read
(docs/language.md "Phase"). A plan with no `name:` shows its title when short, else the title's first clause, else its
folder. The footer counts the rows in work and the plans he paused, which are on neither table.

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
under it: the outcome, the rows as one parts meter (done, in work, not started, held) with its key, the facts (product,
standing, build rows, the end or proof date, the projects it builds), the rows shipped per day over 14 days, the chunks
with their progress, the dates and gates ahead, and a link to every row of the plan. A finished plan shows when it finished
and the Issues it shipped, then at most three pictures of its changes, the newest ship first, each with its Issue's title as
the link (no picture, nothing there). A group's line opens its plans, each with its state and steps and a link to its rows; once the
group is over it opens one card: the verdict over all of them, only the plans that are missed, unclear or leave something
for him, and the others counted. An over group leaves the page 14 days after its last close.

## Needs you

The card is described in `docs/design/next-for-you.md`.

Refresh: Needs you follows the live stream; the runway follows the pulse query; Activity and the leads line read
the flow trend; Building, Done and Later read the plan roadmap. The page writes nothing and reads no marker.

States: every block holds its frame while it reads and says its own failure; a failed pulse read also says so under the title.
The Pulse lists no Issues and has no page filters.

Pass criteria: Activity and the runway read without scroll at 1800 by 1200; no element ends past the viewport at
390, 1280 or 1800; every project with work is a row of the runway.
