# Projects

## On the Factory page

Who opens it: the owner, checking whether any project needs a look.
The question: which projects have something, and what. The answer is a list, the worst first, of the projects that have Issues left, a hygiene probe that did not end clean or a production status; the clean ones are one folded line.

- Row: a project that has something.
- Measures: three figures per line, none of them added across projects. Issues left is a count (not started and in work; Issues in Watch are shipped and are not left). Hygiene is the findings of the newest full pass that made a checkout (the probes' and the document judgment's), with how long the longest-standing finding has stood; probes that could not run are counted apart, and a judgment that failed or was skipped is said, never "Clean". A daily or steady pass changes none of it. Production is the status: an incident open, however old, or a regression whose Issue is still open, dated by its first regression; a regression healed and closed is history. The project page, its Overview and its Hygiene tab read the same definitions (`read/project-page.ts` `checksOf`, `read/production.ts`).
- Dimensions: project and Herdr group.
- Time: current state; the finding's age and the status's age are measured to now.
- Reference: none drawn; the age against 7 days decides whether a finding is standing (it takes the bad tone). Amber is spent on a regression waiting for its fix and nothing else.
- Relationship: a line opens the project's page; the page keeps its tabs (work, plan, shipped, hygiene, setup) and is reached from here, the roadmap and the palette.

Exceptions come first: an incident, a regression, a finding standing for over 7 days, then the project with the most Issues left. A project under the owner's switch shows its Issues as behind it. The index's sparklines, cycle, queue wait, leads and command footer are gone: the factory's figures live on the Factory page, a project's own on its page.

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
