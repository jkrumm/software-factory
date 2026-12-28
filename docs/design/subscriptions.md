# Subscriptions

**Who and when.** The owner, to steer the subscriptions: is there enough, will some expire, when does it run short.

**Answer at rest.** A heading for now ("Enough until 4 January"; a run out within six days reads "Full from Tuesday 09:00
to Wednesday 17:00.", one further ahead "Enough until about 19 January") with what goes unused this week under it when it is
10 percent or more. Figures: the used share and the forecast share per account.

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

**Parts.** The heading. One chart, 240 px: what is left of all accounts together with 50 % as the one line between, the past
14 days, the usual pace dashed, the band from quiet to busy, the days after a dated change shaded with their words at the
shade ("Counts in full again"). A machine that is away, as a grey sentence (red only when this one cannot read its own
accounts). One row per account, soonest reset first: name and plan, week bar (used solid, forecast outlined, a tick where
even use would stand), percent used, one word (Enough, N % goes unused, Full and others have room (a week only forecast to
fill says from when), Short, No reading), reset, Fill first; a row's name opens the account's sheet (`?account=`). Offers
that run, each by its `words` in `offers.json` (one without is left out, the hygiene look names it), and "Done without you":
the modes and closures that end by themselves. Both stand in a right column from 80 rem of page, under the order. At 390: heading, chart, rows, then the column and
where it went.

**Data lines.** Where it went: row = kind of work; percent of the period's Max weeks (adds to 100 with what expired);
reference: the whole week. Accounts: row = account in service; week used against 100, forecast at its reset, reset. Chart: row = time;
left in all as percent of one full week of every account (not additive over time); reference: 100.

**A room.** It stands under the names on the top edge (`lib/rooms.ts`), whose tooltip has its sentence. Each part draws through the
part wrapper of the Overview: after two and a half minutes without a reading it is grey with its time, and the chart ends
where it was read, with no forecast. The account's sheet opens outside the page and takes the same reading: an old one is grey
there too, and Fill first, Hold and Pause wait for a new reading.

**Old and missing.** A dead reading keeps its figure in grey with the time it was read and draws no forecast. With no pool
forecast the heading says why, no chart is drawn and the rows keep their figures.
