# Subscriptions

**Who and when.** The owner, to steer the subscriptions: is there enough, will some expire, when does it run short.

**Answer at rest.** A heading for now ("Enough until 4 January"; a run out within six days reads "Full from Tuesday 09:00
to Wednesday 17:00.", one further ahead "Enough until about 19 January") with what goes unused this week under it when it is
10 percent or more. Figures: the used share and the forecast share per account.

**Parts.** The heading. One chart, 240 px: what is left of all accounts together with 50 % as the one line between, the past
14 days, the usual pace dashed, the band from quiet to busy, the days after a dated change shaded with their words at the
shade ("Counts in full again"). A machine that is away, as a grey sentence (red only when this one cannot read its own
accounts). One row per account, soonest reset first: name and plan, week bar (used solid, forecast outlined, a tick where
even use would stand), percent used, one word (Enough, N % goes unused, Full and others have room (a week only forecast to
fill says from when), Short, No reading), reset, Fill first; a row's name opens the account's sheet (`?account=`). Offers
that run, each by its `words` in `offers.json` (one without is left out, the hygiene look names it), and "Done without you":
the modes and closures that end by themselves. Both stand in a right column from 80 rem of page. At 390: heading, chart,
rows.

**Data lines.** Accounts: row = account in service; week used against 100, forecast at its reset, reset. Chart: row = time;
left in all as percent of one full week of every account (not additive over time); reference: 100.

**A room.** It stands under the names on the top edge (`lib/rooms.ts`), its sentence under them. Each part draws through the
part wrapper of the Overview: after two and a half minutes without a reading it is grey with its time, and the chart ends
where it was read, with no forecast. The account's sheet opens outside the page and takes the same reading: an old one is grey
there too, and Fill first, Hold and Pause wait for a new reading.

**Old and missing.** A dead reading keeps its figure in grey with the time it was read and draws no forecast. With no pool
forecast the heading says why, no chart is drawn and the rows keep their figures.
