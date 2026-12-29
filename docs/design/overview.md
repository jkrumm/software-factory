# Overview

The first screen of the Console. The owner opens it to see in one look what holds the factory back, what came out, what is at
work and what is next. The names and the look of all rooms are in `apps/console/DESIGN.md` "The Overview and its rooms".

- Surface: `/`, called "Factory" in the rail (key O). One column; from 1200 px up his list and Look at stand beside each other.
- Question: is the factory moving, and what holds it back?
- Answer at rest: the largest words, built in code (`read/now-head.ts`, the same in `factory read now`), the first that
  fits: after an absence of two hours or more "216 shipped, nothing is broken" (or what is broken) with "since 23:10" and under it
  the next clock that runs out today and needs him, amber with its button, else the limit in small; else "Limited by the
  merge line" with one sentence saying what that means (what the factory does about it stands in a line of its own); "Nothing holds it back. It has no
  work."; "Not known since 23:33". The away words stay 20 minutes or until he opens a place other than the Overview or `/results/look`, and never change under a pointer.
- Dates ahead (`read/now-dates.ts`, at most eight, stored facts only): an unused free reset's end, an account's new week, an
  offer's end, GitHub's next hour while its reads are used up, a gate default of his, dated work of today. The clock runs on
  past now for a third of its window with a dashed rule per date, those within half an hour sharing one; amber only where he
  is needed. No name stands on the chart, so none lies over a bar: the line under it names the next two dates he would plan
  around (subscriptions, offers, his default, a wait on him), never another wait's end (a dependency bump, an exemption).
- Head and tool row: the shared ones (`apps/console/DESIGN.md` "Head", "Tool row"). What needs him today stands in the facts with its act at the head's right end; "Back to now" is an act there too.
- Rooms behind it, each a view of its place (`lib/views.ts`): Bottleneck (`docs/design/bottleneck.md`), Machines (`machines.md`) and Subscriptions of Limits, Queued (`docs/design/queue.md`) and Flow (`docs/design/flow.md`) of Work, Delivery (`docs/design/delivery.md`) and Impact (`impact.md`) of Results. The Overview has no tabs: its figures lead to them.
- Rows: a bucket of time (Clock); a machine or GitHub (Loads); one act of his (Yours).
- Measures: changes queued, at work and shipped, in the words of `GET /v1/now` (`NOW_WORDS`); load against its limit.
- Products: who shipped on which hour, one row each, under the clock; what is at work and queued for each, and how long it lasts.
- Reference: the limit of each meter, a tick on its track; for that change how long a change usually stays at that station; for every figure the clock under it.

Top to bottom, at every width:

| Region | What it holds |
|-|-|
| Head | the sentence and one line of why |
| Tool row | the rooms from `lib/rooms.ts` (each sentence a tooltip), Window and Beside a chat |
| Broken | a card for each thing that is broken now; nothing while none is |
| Yours and Look at | side by side from 1200 px (two and three fifths), else Yours first |
| The long change and the meters | the one change longest at its station, with its meter and "3 more"; "Nothing is long at its station." otherwise. Beside it the mini, the MacBook, the VPS and GitHub's reads of the hour |
| Belt | what the factory does about the limit (while there is something), then the stations |
| The week | after three days away, and while the clock shows 7 days |
| Clock and products | shipped per bucket, agents at work and what is queued, one row a product under them |
| Went wrong and Ask | what was broken in the last day, then the writing box |

No figure stands twice: the belt is the one place for queued, at work, proving and shipped, the meters have no sentence over
them, and Yours has its count in its head. Look at is filled (`docs/design/look.md`), and Yours is too
(`docs/design/yours.md` "On the Overview").

**Long at its station** (`lib/at-work.ts` `stuckOf`). The line above the belt shows the one change longest at its station
against the usual there: "Long at Building: 49 min, usually 6 min". It does not say "stuck", and the head never leads with
it: time at a station is no sign that nothing moves (an agent may run a measurement of an hour, or land one pull request
after another). "Stuck" needs a read that says nothing moved: no act, no running command and no new line.

**Broken** (`GET /v1/faults`). It answers: what broke, is somebody on it, is it mine. Broken is what somebody cannot
use now (the owner's rule, and the heading's too): a monitor that cannot reach a product, a machine away, GitHub
refusing, a sign-out, the factory standing still. A job's report (drift, a backup), a threshold (a filling disk) and a
regression are not in the list. Under the tool row, on every width, up to
three cards, one per event, never one per alert: what in one sentence, since when, who is on it (a link), when it is looked
at again, then "Nothing for you to do" or the act of his (a link to Yours). More than three: "2 more" opens the rest. No
fault, no place taken. Red is the dot and the word, and the strip's lines from down until the way back, never a surface; a
limit is never a card. "Times" opens a strip under it:
change before, down, seen, repair at work, way back, up, each with its time; hatched where nobody knows, fading to the
right while it lasts. An ended one takes no card here: it is a line of "Went wrong", below the clock, for a day.
The same cards stand on a project's page for what hits it.

