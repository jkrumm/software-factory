# Pulse: the Engine card

The owner opens the Pulse on the desk to see whether the machinery that makes work move is healthy, and looks past it when it is.
The question: is the engine keeping its pace, what limits it, and does a login need his hands soon.

- Surface: one card, desk only (the tablet keeps the pace and the limit in the header's flow line, the phone its own answers).
  Detail stays on Capacity: the likely limit with its series, the subscriptions table with logins, the machines.
- Row: the engine as one reading of four parts.
- Measures: shipped in the last hour against the median hour of 7 days (a reference, not a sum); the limit's reason and the
  ready Issues it holds; the host's CPU and memory shares; days left on each login (ends at a date, so not additive).
- Reference: the median hour, drawn as the tick on the pace bar; 14 days for a login.

Form: a card frame (`Card`, `CardBand`, `CardPhase`, `Inset`) with four readings in a grid that takes two columns at the
regular container size and four at the wide one. Pace is a bare `Meter` with the median as its target, the limit is its
word and what it holds, the host is two bare `Meter`s, the logins a list with a date and the days left, a `Status` where a
login ends in under 14 days or has ended.

States: the card keeps its frame while it reads (a skeleton of the inset's height) and on a failed read; a reading that
nobody took is a dash with its reason ("Not read", "Logins not read", "No login reading").
