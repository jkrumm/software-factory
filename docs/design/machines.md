# Limits (`/limits`)

- Who: the owner, when the factory is slow or the Overview named a limit. The page he opens most.
- Question: what holds the factory back now, what is done against it, and how loaded is each machine.
- Answer at rest: the head, "Held back by host load", since when and how many changes wait for room.

Two tabs, Machines (this page) and Subscriptions. From the top:

| Part | What it answers |
|-|-|
| What held it back | the limit of each hour as one strip, 24 hours or 3 days, its legend naming each limit with its hours |
| Against it | the cure, where it stands, Undo or "Build it next", and "Tried before", which is How fast's changes |
| A column a machine: mini, MacBook, then the others by name, never reordered | load against the limit, the last 24 hours, under it the checks running there and the agents at work (a point every 20 minutes, the mean of its hour; a hover reads both and names the checks' products), what runs and waits (two of each, a running check links its change); in the mini's column who holds its cores, as one bar. A machine full for another reason than load says it where the figure stands |
| GitHub | one line on its reads and hosted jobs; a column only for what is over 80 % |

A click on the strip or a load chart opens the panel of that hour (`?at=<hour>` in UTC, `at=now` for this minute): why the
limit holds, the proof, who uses it (merge line, places with "3 places until 08:00" and lending, CI peak), the other limits'
figures and the repairs. Every word comes from the record or the kind (`lib/limit-room.ts`), none from a model
(`GET /v1/bottleneck`, `GET /v1/places`). The limits' colours are those of the band under the clock (`LIMIT_HUES` in
`lib/band.ts`); a stretch of that band links here. The header's signs and the status panel take their figures from
`/v1/places` too. At 390 a machine is its figure and meter, hours and work one tap below.

## Where the blocks of the two old pages went

| Block | Now |
|-|-|
| Bottleneck: head sentence | the page's head |
| Bottleneck: why, proof, corrected | the panel |
| Bottleneck: who uses it (cores, memory, merge, places, lending, CI, checks that stayed) | the panel; the mini's cores also its column |
| Bottleneck: the rest is not the limit | the panel |
| Bottleneck: Against it, other repairs | the line "Against it"; the others in the panel |
| Bottleneck: Tried before | How fast, the Changes fold |
| Bottleneck: what limited it, hours by limit | the strip and its line |
| Machines: head sentence and "checks wait" line | each machine's state and its "Waits" line |
| Machines: blocks, load charts | unchanged |
| GitHub: jobs, reads | one line, a column over 80 % |
| GitHub: Mac jobs chart | gone |

## Shot rounds

- 2026-12-27 seeded: detect 15 (P0 1, P1 6); reviewer findings (P1 1)
