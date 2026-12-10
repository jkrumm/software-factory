# Pulse: Waits on you, To read and the counts

The owner, on the home screen: what waits on me, what is new for me to read?

- Surface: one line of counts under the headline of `/`, and two short cards, Waits on you and To read. At the desk they stand in the
  right column beside the roadmap; on the tablet and the phone they stand above it (two columns, then stacked) (`pulse.md`).
- Rows: one act or hold (`GET /v1/needs`, `next`), one Report or collection that is new or revised since he read it (the
  For you rule of Reading, `GET /v1/artifacts` and `/v1/artifacts/collections`).
- Measures: the counts are the pages' own: N to read is the unread rows of Reading's For
  you tab, N Issues shipped since your last visit is the shipped count of `GET /v1/since` (a read that moves no marker), and N
  plans paused is the paused plans of the roadmap, shown only when there are some. What waits on him is not on the line:
  the headline and the nav badge say that figure. The rest stays, since nothing else on the screen says what shipped since
  his last visit, and the headline says neither what is unread nor what is paused. A line has a dot, its title and its age; a
  To read line adds its revision. No figure adds across rows.
- Form: a card frame (`Card`, `CardBand`, `CardPhase`, `Inset`) with a list of single lines, a title that truncates and never a
  second line of words. The dot is lit for an act that waits on him and for a Report to read, quiet for a hold he set himself.
- Room: a card shows five lines on the phone, four at the desk and three on the tablet (the lines of the two carry no
  padding), then "N more". Waits on you counts
  what is his and not on the card (Needs you's count less the lit lines), so the card adds up to the headline; a short card
  gives up holds and the planning line before an act of his.
- Order: the read's own, the line that holds the most first, so a hold can stand above an act; the lit dot marks the act.
- Actions: a Waits on you line opens its item on Needs you (a paused Issue its page, the switches Needs you); a To read line opens the
  Report in the peek (the shell takes the click) or the collection in Reading. A count opens the page it counts. The Console starts
  no planning session and the Pulse writes nothing: it posts no visit mark.

States: `make shot` draws the empty, loading and error states of both cards (their queries run through `shotState`). Each card holds its height while it reads, says a failed read with a retry, and says why it is empty. A count appears when
its read is in, so none shows a zero before it is known. No marker is read or moved.

Pass criteria: the first line of each list reads without hover; nothing ends past the viewport at 390, 1180 or 1800.
