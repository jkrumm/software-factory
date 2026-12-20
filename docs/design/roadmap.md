# Pulse: the roadmap

The owner opens the home screen to see where each plan stands in time: what shipped lately, what is being built, what is
ahead, and what waits on him. The roadmap is a Gantt of the plans, one row each, with the chunks of a plan one level down.

- Surface: the card What I'm building on `/`, the first of the left column (`pulse.md`), has two views of the same plans, grouped by product: Plans (one line each) and Timeline, the roadmap this page describes.
- Row: one plan with an open row (`GET /v1/plan-roadmap`), one whose open rows all wait on a date included.
- Measures: plan rows done of all (additive; a row whose Issue closed without shipping is in none); rows shipped per UTC
  day (additive); the estimate, the days of the remaining critical path (not additive; unknown for a paused plan, a held
  row or an owner gate with no default date).
- Dimensions: the product (the group), the plan, its chunk (the plan.md name of a group of row-key segments, else the
  second segment of the key). Time step: a day, UTC. Reference: today, and the plan total.
- Relationship: a gate or a read holds a row, which holds the plan; the phase word is the plan's (Building, Proving until a day,
  Paused by you), the same as the Plans view's. No other state word stands on the screen.

Columns at the desk: Plan (caret, the plan's name as a link to the project's Plan tab, on up to three lines, its outcome in a
tooltip) · Built (a bar and `built/total`) · the axis · Phase (a neutral badge). A chunk line keeps its rows done of all.

The axis runs from 9 days before today to 13 days after, a column for each UTC day, today a line. Before today a bar for
each day on which the plan shipped, scaled by the closes on one scale for the whole card (a lone close is raised to 15
percent of the busiest day so that it is seen). From today a dashed line as long as the estimate, cut at the last day. An
amber diamond for an owner gate at the date its default is taken, an open circle for a read that waits for its date. A gate
or read with no date on the axis is a count (`+2`) in a gutter right of the axis, so no line crosses it, whole in its
tooltip. A legend under the groups keys the five marks (shipped day, estimate, owner gate, dated read, +N) with the shapes the
axis draws. Every gate, read and the
estimate has a tooltip with its row's title and its date; a chunk's tooltip says its rows done of all.

Form: a card frame (`Card`, `CardBand`, `CardPhase`, `Inset`), `Progress` for the bars, `MiniBars` for the shipped
days, `Collapsible` for the chunks, `Tooltip` on a `Pressable` for every mark. The grid lines and the ticks are
`chartLabels.axis`; the marks are placed from state through a custom property (`--at`), in the series colours (the
gates amber, `console.s4`; the reads and the estimate blue, `console.s1`). The card's hand-built frame (`building.tsx`)
is its one seam, recorded in `.basalt/record.txt`; the marks need no waiver.

Marks of one kind closer than about a day and a half are one, with their number. A plan with no days ahead to draw (no estimate, or none
left) has a dash after today, whose tooltip says which; a short estimate keeps 12 px of line. Today is a line in the ink, not a hue. The axis labels the ticks that fit it (`chartLabels.axis` with the track's `share` of the card).

Widths: from the regular container the axis stands in the row beside a Phase column wide enough for "Proving until" and a
day. At the desk the bar stands under the name (the header says "Plan · Built") and the axis takes the other half. On the
tablet a row is one 24 px line of four columns and a long name is cut (whole in its tooltip). Below
the regular container a row is its name and phase on one line and its bar under them, with no axis and so no legend; its bar's figure says "built", as no header does there. A plan opens its chunks at every width.

States: the frame holds while it reads; a failed read says so with a retry; no plan with an open row is "No plan has an open row". The card reads no visit marker and writes nothing; it reads again at most once a minute.

Pass criteria: every plan with an open row is a row; the phase word, the rows built and the way ahead read without hover at
1800 by 1200 and 1180 by 820; a plan opens its chunks; no element ends past the viewport at 390, 1180 or 1800.

## Shot rounds

- 2026-12-20 seeded: detect 100 (P0 0, P1 0); reviewer two rounds: the last one's P1 (phone loading height) fixed, colours left as they are