Fixed content, from the row: the cards give clock times, not ages; "Went wrong" lists the cards' events again, as the
record of the day.

**Products.** A list of links with fixed column widths, not a `DataTable`: the name column is the clock's axis gutter and
the figure columns are the room the clock leaves at its right, so a row's bars stand in the clock's own columns. All bars share
one scale, said over them. "Lasts" is an outline of a pixel an hour up to 48 hours, then the figure alone. Highest shipped in
the window first; at most 16 rows, the rest and those with nothing at work and nothing shipped fold into one line that opens
in place. The work repos are one row, "Other work", so every column adds up to the head. A product's own limit stands where it
differs from the headline, under the name on a narrow page. With four products or fewer every one has its row and its open
plans under it. A row opens `/projects/<name>` of its first repo. An hour pointed at in the clock or a row is one focus.

**The week.** After an absence of three days or more the head says shipped, plans done and what is broken, and "The week"
stands above the clock; it also opens while the clock shows 7 days. Question: what became of the things he set going?
Answer: one row per undertaking (a group of plans, else a plan), at most twelve by steps built: its name, "36 of 40 steps",
a bar on the days (solid for what was built; an outline with an open right side past now while it runs, never an end date)
and, once over, what he has now. The rest is one row, what is in no plan is "Upkeep" and the work repos are one unnamed row,
so the rows add up to the total over them, which opens the list it counted. A row opens the plan or group beside the page.
A list, not a chart: a chart's label is dropped where it has no room, and the closing line must stand. A phone reads the same
list without bars. All figures come from `undertakings` of `GET /v1/now` (`read/now-week.ts`).

**Window and hour.** Day by the hour, 7 days by 3 hours, 30 days by the day (`?window=`), in the page bar because it governs
Shipped and the clock. A bucket opened on the clock stands in the address (`?at=2026-12-26T09:00Z`) and its three figures
in the line under the clock; a link to an hour the window does not hold says so. A click on a bar of Shipped opens its changes instead (`/results`,
`docs/design/shipped.md`); Enter and the other panes keep the hour open, which then links to them, as a product's 24 h
figure links to its own.

**Fresh.** The page follows the change stream: a change is on screen within 5 seconds, a burst is one read, and without
changes it reads once a minute. The top right says by which way it reads and when it last did. Figures change in place.

**Old and missing.** Every figure carries the time of its reading. After two and a half minutes without a new one it turns grey
with "read 14:10"; one that was never read is a dash with "not read". The clock ends where its reading ended and the rest is
hatched, "not known". Each part grows old on its own, save the agents at work: the head's figure and
the belt count from two reads and turn grey together where either is old. Nothing here turns a missing figure into zero.

**Color.** Grey is normal. No series has a color but the band's kinds, and no legend stands where the axis names the series. Amber is kept for a
limit beside an act that helps, and for a change long at its station (the one mark of a change, `docs/design/clear.md`).

## The belt

