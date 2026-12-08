# Pulse: the board

The owner opens the home screen and reads one compact roadmap across every product he runs: which product moves, which is
dry or waits on him, and what it waits behind. He then opens Work for that product, or plans it.

- Surface: one card on `/` (the left column, `pulse.md`), sections by Herdr group, one row per product.
  The desk shows the six columns; the tablet five, with what holds the product under them; below 840 px the board is
  names and health words.
- Row: one product (`GET /v1/roadmap`).
- Measures: plan rows by where they stand (add up to the plan's total); days of supply against the target of 2 (not
  additive); planned and upkeep ships by UTC day over 7 days (additive); health, one word.
- Dimensions: the Herdr group. Time step: a day. Reference: the horizon target and the plan total. Relationship: the
  root wait that holds the most of a product; an open owner gate on a queued Issue is such a root, ending with you.

Columns: Product (name, repos faint) · Health (chip, warn only for paused by you and blocked on you, an InfoHint) · Plan
(one strip of six segments in the order rows move, label done/total) · Horizon (bullet on 0 to 5 days: bands at 1 and 2,
bar the days, brand tick at the target, caret past 5) · 7 days (seven stacked bars, planned in ink under upkeep, on one scale for the whole board, with the totals) ·
What holds it (the root in words, then the next row).

Form: a card frame (`Card`, `CardBand`, `CardPhase`, `Inset`), a stretched link per row, `Badge` and `InfoHint`.
Three marks are drawn in SVG because no part has their shape: an outlined segment, bands behind a bar with a target and an
off-scale caret, two stacked series at sparkline height (the waivers in `board-row.tsx`).

A row opens its second level, never a third: the open rows of the product's plans (the whole title, then state, key and
what each waits on), in flight first, eight per plan and the rest a count, with links to the plan and to Work. At the desk it opens under
the row and the address keeps what is open (`?open=a,b`); on a tablet the same click opens it in the peek
(`?peek=plans/<projects>`). The rows come from the project plan read (`GET /v1/projects/<name>/plan`), which says no
wait of an Issue in flight: such a row names its Issue.

The week grid (`week-grid.tsx`, desk only) is a `Heatmap` of planned ships, product by UTC day, over the products the
board draws; a product's cells sum to the planned count of its row.

Products with no open row are one line per group. The card reads no visit marker and writes nothing.

States: the frame holds while it reads (a skeleton near the loaded height); a failed read says so with a retry; no group
is "No products yet".A figure nobody counted is a dash with its reason.

Pass criteria: the answer (the health words and what holds each product) reads without hover; every strip's widths fill
its track; warn appears on exactly the two words that are his; no element ends past the viewport at 390, 1180 or 1800.
