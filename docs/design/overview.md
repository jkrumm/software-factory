# Overview

The first screen of the Console. The owner opens it to see in one look what holds the factory back, what came out, what is at
work and what is next. The names and the look of all rooms are in `apps/console/DESIGN.md` "The Overview and its rooms".

- Surface: `/`, called "Factory" in the rail (key O). Two columns from 1200 px up; one below.
- Question: is the factory moving, and what holds it back?
- Answer at rest: the largest words. With a limit "Held back by the merge line" over one line of proof; while no limit is named,
  what shipped since this hour yesterday and how many are at work.
- Rooms on the top edge: Overview and Subscriptions; each later one joins with its row (`lib/rooms.ts`).
- Rows: a bucket of time (Clock); a machine or GitHub (Loads); one act of his (Yours).
- Measures: changes queued, at work and shipped, in the words of `GET /v1/now` (`NOW_WORDS`); load against its limit.
- Products: who shipped on which hour, one row each, under the clock; what is at work and queued for each, and how long it lasts.
- Reference: the limit of each meter, a tick on its track; for At work its average over the window; for every figure the clock under it.

| Region | Desk | 800 wide | Phone |
|-|-|-|-|
| Rooms: the names from `lib/rooms.ts`, this one's sentence under them, and when the page was read | top | top | top |
| Sentence | left, 8 of 12 | 1 | 1 |
| Counts: Queued (can start, cannot yet), At work (and proving, and the window's average), Shipped in the window | right, on top | 2 | 3 |
| Slots: Look at, Yours, Settled without you, Went wrong, Ask | right, under the counts, in this order | Yours and Look at 3, the rest last | Yours and Look at 2, the rest last |
| Loads: one line with a small meter each for the mini, the MacBook, the VPS and GitHub's reads of the hour | left | 4 | 4 |
| Clock: shipped per bucket as grey bars, agents at work, what is queued, each on its own scale | left | 5 | 5 |
| Products: one row each on the clock's columns | under the clock | 6 | 6, without bars and "Lasts" |

An empty slot is not drawn. Today Yours is filled, with the first five matters of `GET /v1/yours`, their
minutes and how many more stand on its page.

**Products.** A list of links with fixed column widths, not a `DataTable`: the name column is the clock's axis gutter and
the figure columns are the room the clock leaves at its right, so a row's bars stand in the clock's own columns. All bars share
one scale, said over them. "Lasts" is an outline of a pixel an hour up to 48 hours, then the figure alone. Highest shipped in
the window first; at most 16 rows, the rest and those with nothing at work and nothing shipped fold into one line that opens
in place. The work repos are one row, "Other work", so every column adds up to the head. A product's own limit stands where it
differs from the headline, under the name on a narrow page. With four products or fewer every one has its row and its open
plans under it. A row opens `/projects/<name>` of its first repo. An hour pointed at in the clock or a row is one focus.

**Window and hour.** Day by the hour, 7 days by 3 hours, 30 days by the day (`?window=`), in the page bar because it governs
Shipped and the clock. A bucket opened on the clock stands in the address (`?at=2026-12-26T09:00Z`) and its three figures
in the line under the clock; a link to an hour the window does not hold says so.

**Fresh.** The page follows the change stream: a change is on screen within 5 seconds, a burst is one read, and without
changes it reads once a minute. The top right says by which way it reads and when it last did. Figures change in place.

**Old and missing.** Every figure carries the time of its reading. After two and a half minutes without a new one it turns grey
with "read 14:10"; one that was never read is a dash with "not read". The clock ends where its reading ended and the rest is
hatched, "not known". Each part grows old on its own. Nothing here turns a missing figure into zero.

**Color.** Grey is normal. No series has a color but the band's kinds, and no legend stands where the axis names the series. Amber is kept for a
limit beside an act that helps; no such act is on the page yet, so nothing is amber.

**The band.** Under the bars, what held each hour back (`GET /v1/limits`, `lib/band.ts`): neighbouring hours of one kind are
one stretch with its word, a corrected hour takes the correction, a longer bucket takes the kind of most of its hours and says
the share. An hour with no verdict is hatched: "not judged yet", "unknown" or "no record". The kind that holds it now is
strong, the others quiet; these hues live here and in the limit's room only. A click opens the stored proof beside the clock.
A repo's places read "places", never "your rule": the stored hour does not say who set them.
The band is absent until one hour has a verdict.
Right of the panes, above the products' figures, "What held it back" lists the five longest causes of the window with their
hours, in the band's colors; an hour with nothing to do held nothing. A phone has no room there and reads the band's words.

**The changes.** Above the bars, each change to the machine as a numbered point (`GET /v1/changes`): green worked, red worse,
grey no effect and taken back, an outline waiting for proof, a hatched one never measured; an order is a small point with no
number on its own line under them. More than nine neighbours become a square with their count, in the tone of the worst
verdict among them. A number opens the panel beside the clock; its page is
`/changes/<id>` (`act-<n>`, `loop-<n>`) and `/changes` lists them all. An order that stands has its Undo on its panel and page, not on the list. On a phone the
numbers are the list "Changed on the machine".

**Later rows.** A product's own page, the card in the rail (with the same band), the limit's room, "Take it back" through
a chat, and what fills the slots.

Pass criteria: at 1800 by 1200 and 1280 by 800 the sentence, the counts and Yours read without a scroll; at 390 the
sentence, Yours and the counts come before the clock; no element ends past the viewport; `tests/e2e/old.e2e.ts` passes.
