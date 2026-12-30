# Projects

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
