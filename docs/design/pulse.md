# Pulse

The owner opens the home screen to see how long the queued work lasts, where each plan stands, what waits on him and what is
new to read. It is a
condensed view he keeps open on a landscape tablet, and the desk screen at 1800 by 1200.

- Surface: `/`, the Console's home. Three compositions by window class: desk (1200 px up), tablet (840 to 1199) and phone.
  The team's lines are on the Factory page, not here.
- Row: one plan on the roadmap (`roadmap.md`); one act or hold in "Waits on you" (`next-for-you.md`); one Report or
  collection in "To read".
- Measures: the headline's figures (shipped in 24 h and the planned part, what waits on him, what is held behind his items,
  the runway in hours, the products with nothing queued); the two counts under it (`next-for-you.md`); the runway (below).
- Reference: one day of queued work, under which a project is the one to plan next; the plan total.

| Region | Desk | Tablet | Phone |
|-|-|-|-|
| Headline, each part a link | one line | one line | wraps |
| Counts | one line under the headline | one line | wraps |
| What I'm building (two views: Plans, and Timeline, the roadmap) | left column (6 of 11), a name wraps whole; a plan is name, outcome of at most two lines, bar and end date ("No estimate" where it has none) below 50 rem of card width, four columns above | full width, under Waits on you and To read, a plan is name (wrapping whole) over outcome (wrapped to two lines, never cut to one), then the bar, then the end date in the Plans view below 50 rem of card width, and one 24 px line in the Timeline view | full width, under the runway, no axis |
| Runway | right column (5 of 11), on top | full width, under the roadmap | full width, under To read |
| Waits on you, To read | right column, under the runway, four lines each | above the roadmap, side by side, three lines each | on top, stacked |

## The page bar

One action, **Where we stand**: it opens the view of that title the factory files for the owner, the long form of What I'm
building (the proof dates and the outcomes in full). It is the newest live artifact of format `view` with that title, found in
the artifact list the Console already keeps current. Until it is filed, and while the list is pending or failed, the bar holds no
action and nothing stands in for it.

The Pulse draws no page bar without it. The desk and the phone give the bar its own height. The tablet takes it out of the
gaps under the bar, around the counts and above the roadmap, so the pass criteria below hold there either way.

## Runway

The one question: when does the factory run dry on the work actually queued, and which project is planned next? One card over
the `runway` of `GET /v1/pulse`, the same
answer the headline is built from, so the two never name different figures:

- **Total.** All together as a range with the day it runs out (a lamp while it is under a day), leads running, Issues shipped
  in 7 days, and 14 daily shipped bars with their peak. What shipped in 24 h is the headline's figure and is not said again. The total is every lead's pace together, so one project can
  last longer than all; the card's info says so.
- **Projects out of work** are one closed line, shorter than every project below; it names the four that shipped most in 7
  days. Opened, each has its `/plan` line and what it shipped.
- **One row per project with work**, shortest first: name, leads running, ready, blocked, shipped in 7 days, a bar against one
  day (against the longest runway once one is past it) and the range. A project under a day reads as the line that plans it
  (`/plan <project>`, the name a link, a copy button).
- **At the desk** the card draws the seven shortest of these rows and closes the rest into one line under them (how many last
  longer, and whose), so the two lists under the card stay on the screen. Eight are drawn as rows: a closed line would be as
  high as the eighth. The tablet and the phone draw every row.
- **Under the rows**, one line: what waits for a date (with the next), which is in no figure. What is held behind his items is
  the headline's figure and is not said again; a switch of his own is no wait.
- **A failed read** says what failed: "Could not load the runway."

On a phone a row is its name or plan line, its range and one line of the counts that are not zero. The card refreshes with the pulse
and writes nothing.

The desk shows every answer without scrolling. The Products board, Done, the Engine card, To plan and the week grid are
gone from this screen: the roadmap holds each plan's open rows, the runway how long they last, and the Factory page holds the machines, the accounts and
the team.

Refresh: "Waits on you" follows the live stream and "To read" the artifact lists, as does the headline with the pulse
query; the runway follows the pulse query too and the roadmap its own (read at most once a minute); the shipped count is read when the screen
opens and on focus. The shell's stale line names a block whose data is older than its interval. The page writes nothing,
posts no visit mark and reads no marker but the shipped count of `GET /v1/since`, which moves none.

States: every block holds its frame while it reads and says its own failure; a failed pulse read also says so under the
title. The Pulse lists no Issues, and has no page filters: an old `?show=`, `?state=`, `?project=` or `?origin=`
address on `/` redirects to Work.

Pass criteria: the headline, every plan's phase and what is next for him read without hover or scroll at 1800 by 1200
and at 1180 by 820; no element ends past the viewport at 390, 1180 or 1800. At 1180 by 820 this holds up to twelve live
plans in six products in the Timeline view (the Plans view is two lines a plan, so it holds fewer); past that the last
plans are a scroll away, since the lists stay above them and a row is already as low as its touch targets.

## What the line says

**Waits on you.** The card holds at most five lines: four at the desk and three on a tablet, then how many more of yours there are. They are the owner's acts (Errands, Decisions, reviews, gates and comments) and a planning line for a product that runs dry or lacks a plan, the one that holds the most first, then the product that runs dry first; a drain, a plan pause and a paused Issue are his switches and are not listed. A line opens its card on Needs you.

**To read.** Reports written for him, and collections of them, that are new or revised since he read them, the newest change first. A line opens it; Reading lists them all.

## Shot rounds

- 2026-12-20 seeded: detect 100 (P0 0, P1 0); reviewer findings (P1 4, none on the page bar or its action)
