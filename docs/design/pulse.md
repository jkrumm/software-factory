# Pulse

The owner opens the home screen to see whether the factory runs well and what to do if it does not: find stuck work,
explain the limit, judge whether to plan, pick what to change.

- Surface: `/`, the Console's home. Desk at 1800 by 1200 (every answer without scrolling), rows of equal cards that
  take their columns from the page's width, one screen of sentences at 390.
- Row: one open Issue in the work bar and the oldest waits; one reading per hour or day in the time chart.
- Measures: Issues by Pulse state (they add up to the open Issues), hours of runway, shipped per day (additive), peak and
  average of a count per bucket (not additive), CPU and memory shares.
- Reference: the median hour for the flow line, the 7 days before for shipped, filed per day beside shipped per day.

Order of the answers: what needs him (only when something waits), the flow line with its exceptions, one bar of all open
work with a line per state, the three oldest waits and holds, the likely limit with its figures and what would help, the
runway, what shipped, the subscriptions, the machines, then one time chart whose series the counted tabs choose.

Form: `Meter` parts for the work (the lines under it are the links until a part takes one), `RowList` for the oldest
waits, the kit `StatCard` with `Sparkline` and `MiniBars` for runway and shipped, hand-built card frames with bare
`Meter`s for the limit and the capacity, `ChartCard` with `TimeChart` and `Bars` for the time chart. On the phone each
answer is a card with a sentence and at most one mark, and a tap opens its card in a `Sheet`.

States: every card keeps its slots while it reads; a figure nobody counted is a dash with its reason; an estate with
nothing in flight is one empty state. The night's digest and the running endeavours show above the bar on the first visit
between 05:00 and noon, for half an hour.

Done since 07:00 yesterday sits above the time chart: the totals shipped, dropped and failed, eight planned
completions as rows under their product (the products take turns, each with its newest), and the upkeep as one line with its classes. Its window is the server's
(`GET /v1/done`), fixed rather than a visit, read every 5 minutes; the title's hover says where it starts. Its
completions flow into two columns where the block is wide, and at 390 it keeps its rows rather than folding to a sentence.

The Pulse lists no Issues but the planned completions of that block, and has no page filters: a state's line, an exception and an oldest-wait row open Work
filtered, and an old `?show=`, `?state=`, `?project=` or `?origin=` address on `/` redirects there.
