# Projects

## On the Factory page

Who opens it: the owner, checking whether any project needs a look.
The question: which projects have something, and what. The answer is a list, the worst first, of the projects that have Issues left, hygiene findings or something in production; the clean ones are one folded line.

- Row: a project that has something.
- Measures: three figures per line, none of them added across projects.
  - Issues left is a count (not started and in work; Issues in Watch are shipped and are not left).
  - Hygiene is the findings of the newest full pass that made a checkout (the probes' and the document judgment's) with the age of the oldest: "5 findings, oldest 3 d", "Clean", "No findings" with a note, or "Not checked yet". Probes that could not run and a judgment that failed or was skipped ("docs not checked") are a muted note beside it, never a finding and never "Clean". A daily or steady pass changes none of it.
  - Production is one sentence, the first that holds: "Incident open since 6 Dec" (an incident open, however old), "Regressed, fix not started | fix in work | fix in Watch" (a regression whose Issue is still open; with several, the fix furthest off is the one said), "2 Issues in Watch" (shipped Issues whose check is on), or nothing. The project page, its Overview and its Hygiene tab read the same definitions (`read/project-page.ts` `checksOf`, `read/production.ts`).
- Dimensions: project and Herdr group.
- Time: current state; the finding's age is measured to now.
- Reference: none drawn; the age against 7 days decides whether a finding is standing (it takes the bad tone). Amber is spent on a regression waiting for its fix and nothing else: once its fix is in Watch the lamp is neutral.
- Relationship: a line opens the project's health, today its Hygiene tab; the page keeps its tabs and is reached from here, the roadmap and the palette.

A line reads Project, Production, Hygiene, Issues left: why it stands high is beside its name. Exceptions come first: an incident, a regression (fix not started before in work before in Watch), a finding standing for over 7 days, then the project with the most Issues left. A project under the owner's switch shows its Issues as behind it. A project with nothing but Issues in Watch stays folded. The index's sparklines, cycle, queue wait, leads and command footer are gone: the factory's figures live on the Factory page, a project's own on its page.

## The project page

The operator opens one project to investigate. Each tab makes one kind of evidence easier to read.

- Row: an Issue, plan row, probe or configuration key in a detail tab.
- Measures: open and shipped counts add; medians, ratios and status do not.
- Time: hourly ships over seven days; current work and health are snapshots.
- Reference: the prior seven days for medians; the recorded total for progress.

## Remaining lint findings

- **Overview (`overview.tsx`):** The fixed tracks in the open-Issue row keep the kind icon and Issue number aligned across rows; the reason shares the title's starting edge. Keep that alignment until the open-Issue preview has a shipped row that reserves those tracks.
- **Setup (`setup.tsx`):** The configuration table displays a static read-only schema in file order. It needs native row headers but not sorting, selection or a column menu, so it uses the static table even though the server provides the rows.
- Formatting, query preloading and route-search findings are reserved for `console-baseline-data`.
