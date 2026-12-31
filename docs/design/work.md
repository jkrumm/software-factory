# Work

`/work`, the List of Work (`components/work/list.tsx`, `lib/work-list.ts`); beside a chat `/chats/<n>/queue`.

**Who and question.** The owner: what is on its way, what is stuck, and why the rest cannot start.

**Answering figures.** A sentence first (what is stuck, else how it moves), then "Queued N, M cannot start yet".

**Surface.** Two parts that share the search, the filters (Product, Waits for, Agent, Only) and the saved views.

- **The list**: Stuck, Building to Proving, Can start in the order the factory takes them, Set aside (folded).
  A row: sign, title, the agent's sentence, product, time at its station against the usual. The model stands on the
  change, not on the row. "Shipped N in 24 hours" leads to Results.
- **Cannot yet**: the queue's figure with what it was a day ago, then by cause, the largest first: a date, another
  change (its rows under the change they wait for), paused by you, a limit ("Why this limit" leads to Limits).

A stuck change stands at the head and still answers the filter of its station. A change the factory put next stands first
in Can start.

A change that asks you stands in its station, marked blue, with what it asks as its line, also where it cannot start yet;
it opens the change, whose panel says the rest. The filter Asks you (`?station=asks`) keeps those rows. A matter about no
listed change is on Yours alone.

**Acts.** Every row has the acts of its change (`acts.md`): right click, long press, Shift F10. "Build it next" moves the row
at once and is taken back in its toast.

**Addresses.** `?station=`, `?product=`, `?cause=`, `?seat=`, `?q=`; a filter from a link is a chip with an x. Links of
the lists that are gone keep their filters (`lib/old-addresses.ts`, `lib/work-url.ts`).

**States.** The list and the queued part are read apart: each greys with its time when old and says so when not read,
never an empty list. Before admission's first look after a start of the server the queued part says there is nothing to
show yet. A work repo's changes read "Other work" for callers who may not see them.

**Phone.** One column, the list first. No sideways scroll.

## Ended

`/work/ended`, the tab beside List and Flow (`components/work/ended.tsx`, `lib/ended.ts`).

**Who and question.** The owner: which agents ended, did their changes ship, and where is the one he remembers by a word.

**Answering figures.** "N agents ended today", then "M in 24 hours: X shipped, Y dropped". Today starts at local midnight.

**Surface.** The changes closed in the last 30 days that had a lead, under one head a day (Today, Yesterday, then the
date), newest first. Every head stands closed from the start and says how many agents its day has and how many were
dropped; a day with none has no head. Opening a head reads that day's rows, 50 at a time and the next as he scrolls, so
any day is two presses from the side bar however much another one holds. The open days stand in the address
(`?open=`). A row: sign, title, product, plan or ordering chat, worked time, end. Shipped is a grey square and says no
word. Dropped is a crossed square with its reason; a cancelled or healed change counts as dropped. A row opens the
change. A work repo's change carries no words, as on the list. Set-aside agents are not on it. The rail's row "Ended
agents, N today" counts the same rows as the head.

**Filters and search.** Outcome, product and the search stand in the address (`?outcome=dropped&product=argo&q=cache`).
With a search word the days are not closed: one table of what was found, grouped by day.
The search finds words from their start, all in the title, the name or one sentence the agent said; a work repo's change
is never found by it. Words are kept 30 days, so the list goes back as far. Find (`⌘K`) shows an ended change with its
sign and day, and does not search sentences.

**Addresses.** `/work?station=closed` and a project's old Shipped tab lead here. "N dropped" on Results links here in the
window of 24 hours with no product chosen, when a lead worked on every dropped one; else it keeps Results' own list.

**Not here yet.** The agent block in a change's panel.
