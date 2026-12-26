# Overview

The first screen of the Console. The owner opens it to see in one look what holds the factory back, what came out, what is at
work and what is next. The names and the look of all rooms are in `apps/console/DESIGN.md` "The Overview and its rooms".

- Surface: `/`, called "Factory" in the rail (key O). Two columns from 1200 px up; one below.
- Question: is the factory moving, and what holds it back?
- Answer at rest: the largest words, built in code (`read/now-head.ts`, the same in `factory read now`), the first that
  fits: after an absence of two hours or more "216 shipped, nothing broke" (or what is broken) with "since 23:10" and under it
  the next clock that runs out today and needs him, amber with its button, else the limit in small; else "Held back by the
  merge line" with one sentence saying what that means and what the factory does about it; "Nothing holds it back. It has no
  work."; "Not known since 23:33". The away words stay 20 minutes or until he opens another place, and never change under a pointer.
- Dates ahead (`read/now-dates.ts`, at most eight, stored facts only): an unused free reset's end, an account's new week, an
  offer's end, GitHub's next hour while its reads are used up, a gate default of his, dated work of today. The clock runs on
  past now for a third of its window with a dashed rule and words per date, those within half an hour sharing one; amber only
  where he is needed. A phone says the next two as text under the clock.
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
in the line under the clock; a link to an hour the window does not hold says so. A click on a bar of Shipped opens its changes instead (`/shipped`,
`docs/design/shipped.md`); Enter and the other panes keep the hour open, which then links to them, as a product's 24 h
figure links to its own.

**Fresh.** The page follows the change stream: a change is on screen within 5 seconds, a burst is one read, and without
changes it reads once a minute. The top right says by which way it reads and when it last did. Figures change in place.

**Old and missing.** Every figure carries the time of its reading. After two and a half minutes without a new one it turns grey
with "read 14:10"; one that was never read is a dash with "not read". The clock ends where its reading ended and the rest is
hatched, "not known". Each part grows old on its own. Nothing here turns a missing figure into zero.

**Color.** Grey is normal. No series has a color, and no legend stands where the axis names the series. Amber is kept for a
limit beside an act that helps; no such act is on the page yet, so nothing on the page itself is amber.

**The card in the rail** (`components/overview/card.tsx`) stands above the places on every page and is one link to `/`. It says
"Factory", what holds it back, the last 24 hours by the hour over a band (grey until the hours carry their limit), then shipped,
at work and queued, from the same `GET /v1/now` as the page. It always counts the last day, whatever window the page shows,
and says so ("shipped, 24 h"). It is grey while the factory handles it; amber when an act of his
helps (the limit is his own rule, or an account lost its login); red with "2 broken: argo, vps" beside the limit while a product
has an open incident (`GET /v1/pulse`, until the faults have their own read; an old one stays red until a newer read). When
the last refresh of one of the card's reads failed, or a reading is old, and nothing red or amber is to be said, the collapsed rail shows a question mark and the
phone a labelled dot: what was not read is never shown as calm. It speaks of the subscriptions only while
`pool.speaks`, and of a lost login also where no forecast was read. An old reading turns grey with "read 14:10". The collapsed rail keeps an icon with its dot that opens the card, its shape naming the state (a pulse, a hand, a warning, a
question mark);
under 840 px the card is behind More and the first place carries a dot with a label while amber, red or unread.

**Later rows.** A product's own page, the limit band and the marks on it, and what fills the slots.

Pass criteria: at 1800 by 1200 and 1280 by 800 the sentence, the counts and Yours read without a scroll; at 390 the
sentence, Yours and the counts come before the clock; no element ends past the viewport; `tests/e2e/old.e2e.ts` passes.
