# Projects

## On the Figures page

Who opens it: the owner, checking whether any project needs a look.
The question: which projects have something, and what. The answer is a list, the worst first, of the projects that have Issues left, hygiene findings or something in production; the clean ones are one folded line.

- Row: a project that has something.
- Measures: three figures per line, none of them added across projects.
  - Issues left is a count (queued and at work; Issues in Watch are shipped and are not left).
  - Hygiene is the findings of the newest full pass that made a checkout (the probes' and the document judgment's) with the age of the oldest: "5 findings, oldest 3 d", "Clean", "No findings" with a note, or "Not checked yet". Probes that could not run and a judgment that failed or was skipped ("docs not checked") are a muted note beside it, never a finding and never "Clean". A daily or steady pass changes none of it.
  - Production is one sentence, the first that holds: "Incident open since 6 Dec" (an incident open, however old), "Regressed, fix queued | fix at work | fix in Watch" (a regression whose Issue is still open; with several, the fix furthest off is the one said), "2 Issues in Watch" (shipped Issues whose check is on), or nothing. The setup page reads the same definitions (`read/project-page.ts` `checksOf`, `read/production.ts`).
- Dimensions: project and Herdr group.
- Time: current state; the finding's age is measured to now.
- Reference: none drawn; the age against 7 days decides whether a finding is standing (it takes the bad tone). Amber is spent on a regression waiting for its fix and nothing else: once its fix is in Watch the lamp is neutral.
- Relationship: a line opens the repo's setup, where its health stands (`docs/design/product.md` "Setup"); the repo's screens keep the tabs (Plan, Marks, Setup) and are reached from here, the roadmap and the palette.

A line reads Project, Production, Hygiene, Issues left: why it stands high is beside its name. Exceptions come first: an incident, a regression (fix queued before at work before in Watch), a finding standing for over 7 days, then the project with the most Issues left. A project under the owner's switch shows its Issues as behind it. A project with nothing but Issues in Watch stays folded.

## What the line says

**Projects.** Worst first: an open incident, a regression, a finding older than 7 days, then the most Issues left. Paused by you means the owner stopped the project's queue. The red dot is an incident or a finding older than 7 days; amber is a regression whose fix has not shipped; grey is a fix in Watch, shipped and still being checked. Hygiene is what the newest full check of the repo found. Issues left are those queued or at work. A line opens the repo's setup.

## A repo's screens

The operator opens one repo to investigate. Three tabs: Plan (how far the plan is beside the tab), Marks (how many are
open, `docs/design/marks.md`), Setup (how many findings stand). Setup and health of a repo of a product are the
product's Setup view (`/products/<key>/setup?repo=<repo>`, `docs/design/product.md`); the old `/health`, `/hygiene` and
`/setup` addresses lead there. A work repo, or one in no product, keeps `/projects/<repo>/setup`, the same view without a
chat: it can be read and copied, not sent. What a repo's product does is its page, where `/projects/<name>` leads. What
is open and what shipped is Work, filtered to the project ("Only: Closed in the last day" for what closed); the old `/projects/<name>/work`
and `/shipped` redirect there. Plan's and Setup's figures beside the tabs come from the list of projects the switcher
reads; Marks' comes from the tab's own read.

- Row: an Issue, plan row, probe or configuration key in a detail tab.
- Measures: open and shipped counts add; medians, ratios and status do not.
- Time: daily ships over seven days; current work and health are snapshots.
- Reference: the prior seven days for medians; the recorded total for progress.

## Plan

Who opens it: the owner, to see how far the plan is and why a row waits.
The question: how far is it, and what is in the way. The answer is the meter with its sentence, then the rows.

- Row: a plan row, by its title; open first, done last. An open row reads At work, Waits or Later.
- Measures: rows done of all rows; the open rows, free to file and waiting add up with the done ones.
- Dimensions: state.
- Time: current state; a "not before" is a day.
- Reference: the plan's own total.
- Relationship: a row with an Issue opens it; "Open as chain" shows who waits on whom.

Why names a row it waits for by title. The rows' keys, what each waits for by key, the parser's warnings and the pruned
rows are the agents', in the closed fold "Plan keys" at the foot of Setup. A plan that does not parse is a warn line here.
