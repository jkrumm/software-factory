# Subscriptions

**Who and when.** The owner, to steer the subscriptions: is there enough, will some expire, when does it run short.

**Answer at rest.** A heading for now ("Enough until 4 January"; a run out within six days reads "Full from Tuesday 09:00
to Wednesday 17:00.", one further ahead "Enough until about 19 January") with what goes unused this week under it when it is
10 percent or more. Figures: the used share, of all accounts and of each.

**The order for short weeks.** While it is on, the sentence under the heading ends with it ("Research stops first, then
building, you last."). The card "What stops first" stands first in the right column: the switch, the three places with
an arrow to move one up, who is stopped now, at which share each stops, and the replay's one figure (only for the order it
was measured with). Every change answers with a toast that takes it back. The first time the order ever stops something is
one line under the heading with Undo, for seven days.

**Where the week went.** Below the accounts, full width: one bar of the last full week or the last four (a week is each account's
own window): building, upkeep, reviews, his sittings, helpers, not known, expired unused. A week a price offer ran in says
so. Closed under it: by product (share of a week, shipped, share each; those under 1 % of a week folded into one row, a long name wraps) and what one percent buys per seat (changes, for 1 %,
first check passed, fixed again in 3 days; under 30 changes the count alone). A usage database away reads "Not known since",
and the rest of the page stands.

**Parts.** The heading. One chart, 240 px, "Used of each week", 0 to 100 %
(with room up to 118 % while days are shaded, so that their words stand where no line runs): per line the past solid and the usual pace
dashed, a reset as a fall at its hour, "now" as one rule, the days after a dated change shaded with their words ("Counts
in full again", "In full" on a narrow chart), and each line's name and figure beside it, at now or further back where a line
would cross it, left out where no spot is clear. The rows under it are its legend: a box in the line's colour
before each name, and a first row "All together" that alone is drawn at rest, with the band from quiet to busy. A click
adds or removes a line, a right click offers "Only this one"; the pick stands in the address and is remembered on the
device. A machine that is away, as a grey sentence (red only when this one cannot read its own accounts). One row per
account, soonest reset first: name ("double" where the account counts twice) and plan, percent used, one word (Enough, N %
goes unused, Full and others have room (a week only forecast to fill says from when), Short, No reading, or No forecast
with its reason), reset, Fill first; a row's name opens the account's sheet (`?account=`). Offers that run, each by its
`words` in `offers.json` (one without is left out, the hygiene look names it), and "Done without you": the modes and
closures that end by themselves. Both stand in a right column from 80 rem of page, under the order. At 390: heading,
chart, rows, then the column and where it went.

**Data lines.** Where it went: row = kind of work; percent of the period's Max weeks (adds to 100 with what expired);
reference: the whole week. Accounts: row = account in service; week used against 100, forecast at its reset, reset. Chart: row = time;
percent used of each picked account's week, or of every account's week together (not additive over time); reference: 100.

**A room.** It is a tab of the tool row (`lib/rooms.ts`), whose tooltip has its sentence. Each part draws through the
part wrapper of the Overview: after two and a half minutes without a reading it is grey with its time, and the chart ends
where it was read, with no forecast. The account's sheet opens outside the page and takes the same reading: an old one is grey
there too, and Fill first, Hold and Pause wait for a new reading.

**Old and missing.** A dead reading keeps its figure in grey with the time it was read and draws no forecast. With no pool
forecast the heading says why; an account outside the forecast draws its past only, and its row says why.