Under that line: **Queued**, **Building**, **Checking**, **Reviewing**, **Landing**, **Going live**, **Shipped** in the
window, and **Proving** apart at the end. **Not known** is a last narrow station, absent while empty. Queued is wide: its
number, a mark a change that waits (those that can start first), and each cause with its count ("38 can start", "174
another change"), a link to Work filtered to it.

- One mark per agent (`components/mark.tsx`, basalt-ui's `ChangeMark`): solid ink at work, amber when it takes longer than
  nine of ten or a matter of his holds it. A change that moves a station glides in 200 ms. More than 24 in a station, or 120 queued, is the number and a bar. A mark opens its change.
- The station of the present limit is outlined: the merge line and CI at Landing; memory, accounts, places, the processor and
  the ramp at Queued.
- Pointing at a square says title, product, since when and its state, and lights every mark and row of that change on the
  page. A square opens the change's panel, a station the list filtered to it. One tab stop, the arrows walk the squares. By touch the whole station is the target.
- Head and belt count the agents from one answer (`GET /v1/at-work`); where one of the two answers is old both turn grey. The
  belt stacks as lines in a narrow column.

## The list (`/work/at-work`)

Question: where do the agents stand, and which one stays too long? Behind the belt. Rows: an agent. Columns: what is being
built, product, station, at this station, in all, usually. Grouped by station in the belt's order, the longest at its station
first; a stuck one says "42 min, usually 6 min". Station and product filters stand in the address. Below, closed: Aside
(what waits, with the reason) and Proving with its end. On a phone two lines a row, product, station
and time on the second.

**The card in the rail** (`components/overview/card.tsx`) stands above the places on every page and is one link to `/`. It says
"Factory", what holds it back, the last 24 hours by the hour over a band in the colors of the clock's (grey until an hour has a verdict), then shipped,
at work and queued, from the same reads as the page's head (`GET /v1/now`, and `GET /v1/at-work` for at work). It always counts the last day, whatever window the page shows,
and says so ("shipped, 24 h"). It is grey while the factory handles it; amber when an act of his
helps (the limit is his own rule, or an account lost its login); red with "2 broken: argo, vps" beside the limit while something nobody can use now is broken: the `faults` of `GET /v1/now`,
the figure the Overview heading reads (up to two products by name, more as a count; an old one stays red until a newer read). When
the last refresh of one of the card's reads failed, or a reading is old, and nothing red or amber is to be said, the collapsed rail shows a question mark and the
phone a labelled dot: what was not read is never shown as calm. It speaks of the subscriptions only while
`pool.speaks`, and of a lost login also where no forecast was read. An old reading turns grey with "read 14:10". The collapsed rail keeps an icon with its dot that opens the card, its shape naming the state (a pulse, a hand, a warning, a
question mark);
under 840 px there is no card: the bar's first place carries a dot with a label while amber, red or unread.

**The band.** Under the bars, what held each hour back (`GET /v1/limits`, `lib/band.ts`): neighbouring hours of one kind are
one stretch with its word, a corrected hour takes the correction, a longer bucket takes the kind of most of its hours and says
the share. An hour with no verdict is hatched: "not judged yet", "unknown" or "no record". Each limit has one color, the same in
light and dark; these hues live here and in the limit's room only. A click opens the stored proof beside the clock.
A repo's places read "places", or "your rule" where the owner's cap set them in that hour (the hour's `parts.places.ruled`);
hours judged before that field read "places".
The band is absent until one hour has a verdict.
Right of the panes, above the products' figures, "What held it back" lists the five longest causes of the window with their
hours, in the band's colors; an hour with nothing to do held nothing. A phone has no room there and reads the band's words.

**The changes.** Above the bars, under the one word "Changes" at the left, each change to the machine as a numbered point (`GET /v1/changes`): green worked, red worse,
grey no effect and taken back, an outline waiting for proof, a hatched one never measured (ring and fill differ too: thick ring, thick ring filled, fill alone, dashed ring, hatched); an order is a small point with no
number on its own line under them. Where the plot is narrower than 400 px the orders stand between
the numbers on one line. Points that would overlap, or neighbours of more than nine, become one square with their count, in the tone of the worst
verdict among them. By touch a point is drawn 24 px
in a 44 px target, points stand at least a target apart, so more of them merge, and the orders' line sits a target lower. A number opens the panel beside the clock; its page is
`/results/changes/<id>` (`act-<n>`, `loop-<n>`) and `/results/changes` lists them all. An order that stands has its Undo on its panel and page, not on the list; for a lent place it reads "Stop lending", since the agent on it finishes. On a phone the
numbers are the list "Changed on the machine".

**Later rows.** A product's own page, a product's own page, the marks on the band, the limit's room, "Take it back" through
a chat, and what fills the slots.

Pass criteria: at 1280 by 800 the head, Yours and the belt read without a scroll and a picture is 88 px high; at 390 the
sentence and Yours come first and the belt before the clock; no element ends past the viewport; `tests/e2e/old.e2e.ts` passes.

## A stretch of hours

A drag over the clock (Shift and the arrows, then Enter; by touch a tap) keeps `?from=&to=` in the address, on whole
buckets. The question is then "what went on in these hours". The head, the three counts, the product rows and the column
beside them are of the stretch: `GET /v1/now?from=&to=` counts what shipped in it and takes queued and at work as their means,
said with "about"; the belt and the meters, known only of now, are not drawn; a column (`components/overview/stretch.tsx`) lists what shipped, what broke and what was changed
on the machine, in place of what is of now. The clock stays the window's. Esc, a click beside the
stretch, "Back to now" and Back end it. It is the Overview's alone: a place pressed in the rail opens on now, and Back from there
brings the stretch again.

## Ask about it, and the writing box

- Question: how does he ask about what he sees, without describing it in words?
- `AskAbout` stands beside the sentence, a product's row, a plan's steps, a result and a document's title: a quiet button
  and a menu of other chats. It puts one chip (words, figure, time of the reading) over the box of the chat of the moment
  and sends nothing. At most five chips; a chip leads back to its place.
- The writing box stands last on the page (slot Ask): "For", several lines, a
  picture, a link. It is the new chat's box, so one draft; sending opens the chat.

## Shot rounds

- 2026-12-29 one column, seeded, busy and quiet at 1800, 1280, 800 and 390 in both schemes: `shot detect` no findings;
  basalt-design-reviewer, one round: the split stuck line fixed. Kept: Yours rows of 72 px (a name is never cut, so it has
  two lines), the proof under it cut at one line, "Shipped, 24 h" on two lines at 800. Its queued marks that did not match
  the count were the fixture's two reads.

- 2026-12-28 seeded: detect 80 (P0 0, P1 2); reviewer findings (P1 0)
- 2026-12-27 seeded: detect 10 (P0 0, P1 9); reviewer findings (P1 0)
- 2026-12-27 seeded: detect on the seeded world P0 10, P1 11, none on a part of this change once the chip's radius was fixed; basalt-design-reviewer, three rounds, stop: yes, no P1 open (kept: a product row's button lies over the end of a long name while pointed at)
