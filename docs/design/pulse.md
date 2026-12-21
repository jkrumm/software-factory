# Pulse

The owner opens the home screen to see, in one look, whether the factory has work, what it did, what is being built and what
needs him. It is a condensed view he keeps open on a landscape tablet and the desk screen at 1800 by 1200.

- Surface: `/`, the Console's home. Three compositions by window class: desk (1200 px up), tablet (840 to 1199) and phone.
  The team's lines and the machines are on the Factory page, not here.
- Question: does the factory have work, and if not, what do I plan next?
- Answer at rest: the runway figure with its verdict (Supplied, or Under a day), and the alert that says what to plan.
- Rows: a bucket of time (the activity chart); a project with work queued (the runway table); a plan a lead builds (What
  I'm building); one act or hold of his (Needs you).
- Measures: the runway in hours or days, leads at work, Issues shipped (24 h, per bucket, per day), Issues queued to start
  and not started; build rows done of all per plan.
- Reference: one day of queued work, under which a project or the whole factory is the one to plan next; the mean of the
  full days before today for what shipped; the 24 h mean for leads at work.

| Region | Desk | Tablet | Phone |
|-|-|-|-|
| Plan more (only while the work lasts under a day) | full width, on top | full width, on top | on top |
| Status strip: Runway, Leads at work, Shipped in 24 h, Up next | one row of four | one row of four | two by two |
| Activity: shipped bars (right axis), leads at work and not started (left axis); 24 h in 20 min, 7 d by the hour, 30 d in 3 h | left column (7 of 12), 384 px tall | full width, under Needs you | full width, last |
| What I'm building (Show Building or All; View Plans or Timeline) | left column, under Activity | full width, under Activity | full width, under the runway |
| Runway by project: project, lasts against one day, queued as running, ready and blocked parts | right column (5 of 12), on top | full width, last | full width, under Needs you |
| Needs you: his acts, four lines, and the Issues held behind them | right column, under the runway | full width, under the strip | full width, under the strip |

## The page bar

One action, **Where we stand**: it opens the view of that title the factory files for the owner, the long form of What I'm
building (the proof dates and the outcomes in full). It is the newest live artifact of format `view` with that title, found in
the artifact list the Console already keeps current. Until it is filed, and while the list is pending or failed, the bar holds no
action and nothing stands in for it.

## Plan more

The one act the page asks of him. While the queued work of the whole factory lasts under a day, an accent alert names when
the queue runs dry, the products with nothing queued that shipped most in 7 days (three named, then how many more), and how a
plan is started (`/plan` with the product's name in a Claude Code session). The Console starts no session: the words are the
act. With a day or more of work the alert is gone and the strip's Runway says Supplied.

## Status strip

Four cells of one `StatGroup` strip, every figure against its base, each the pulse read's own so the strip, the table and the
chart never name two numbers for one fact:

- **Runway**: all together as a range, its verdict (Supplied, or Under a day) and the day it runs out. Dated checks
  and what waits on him are not in it.
- **Leads at work**: Issues a lead works on now, the watch included, against the 24 h mean, with the last 24 hours as a line.
- **Shipped in 24 h**: against the mean of the full days before today, with 14 days as a line.
- **Up next**: ready and blocked Issues (the chart's Not started also holds dated and held ones, so the two never share a name), Empty in the warn tone at zero. What waits for a date is the runway table's footer fact, said there alone.

## Activity

One `ChartCard` with a `CartesianChart` on two axes: the bars are what shipped per bucket (right axis, the quiet ink), the
lines are leads at work (the first series color, strong) and Issues not started (the fourth), each the bucket's average (left
axis). The window is the card's own control, kept in the address: 24 hours in 20 minutes, 7 days by the hour (default), 30
days in 3 hours (`GET /v1/flow/trend`, whose buckets carry `shipped`). The figure is what shipped in the window. When the
not-started line sits at zero while the bars stay high, the factory is out of planned work.

## What I'm building

One line per plan under the product it builds: name over outcome, the build rows done, the phase and the end. Show
**Building** (default) keeps the plans a lead still builds; **All** adds the ones that prove until a date and the ones he paused.
The line under the plans names what Show Building leaves out and how many plans finished in 14 days. The Timeline view draws
the same plans on a time axis.

## Runway by project

A `DataTable` in a `DataPanel`, one row per project with work queued, the shortest first: the project (a link to its page),
Lasts as a meter of the low end of its range against one day (warn under a day: the one to plan next), and Work as one parts
meter of running, ready and blocked, keyed by the panel's legend with each part's total. What a project shipped is not a column: at the card's width the column plan drops a
third measure, and the activity chart and the strip already say what shipped. The footer holds two facts: how many projects
have no work queued, and how many Issues wait for a date (in no figure). An Issue in the watch has
shipped: it is not queued work and carries no lead's minutes.

## Needs you

His acts (Errands, Decisions, reviews, gates and comments) and a planning line for a product that runs dry, the one that holds
the most first, four at the desk, then how many more and how many Issues are held behind them. A drain, a plan pause and a
paused Issue are his switches and are not listed. A line opens its card on Needs you. The name is the nav item's, so the
page says one word for one thing.

Gone from this screen: the headline sentence (its figures are the strip), the counts line and To read (Reading lists what is
new to read; the nav carries it).

Refresh: Needs you follows the live stream; the strip, the alert and the runway table follow the pulse query; the activity
chart and the strip's line read the flow trend; the plans read the plan roadmap. The page writes nothing and reads no marker.

States: every block holds its frame while it reads and says its own failure; a failed pulse read also says so under the title.
The Pulse lists no Issues and has no page filters: an old `?show=`, `?state=`, `?project=` or `?origin=` address on `/`
redirects to Work.

Pass criteria: the alert, the strip, the activity chart and the runway table read without scroll at 1800 by 1200; no element
ends past the viewport at 390, 1280 or 1800.

## Shot rounds

- 2026-12-21 seeded: detect 50 (P0 0, P1 5, all on /work, none on the Pulse); reviewer 3 rounds (P1 3, 2, 1; the last, a colour-only queue bar, fixed with the panel's legend)
