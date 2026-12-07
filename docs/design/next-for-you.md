# Pulse: the three lists

The owner, on the home screen: what do I act on next, which product do I plan, and what is written for me to read?

- Surface: three short cards beside the board on `/` from a wide page, under it below that (until the Pulse is composed
  anew). Each answers one question, so they stay three.
- Rows: one act or hold (`GET /v1/needs`, `next`), one product to plan (`GET /v1/roadmap`, `toPlan`), one Report or
  collection (`GET /v1/open-for-you`).
- Measures: what an act holds (plan rows, Issues), its age, its default's date; a product's days of supply; pages read and
  comments answered. No figure adds across rows.
- Form: a card frame (`Card`, `CardBand`, `CardPhase`, `Inset`) with a list; `RowList` has no icon and no chip, which the
  first list needs, and the three share one frame. `Badge` for what is held, `CopyButton` for the planning line.
- Actions: a line opens its item in the peek (an item that waits, a Report) or its page (a collection, a paused Issue,
  the switches on Needs you). The Console starts no planning session.

States: each card holds its height while it reads, says a failed read with a retry, and says why it is empty. No marker is
read or moved.

Pass criteria: the first line of each list reads without hover; warn appears only on what waits on his act; nothing ends
past the viewport at 390, 1180 or 1800.
