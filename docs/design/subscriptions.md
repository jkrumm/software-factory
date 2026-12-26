# Subscriptions

**Who and when.** The owner, to steer the subscriptions: is there enough, will some expire, when does it run short.

**Answer at rest.** One sentence ("Enough until 4 January. About 38 % of this week will go unused."), then what is left in
all. Figures: left now, the used share and the forecast share per account.

**Parts.** The sentence. One chart: what is left of all accounts together, the past 14 days, the usual pace dashed, the band
from quiet to busy, resets as rules, the days after a dated change shaded and named. One row per account, soonest reset
first: name, week bar (used solid, forecast outlined, a tick where even use would stand), percent, one word (Fine, N % goes
unused, Full and others have room (a week only forecast to fill says from when), Short, No reading), reset, Fill first; a row's name opens the account's sheet
(`?account=`). Offers that run stand above the rows. "Done without you": the modes and closures that end by themselves. At 390:
sentence, chart, rows.

**Data lines.** Accounts: row = account in service; week used against 100, forecast at its reset, reset. Chart: row = time;
left in all as percent of one full week of every account (not additive over time); reference: 100.

**A room.** It stands under the names on the top edge (`lib/rooms.ts`), its sentence under them. Each part draws through the
part wrapper of the Overview: after two and a half minutes without a reading it is grey with its time, and the chart ends
where it was read, with no forecast. The account's sheet opens outside the page and takes the same reading: an old one is grey
there too, and Fill first, Hold and Pause wait for a new reading.

**Old and missing.** A dead reading keeps its figure in grey with the time it was read and draws no forecast. With no pool
forecast the sentence says why and the rows keep their figures.
