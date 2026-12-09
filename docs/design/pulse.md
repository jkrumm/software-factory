# Pulse

The owner opens the home screen to see where each plan stands, what waits on him and what is new to read. It is a
condensed view he keeps open on a landscape tablet, and the desk screen at 1800 by 1200.

- Surface: `/`, the Console's home. Three compositions by window class: desk (1200 px up), tablet (840 to 1199) and phone.
  The team's lines are on the Factory page, not here.
- Row: one plan on the roadmap (`roadmap.md`); one act or hold in "Waits on you" (`next-for-you.md`); one Report or
  collection in "To read".
- Measures: the headline's four figures (shipped in 24 h and the planned part, what waits on him, days of planned supply,
  the limit); the counts line (`next-for-you.md`).
- Reference: the horizon target, the plan total.

| Region | Desk | Tablet | Phone |
|-|-|-|-|
| Headline, each part a link | one line | one line | wraps |
| Counts | one line under the headline | one line | wraps |
| Roadmap | left column, the axis in full | full width, under Waits on you and To read, every other axis label | full width, under To read, no axis |
| Waits on you, To read | right column, beside the roadmap | above the roadmap, side by side | above the roadmap, stacked |

The desk shows every answer without scrolling. The Products board, Done, the Engine card, To plan and the week grid are
gone from this screen: the roadmap holds each plan's open rows, and the Factory page holds the machines, the accounts and
the team.

Refresh: "Waits on you" follows the live stream and "To read" the artifact lists, as does the headline with the pulse
query; the roadmap follows the plan-roadmap query (read at most once a minute); the shipped count is read when the screen
opens and on focus. The shell's stale line names a block whose data is older than its interval. The page writes nothing,
posts no visit mark and reads no marker but the shipped count of `GET /v1/since`, which moves none.

States: every block holds its frame while it reads and says its own failure; a failed pulse read also says so under the
title. The Pulse lists no Issues, and has no page filters: an old `?show=`, `?state=`, `?project=` or `?origin=`
address on `/` redirects to Work.

Pass criteria: the headline, every plan's state and what is next for him read without hover or scroll at 1800 by 1200
and at 1180 by 820; no element ends past the viewport at 390, 1180 or 1800.
