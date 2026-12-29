# Flow

The room that shows the factory as one machine (`/work/flow`, `components/overview/flow.tsx`, words and geometry in `lib/flow-room.ts`).
The names and the look of all rooms are in `apps/console/DESIGN.md` "The Overview and its rooms".

**Who and question.** The owner, and someone he shows the factory to for the first time: how does work get from a wish to
live, where does it stand now, and which standing agent acts where. He decides nothing here; he leaves for the list behind a count.

**Answering figure.** The head: "9 changes stand at landing, the oldest for 31 minutes, usually 8 minutes", or "Everything moves".

**Surface.** One picture, left to right: the sources, the queue, the stations, live. The standing agents stand in a row above,
each group tied by a line to its place. What came back runs below, from live to the queue. One sentence says what a change
passes; one line at the foot says what each mark is (the one mark of a change, `docs/design/clear.md`): at work, stuck, live,
can start, cannot start yet. A count is underlined:
it opens its list. The shifts and the charter of a standing agent, and the list behind a count of inputs or of what came back,
open in a sheet named by the address (`?agent=`, `?list=`).

**Data.** One row is a change (a square) or a count of changes (a stream). Measures: counts, which add up per source. Dimensions:
source, station. Time: the last 24 hours for the sources, live and what came back; now for the queue and the stations.
Reference: what a station usually takes. Relationship: flow. Streams of the picture share one scale: twice the count is twice as wide.

**Movement.** A square whose station differs from the reading before travels there, ten at once at most, the rest change place
without. A change that starts comes out of the queue. Nothing moves with reduced motion, with "Hold still", in a hidden tab or
from an old reading. Nothing moves that did not move in the record.

**States.** The map and the agents at work are read apart and drawn as one: the older of them is the picture's age, and it is grey
past its time. One read that failed is a dash for the whole picture. A queue nobody has looked at is a dash inside it. A
station with no agent keeps its box. "Not known" is drawn only when it holds a change.

**Narrow.** From 800 down the picture runs from top to bottom: each place with its standing agents beside it, at 390 under it.
The streams become arrows. By touch a whole station opens its list, since a square is too small to hit.
