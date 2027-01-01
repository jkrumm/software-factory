# Overview

The first screen of the Console. The owner opens it to see in one look what holds the factory back, what came out, what is at
work and what is next. The names and the look of all rooms are in `apps/console/DESIGN.md` "The Overview and its rooms".

- Surface: `/`, called "Overview" in the rail (key O). One column; from 1200 px up his list and Look at stand beside each other.
- Question: is the factory moving, and what holds it back?
- Head: one line of 56 px: the sentence, beside it "20 at work, usually 18. 172 can start, 37 cannot yet.", the window at the
  right. No tool row. On a phone the figures take a line under the sentence, and "Ask about it" stands under them.
- Answer at rest: the largest words, built in code (`read/now-head.ts`, the same in `factory read now`), the first that
  fits: after an absence of two hours or more "216 shipped, nothing is broken" (or what is broken) with "since 23:10" and beside it
  the next clock that runs out today and needs him, amber with its button, else the limit in small; else "Limited by the
  merge line" (its proof, and what the factory does about it, are on Limits); "Nothing holds it back. It has no work."
  (while a drain of the whole queue holds queued changes: "You stopped new work until 13:31. 242 changes wait." with its
  reason below, on Limits too; a drain of single products alone keeps the idle words and names them); "Not known since 23:33". The away words stay 20 minutes or until he opens a place other than the Overview or `/results`, and never change under a pointer.
- Dates ahead (`read/now-dates.ts`, at most eight, stored facts only): an unused free reset's end, an account's new week, an
  offer's end, the end of a drain of the whole queue, GitHub's next hour while its reads are used up, a gate default of his, dated work of today. The clock ends at
  now and draws no future: one line in its head, "Next: ...", on the title's line from the plot's left edge at a desk, names the next two dates he would plan around (subscriptions,
  offers, his default, a wait on him), never another wait's end (a dependency bump, an exemption), those within half an hour
  as one; amber only where he is needed.
- What needs him today stands beside the sentence with its act at the head's right end; "Back to now" is an act there too.
- Rooms behind it, each a view of its place (`lib/views.ts`): Machines (`machines.md`, the page Limits opens on) and Subscriptions of Limits, Work (`docs/design/work.md`) and Flow (`docs/design/flow.md`) of Work, How fast (`docs/design/fast.md`) and What came out (`results.md`) of Results. The Overview has no tabs: its figures lead to them.
- Rows: a bucket of time (Clock); one act of his (Yours).
- Measures: changes queued, at work and shipped, in the words of `GET /v1/now` (`NOW_WORDS`).
- Products: who shipped on which hour, one row each, under the clock; what is at work and queued for each.
- Reference: for that change how long a change usually stays at that station; for every figure the clock under it.

Top to bottom, at every width:

| Region | What it holds |
|-|-|
| Head | sentence, figures, window |
| Broken | a card for each thing that is broken now; nothing while none is |
| Yours and Look at | side by side from 1200 px (two and three fifths), else Yours first |
| Belt | one well of 64 px, eight cells |
| The week | after three days away, and while the clock shows 7 days |
| Clock and products | on one time axis: factory changed, shipped, held back by, at work, load, queued; one row a product under them |
| Went wrong and Ask | what was broken in the last day, then the writing box |

No figure stands twice: the belt is the one place for queued, proving and shipped, and Yours has its count in its head.
Yours rows are 32 px where the act fits one line and two lines where it does not; an act is never cut. Look at
(`docs/design/look.md`) is four pictures of 92 px with title, product and age; "All results" leads to the rest.

A change long at its station has no line of its own: its sentence shows on hover of its square on the belt
(`lib/at-work.ts`, words in `lib/stay.ts`). At building one stay holds many commands, so the sentence says what has not
happened and what nine in ten stay under, with what the agent does beside it; at another station it says the time there
and the usual one. At every station it is quiet while something moves (a running command, check, merge wait or deploy,
background work its last turn left, a turn or sentence of its agent); with none of that for as long again, it is stuck:
its square turns amber and it comes first; a lead on another machine is judged by the last copy of its transcript, and
one the factory cannot hear at all mid-turn is never stuck. Its words stay those of a long stay, and the head never leads with it. The change's panel says the same
words at building; at another station a stuck change reads the station and the time there (`lib/change-entry.ts`). Flow
says one form at every station, "usually N min" under its name, where at building N is the nine-in-ten figure
(`docs/design/flow.md`).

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

