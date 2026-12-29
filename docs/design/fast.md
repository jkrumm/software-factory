# How fast (`/results/fast`)

**Who and question.** The owner, at the desk and on a phone: how fast does work get live, and what takes longest?

**Answer at rest.** The head: "Half of all changes are live within X", and under it how much of the median change and of
all recorded hours was waiting, the time before and the slowest tenth. The figures are those of `factory read way`.

**Surface, in this order.**

1. **Filed to live, by product:** every change seen live is one dot on a logarithmic axis (`Strips`), with the band and
   median of its product; behind each row its counts and its median split into waited and worked. Products with under five
   changes seen live fold into one row. A dot opens its change.
2. **What takes longest:** the parts of the way over every change, the longest first, waited and worked in their own grey,
   each with its median and the number of changes.
3. Folded, each drawn and read only while open (`?open=`): **Targets** (the KPI band, 7, 30 or 90 days), **Factory changed**
   (the last year's changes to the machine, with verdict and limit filters and Undo), **Wasted work** (lost time with its repair, done twice, friction,
   what each agent filed), **How long the work lasts** (the runway) and **Plans** (paused, building, done, later). The last
   two stand here until the product pages hold them; their rows are described in `pulse.md`.

**Window.** 24 hours or 7 days, for the head, the dots and what takes longest; a fold has its own.

**States.** Each part takes its own reading: old is grey with its time, not read is a dash.

**Old addresses.** `/delivery`, `/results/delivery` and `/pulse` lead here; `/changes`, `/results/changes`, `/targets` and
`/improve` lead here with their fold open and their filters. `/results/changes/<id>` stays.
