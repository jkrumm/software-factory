# The status at the top right

**Question:** can the factory take more work right now, and is what I see current? Asked from any page, by the owner, on
desk, tablet and phone.

## The signs

Fixed order and width, so nothing moves while figures change: the accounts in the order of their names, a line, the mini,
the Mac, the VPS, the dot.

- From 840 px: name, figure and a bar with a tick, 64 px each. From 600 px: two groups of upright bars, each with its
  highest figure. Under 600 px: the bars and the dot.
- The tick is even use by now on an account and the limit on a machine.
- An old reading is faint, and only its own sign. An account that needs a login is amber. A machine that does not answer
  keeps its last hour, faint. Nothing read yet is a dash in the same place.
- The dot is a green disc while live, an amber ring with words when late, a red square when offline. "New version" stands
  beside it.

## The panel

Hover, press or `I`; a bottom sheet on a phone; 460 px wide. It closes when the address changes. Opening it starts no
read: the header keeps its reads on every page.

1. The status in words and Read again.
2. Subscriptions, with the one sentence of the Subscriptions page: each account's week, one quiet word, its reset, and
   Fill first on hover.
3. Machines, with the sentence of the Machines page: 24 hours against the limit, then GitHub's reads this hour.
4. The agents at work by station, against the usual day.
5. All limits, Reload the Console, Update now while a new version waits, and how old the oldest reading is.

A row opens its page. A right click or a long press on an account or a machine gives its acts.

## Reads

Machines are read every 15 seconds without the stream. The header's reads age their own signs alone: a late reading of
machines or accounts counts toward the dot only on a page that shows it (`lib/connection.ts`).
