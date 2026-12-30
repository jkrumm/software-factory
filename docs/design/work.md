# Work

`/work`, the List of Work (`components/work/list.tsx`, `lib/work-list.ts`); beside a chat `/chats/<n>/queue`.

**Who and question.** The owner: what is on its way, what is stuck, and why the rest cannot start.

**Answering figures.** A sentence first (what is stuck, else how it moves), then "Queued N, M cannot start yet".

**Surface.** Two parts that share the search, the filters (Product, Waits for, Agent, Only) and the saved views.

- **The list**: Stuck, Asks you, Building to Proving, Can start in the order the factory takes them, Set aside (folded),
  and under Only, Closed in the last day. A row: sign, title, the agent's sentence, product, seat, time at its station
  against the usual. "Shipped N in 24 hours" leads to Results.
- **Cannot yet**: the queue of the last day in steps under its figure, then by cause, the largest first: a date, another
  change (its rows under the change they wait for), paused by you, a limit ("Why this limit" leads to Limits).

A stuck change stands at the head and still answers the filter of its station. A change the factory put next stands first
in Can start.

A change that asks you stands once, under Asks you (under Stuck when it is stuck too), and its row opens the change, whose panel says what it asks; only a
matter that is about no change opens the matter. A matter about several changes stands for the first; the others keep
their own rows.

**Acts.** Every row has the acts of its change (`acts.md`): right click, long press, Shift F10. "Build it next" moves the row
at once and is taken back in its toast.

**Addresses.** `?station=`, `?product=`, `?cause=`, `?seat=`, `?q=`; a filter from a link is a chip with an x. Links of
the lists that are gone keep their filters (`lib/old-addresses.ts`, `lib/work-url.ts`).

**States.** The list and the queued part are read apart: each greys with its time when old and says so when not read,
never an empty list. Before admission's first look after a start of the server the queued part says there is nothing to
show yet. A work repo's changes read "Other work" for callers who may not see them.

**Phone.** One column, the list first. No sideways scroll.

**Not here yet.** Changes dropped in the last day move to Results when it has that filter (`clear.md`, Homes).