**The clock.** "The last 24 hours" (7 days, 14 days) ends at now, 420 px high. Lanes from the top: factory changed, shipped
(112 px, bars), held back by (30), at work (96, a line with a faint area), load (74, a line a machine with a rule at 100 %),
queued (80, a line), each named in the left column over the products' names (above its lane on a phone). A thin dashed line
behind shipped and at work is the usual day: the median of the same hour over the seven days before (`buckets[].usual` of
`GET /v1/now`, the day window only). The value now stands at the right of each lane. One hover says the hour in every lane.
A phone shows shipped, held back by and at work; load and queued are behind "More". A change that ships while the page is open falls into the running bar once,
320 ms; with reduced motion it only appears.

**Finer than the buckets.** `series` of `GET /v1/now` (`read/now-series.ts`): a point every 20 minutes on the day (:10, :30,
:50), every 3 hours on 7 and 14 days, each the mean and the most of the hour (3 hours) around it, cut at the reading; at work,
queued, and each machine's load as a share of its limit and its running checks. A machine without a stored minute in a
point's stretch is a gap. The point at :30 is that hour's bucket. 30 days has none. The load lane averages a bucket's points;
the running bucket takes the live figures.

**Products.** A list of links with fixed column widths, not a `DataTable`: the name column is the clock's axis gutter and
the figure columns are the room the clock leaves at its right, so a row's bars stand on the clock's own hours. All bars share
one scale, said over them. Highest shipped in the window first; at most six rows, the rest and those with nothing at work and
nothing shipped fold into one line that opens in place. The work repos are one row, "Other work", so every column adds up to
the head. How long a product's queued work lasts, and a limit of its own where it differs from the headline, are said over
its queued figure. With four products or fewer every one has its row and its open plans under it. A row opens
`/products/<key>` of its product (`/projects/<name>` where it has no page). An hour pointed at in the clock or a row is one focus.

**The week.** After an absence of three days or more the head says shipped, plans done and what is broken, and "The week"
stands above the clock; it also opens while the clock shows 7 days. Question: what became of the things he set going?
Answer: one row per undertaking (a group of plans, else a plan), at most twelve by steps built: its name, "36 of 40 steps",
a bar on the days (solid for what was built; an outline with an open right side past now while it runs, never an end date)
and, once over, what he has now. The rest is one row, what is in no plan is "Upkeep" and the work repos are one unnamed row,
so the rows add up to the total over them, which opens the list it counted. A row opens the plan or group beside the page.
A list, not a chart: a chart's label is dropped where it has no room, and the closing line must stand. A phone reads the same
list without bars. All figures come from `undertakings` of `GET /v1/now` (`read/now-week.ts`).

**Window and hour.** Day by the hour, 7 and 14 days by 3 hours (`?window=`), at the right of the head because it governs Shipped,
the clock and the products; 30 days is in Results. A press on an hour of a lane, or Enter, opens what came out of it, every lane, the held-back one too
(`/results`, `docs/design/results.md`); a tap and a drag make a stretch. That hour is held: a thin rule stays on it on the
clock and on a product's day, and away from the Overview every page head says "The hour you pointed at" with "Let go", until
Escape or a reload. An hour can also stand in the address (`?at=2026-12-26T09:00Z`): its figures are in the head line, with
"See what shipped"; a link to an hour the window does not hold says so.

**Fresh.** The page follows the change stream: a change is on screen within 5 seconds, a burst is one read, and without
changes it reads once a minute. The dot at the top right is green while it is live and says so in words only when it is late; its panel says by which way it reads and when it last did. Figures change in place.

**Old and missing.** Every figure carries the time of its reading. After two and a half minutes without a new one it turns grey
with "read 14:10"; one that was never read is a dash with "not read". The stretch of the clock after its reading
is hatched, "not known". Each part grows old on its own, save the agents at work: the head's figure and
the belt count from two reads and turn grey together where either is old. Nothing here turns a missing figure into zero.

**Color.** Grey is normal. No series has a color but the band's kinds, and no legend stands where the axis names the series. Amber is kept for a
limit beside an act that helps, and for a change long at its station (the one mark of a change, `docs/design/clear.md`).

## The belt

One well, 64 px: **Queued**, **Building**, **Checking**, **Reviewing**, **Landing**, **Going live**, **Shipped** in the
window, and **Proving** at the end. **Not known** is a last narrow cell, absent while empty. Queued holds its number, a mark
a change that waits (those that can start first) and "38 can start", a link to Work filtered to it; why the others cannot is
on Work.

