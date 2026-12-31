# Flow

The view of Work that shows the factory as one band (`/work/flow`): the drawing in `components/flow/`, the figures in
`lib/flow-picture.ts`. The grammar it takes its marks from is `docs/design/clear.md`.

**Who and question.** The owner, and someone he shows the factory to for the first time: where does work come from, where does
it stand now against the usual, what went back, and which standing agent acts. He steers nothing here; he leaves for a change or
for the list behind a count.

**Answering figure.** The head is the Overview's verdict (`now.headline`), so the two never disagree. The counts of the queue,
of what shipped and of the agents at work come from the reads the Overview draws, so the sums are equal. Who can see what
shipped is a list of its own (`/v1/shipped`), read at most once a minute, so it can trail the total by that long.

**Surface.** Under the head one picture: the sources with their counts, the queue by what ends each wait, then one band of
stations (Building, Checking, Reviewing, Landing, Going live, Proving) and who can see what shipped. Every stream is as wide as
its count on one scale, and a bar at the left says what that scale is. Under it the standing agents as one strip, each under the part it
serves (from 1100 px; below that each group says its part) with their last act, then the table "Just moved": when, change, product, from and to, why it went back, how long it was there. An agent runs a
quick check and goes on, so one change's moves in a row between Building and Checking are one line with the newest time and
"6 checks in 4 min" in the last column; a move elsewhere or one with a reason keeps its own line.

**The band.** One grey, 128 px, a chevron where one station hands to the next. A mark is an agent, placed by its time against
the station's usual: the dashed line stands at 40 % of a station and means the usual, the ticks mean 2, 4 and 8 times it. A
mark over 2 times carries its minutes, and one only long at its station stays solid: it is amber only when it is stuck (long, and
nothing of it has moved for as long), and then its name says "stuck". The words under a long one's name say what has not happened or
that it is long; a stuck building stay, whose words say "No check for", adds "long here" beside the mark. The one that stands longest past 1.5 times the usual, or amber, or any one where fewer than four are at work, is named under its station. A station with no usual time yet places its marks at
its start and names by the last two rules only. In Proving a mark stands by the share of its watch that is over, and its name
says until when.

**What came back.** Two returns are drawn, each in a row of its own under the names: from Landing back to Building, the landings their tests refused; from what shipped
back into the queue, faults filed, changes that broke again and deploys put back. Each count opens its list.

**Presses.** A mark opens its change. A row of "Just moved" opens its change in the panel. A source, a part of the queue, a
station's name or a count opens its list. A standing agent opens its panel (`?agent=`): state and reason, charter, budget, acts in
24 hours, last shifts. Lists are `?list=`. The arrow keys walk the marks.
By touch a mark is too small to hit: a tap anywhere on a station opens its list, and the change opens from the name under it,
from that list or from "Just moved".

**Data.** One row is a change (a mark, a square of the queue) or a count of changes (a stream). Time: the last 24 hours for the
sources, what shipped and what came back; now for the queue and the stations. Reference: what a station usually takes, "usually 21 min"
under its name; at building the number is what nine in ten stay under, for those words and for the dashed line of its track.

**Movement.** A mark whose station differs from the reading before glides there, ten at once at most. A change that starts
comes out of the queue. Nothing moves with reduced motion, in a hidden tab or from an old reading.

**States.** The reads are joined: the oldest is the picture's age, and past its time the whole picture is grey. A read that
failed is a dash for the picture, but for who can see what shipped: then the picture stands and says that was not read. A station with no agent keeps its place. A table with no move says so.

**Widths.** From 1100 px of its own width the picture runs left to right. From 700 px the sources and the queue stand above the
band. Below that it runs from top to bottom, one track a station.
