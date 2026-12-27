# A product's page (`/products/<name>`)

## The three lines

- The owner, to see how one product stands: what its users have, what moves, what came out; then he stops it, goes on, writes to it or opens a change.
- The answer is the sentence under the name: its fault, else the agents at work and what holds them, else since when it is quiet. Figures: the live change and what waits behind it, shipped, at work and queued by the hour.
- DESIGN.md: working screen, full width, tabular figures; no card around a section.

## Surface

Wide (1800, 1280): the head over the full width; left: what its users have, the last 24 hours, what came out this week, what moves, its way; right: its chats, its documents; the repos' Checks and Setup at the foot.
The page scrolls. Long lists open small: four shipped changes, five open plans and five that can start, each with a way to all of them.
Narrow (800, 390), one column: head, users, moves, chats, documents, clock, shipped, way, repos.

## Data

- Row: one hour of one product; measures: shipped (adds), at work and queued (means, do not add); step: an hour; reference: now; relationship: change over time (`GET /v1/now`, three `MiniBars` on one axis).
- Lists: `/v1/products/live`, `/v1/plan-roadmap`, `/v1/at-work`, `/v1/queue`, `/v1/shipped`, `/v1/way`, `/v1/threads`, `/v1/library`.

## Pass criteria

1. The sentence under the name says what happens now in one line.
2. A read that failed says "not read"; a part that holds nothing is not drawn.
3. A quiet product of one repo fits one screen and draws no empty box.
4. At 390 no text is cut and nothing reaches past the right edge.
5. No work repo's name or title is on the page.

## Shot rounds

- 2026-12-27 seeded, `/products/argo`: `shot detect` has one finding here, the chat rail's row hidden at 1024x768 (the rest of that run is other routes). Reviewer: three rounds, stopped at the round cap with two P1 (the clock's hours ran past its bars at 1800; a title took two lines on the phone). Both fixed after the round and checked on the pictures, not by another round.
