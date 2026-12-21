# Pulse: Needs you

The owner, on the home screen: what needs me now?

- Surface: one short card, Needs you, under the runway table in the right column at the desk, under the status strip on the
  tablet and the phone (`pulse.md`). The name is the nav item's.
- Rows: one act (`GET /v1/needs`, `next`): an Errand, a Decision, a review, a gate or a comment, and a planning line for a
  product that runs dry or lacks a plan. A line has a dot, its title and its age. No figure adds across rows.
- Form: a card frame (`Card`, `CardBand`, `CardPhase`, `Inset`) with a list of single lines, a title that truncates and never a
  second line of words. The dot is lit for an act that waits on him, quiet for a planning line.
- Room: five lines on the phone, four at the desk and three on the tablet, then "N more on Needs you": what is his and not on
  the card (Needs you's count less the lit lines), so the card adds up to the nav badge; a short card gives up the planning
  line before an act of his. Under it, how many Issues are held behind his items (the runway read's `behindYou`).
- Order: the read's own, the line that holds the most first.
- Actions: a line opens its item on Needs you. His switches (a drain, a plan pause, a paused Issue) are not listed. The
  Pulse writes nothing: it posts no visit mark.

What is new to read is Reading's list, not the Pulse's: the To read card and the counts line left the page on 2026-12-21.

States: `make shot` draws the empty, loading and error states of the card (its query runs through `shotState`). It holds its
height while it reads, says a failed read with a retry, and says why it is empty.

Pass criteria: the first line of the list reads without hover; nothing ends past the viewport at 390, 1180 or 1800.
