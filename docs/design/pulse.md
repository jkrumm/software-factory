# Pulse

The owner opens the home screen to see what is done, where each product stands and what is next for him. It is a
condensed view he keeps open on a landscape tablet, and the desk screen at 1800 by 1200.

- Surface: `/`, the Console's home. Three compositions by window class: desk (1200 px up), tablet (840 to 1199) and phone.
- Row: one plan on the roadmap (`roadmap.md`); one product on the board (`board.md`); one act or hold in "Waits on you"; one Report or collection in "To read"; one shipped plan row in Done.
- Measures: the headline's four figures (shipped in 24 h and the planned part, what waits on him, days of planned supply,
  the limit); per product the plan strip, the horizon and the week's ships; the engine's pace, limit, host and logins.
- Reference: the horizon target, the plan total, the median hour.

| Region | Desk | Tablet | Phone |
|-|-|-|-|
| Headline, each part a link | one line | one line | wraps |
| Counts | one line under the headline | one line | wraps |
| Roadmap | top of the left column, the axis in full | under Waits on you and To read, every other axis label | under To read, no axis |
| Board | six columns, the wait in two lines; a row opens in place | five columns, the wait under them, the next row where nothing waits; a row opens a peek | names and health words; a row opens Work |
| Waits on you, To read | right column, beside the roadmap | above the roadmap, side by side | above the roadmap, stacked |
| To plan | right column | right column | left out |
| Done | under the board, one column | under the board, two columns | left out |
| Engine | beside Done | left out | left out |
| Planned ships by day | last in the right column | left out | left out |

The week grid is where the week went, not an answer: it stands last, and with many products its lower rows are under the
first screen. The desk shows every answer without scrolling; the tablet's page stays within 1.6 viewports at 1180 by 820 (the two lists above the roadmap add a row; the plan row cs-pulse-clean takes the board and Done out and restores 1.25). The team's lines are on the Factory page, not here. To plan shows three products, Waits on you five lines and To read five, so the right column holds the screen.

Refresh: "Waits on you" follows the live stream and "To read" the artifact lists, as does the headline with the pulse query; the shipped count is read when the screen opens and on focus; the board
and To plan refetch at most once a minute; Done every 5 minutes. The shell's stale line names a block whose data is older
than its interval. The page writes nothing, posts no visit mark and reads no marker but the shipped count of `GET /v1/since`, which moves none.

States: every block holds its frame while it reads and says its own failure; a failed pulse read also says so under the
title. The Pulse lists no Issues but Done's, and has no page filters: an old `?show=`, `?state=`, `?project=` or
`?origin=` address on `/` redirects to Work.

Pass criteria: the headline, every product's health and what is next for him read without hover or scroll at 1800 by
1200 and at 1180 by 820; no element ends past the viewport at 390, 1180 or 1800.

## Fixed content

- The week grid shows by product and day the planned ships each board row also draws in its 7 days column: the row asks
  for both (wv-desk-extras), the column beside the row's own figures, the grid to compare days across products.
