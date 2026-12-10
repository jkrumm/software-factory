# Pulse: the roadmap

The owner opens the home screen to see where each plan stands in time: what shipped lately, what is being built, what is
ahead, and what waits on him. The roadmap is a Gantt of the plans, one row each, with the chunks of a plan one level down.

- Surface: one card on `/`, the first of the left column (`pulse.md`), the plans grouped by product.
- Row: one plan with an open row (`GET /v1/plan-roadmap`). A plan whose open rows all wait on a date is no row: the card
  ends in one line that counts them and names the date of the next read.
- Measures: plan rows done of all (additive; a row whose Issue closed without shipping is in none); rows shipped per UTC
  day (additive); the estimate, the days of the remaining critical path (not additive; unknown for a paused plan, a held
  row or an owner gate with no default date).
- Dimensions: the product (the group), the plan, its chunk (the plan.md name of a group of row-key segments, else the
  second segment of the key). Time step: a day, UTC. Reference: today, and the plan total.
- Relationship: a gate or a read holds a row, which holds the plan; the state word is the plan's, the first that fits.

Columns at the desk: Plan (caret, the title as a link to the project's Plan tab, on up to three lines) · Rows done (a bar and `done/total`) · the
axis · State (a word; paused and waits on you are warn, the only two that are his).

The axis runs from 9 days before today to 13 days after, a column for each UTC day, today a line. Before today a bar for
each day on which the plan shipped, scaled by the closes on one scale for the whole card (a lone close is raised to 15
percent of the busiest day so that it is seen). From today a dashed line as long as the estimate, cut at the last day. An
amber diamond for an owner gate at the date its default is taken, an open circle for a read that waits for its date. A gate
or read with no date on the axis is a count (`+2`) in a gutter right of the axis, so no line crosses it, whole in its
tooltip. Every gate, read and the
estimate has a tooltip with its row's title and its date; a chunk's tooltip says its rows done of all.

Form: a card frame (`Card`, `CardBand`, `CardPhase`, `Inset`), `Progress` for the bars, `MiniBars` for the shipped
days, `Collapsible` for the chunks, `Tooltip` on a `Pressable` for every mark. The grid lines and the ticks are
`chartLabels.axis`; the marks are placed from state through a custom property (`--at`), in the series colours (the
gates amber, `console.s4`; the reads and the estimate blue, `console.s1`). The card's hand-built frame (`roadmap.tsx`)
is its one seam, recorded in `.basalt/record.txt`; the marks need no waiver.

Marks of one kind closer than about a day and a half are one, with their number. A plan with no days ahead to draw (no estimate, or none
left) has a dash after today, whose tooltip says which; a short estimate keeps 12 px of line. Today is a line in the ink, not a hue. The axis labels the ticks that fit it (`chartLabels.axis` with the track's `share` of the card).

Widths: from the regular container the axis stands in the row and the State column is as wide as its longest word, the rest
going to the name, the bar and the axis. On the tablet a row is one 24 px line and a long name is cut (whole on hover). Below
the regular container a row is its name and state on one line and its bar under them. A plan opens its chunks at every width.

States: the frame holds while it reads; a failed read says so with a retry; no plan with an open row and none waiting on a
date is "No plan has an open row". The card reads no visit marker and writes nothing; it reads again at most once a minute.

Pass criteria: every plan with an open row is a row; the state word, the rows done and the way ahead read without hover at
1800 by 1200 and 1180 by 820; a plan opens its chunks; no element ends past the viewport at 390, 1180 or 1800.