- One mark per agent (`components/mark.tsx`, basalt-ui's `ChangeMark`): solid ink at work, amber when it is stuck
  or a matter of his holds it. A change that moves a station glides in 200 ms. More than 24 in a station, or 56 queued, is the number and a bar. A mark opens its change.
- The station of the present limit is outlined: the merge line and CI at Landing; memory, accounts, places, the processor and
  the ramp at Queued.
- Pointing at a square says title, product, since when, its state and, where it is long there, its sentence, and lights every
  mark and row of that change on the page. A square opens the change's panel, a station the list filtered to it. One tab
  stop, the arrows walk the squares. By touch the whole station is the target.
- Head and belt count the agents from one answer (`GET /v1/at-work`); where one of the two answers is old both turn grey. The
  belt stacks as lines in a narrow column.

## The list behind the belt

A station opens the one list of Work narrowed to it (`/work?station=…`, `docs/design/work.md`).

**The Overview's row in the rail** (`components/shell.tsx`) says, on every page, "2 broken" in red while something nobody can
use now is broken (the `faults` of `GET /v1/now`, the figure the Overview heading reads), else the agents at work (`GET
/v1/at-work`) with their lamp; the phone's bar shows a dot. The accounts and what holds the factory back are the page's and
the Limits page's; the Limits row carries no dot.

**Held back by.** Under the bars, what held each hour back (`GET /v1/limits`, `lib/band.ts`): 30 px, a tint with a solid
foot, neighbouring hours of one kind as one stretch with its word where one fits, the rest on hover. An hour with two causes
is cut into two halves; a corrected hour takes the correction; a longer bucket takes the kind of most of its hours and says
the share; an hour nobody judged is an empty track. Each limit has one color, the same in light and dark; these hues live
here and in the limit's room only. A click opens Results for that hour; the stored
proof is on Limits. A repo's places read "places", or "your
rule" where the owner's cap set them in that hour (the hour's `parts.places.ruled`); hours judged before that field read
"places". The lane is absent until one hour has a verdict.

**Factory changed.** The top lane: each change to the machine as a quiet ring with its count (`GET /v1/changes`). Points that
would overlap, or neighbours beyond nine, become one; its popover lists them with their verdicts. A single ring says its
change and verdict on hover and opens the panel beside the clock; its page is `/results/changes/<id>` (`act-<n>`, `loop-<n>`)
and `/results/changes` lists them all. An order that stands has its Undo on its panel and page, not on the list; for a lent
place it reads "Stop lending", since the agent on it finishes. By touch a ring is a 44 px target. On a phone the changes are
the list "Changed on the machine": the newest three, and "n more" opens the rest in a sheet.

**Later rows.** A product's own page, a product's own page, the marks on the band, the limit's room, "Take it back" through
a chat, and what fills the slots.

Pass criteria: at 1800 by 1200 the lanes and five products stand above the writing box; at 1280 by 800 the clock's first
lane is whole on the first screen; at 390 by 844 the page is at most 2,600 px high on a day with 100 changes on the machine,
the sentence and Yours come first and the belt before the clock; no element ends past the viewport; at most 450 words in the
first window; `tests/e2e/old.e2e.ts` passes.

## A stretch of hours

A drag over the clock (Shift and the arrows, then Enter; by touch a tap) keeps `?from=&to=` in the address, on whole
buckets. The question is then "what went on in these hours". The head, the three counts, the product rows and the column
beside them are of the stretch: `GET /v1/now?from=&to=` counts what shipped in it and takes queued and at work as their means,
said with "about"; the belt, known only of now, is not drawn; a column (`components/overview/stretch.tsx`) lists what shipped, what broke and what was changed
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
  What an act puts into a new chat for a product (`new:<slug>`) stands only in that product's boxes.

## Shot rounds

- 2026-12-29 one column, seeded, busy and quiet at 1800, 1280, 800 and 390 in both schemes: `shot detect` no findings;
  basalt-design-reviewer, one round: the split stuck line fixed. Kept then (since replaced by 32 px, or two lines, above): Yours rows of 72 px (a name is never cut, so it has
  two lines), the proof under it cut at one line, "Shipped, 24 h" on two lines at 800. Its queued marks that did not match
  the count were the fixture's two reads.

- 2026-12-28 seeded: detect 80 (P0 0, P1 2); reviewer findings (P1 0)
- 2026-12-27 seeded: detect 10 (P0 0, P1 9); reviewer findings (P1 0)
- 2026-12-27 seeded: detect on the seeded world P0 10, P1 11, none on a part of this change once the chip's radius was fixed; basalt-design-reviewer, three rounds, stop: yes, no P1 open (kept: a product row's button lies over the end of a long name while pointed at)
