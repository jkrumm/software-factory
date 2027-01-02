# The product

**A software factory is a closed loop that turns signals into verified production changes. Agents do the work, code
supervises them, and one person decides only what a person must.** Signed by the owner on 2026-11-07
(`strategy/2026-11-next/definition.html` at commit `785a3a900`, decisions NL1 to NL21). Words are defined in
`docs/language.md`, the build in `docs/architecture.md`.

The December model in one sentence: you decide before the work, the factory owns everything after a plan lands, code wakes
and remembers, and a model judges from a packet in a fresh context. This page draws what is built. "You" is the owner.
A landed plan has a holder: the chat or the session that landed it.

## One map

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="pictures/model-map.dark.svg">
  <img src="pictures/model-map.light.svg" alt="Five bands: you, planning, plans and the chain, the core with the four members of the team, and the libraries and apps. A sitting lands rows downwards; the letter, the Pulse and Errands come back up.">
</picture>

**Every part has one job, one store of truth and one way to act.** A sitting plans and does not build. Git holds what is
meant, Postgres what happened. The core holds the state, admits work to the host and the accounts and gives each Issue one
lead; it never calls a model, so a judgment is decided by code first, then by an agw workflow, then by you. A library is
grown with its apps and is not a place to work around.

## A piece of work

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="pictures/model-work.dark.svg">
  <img src="pictures/model-work.light.svg" alt="Nine stations from idea to measured, each with its owner, the five roots a wait can have, and two ways back: what a lead finds, and what is measured after the ship.">
</picture>

**A piece of work has one owner at every step, and a wait names its root.** A row names the paths, the check, what is
decided and what is out. Where it is silent the lead looks in a fixed order: the row's why, the plan, the repo's own
documents, the code, the running system, then takes the smallest change. A fix it sees beside the row is a signal and a
product idea is an `Idea:` line.

## How a change ships

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="pictures/model-ships.dark.svg">
  <img src="pictures/model-ships.light.svg" alt="Four moments: while building, at landing, together and release, each with what runs and what a red does. A red of the full run goes back to the agent of the change it names; an incident, a security fix, a change taken back and an ask leave at once.">
</picture>

**A test runs when it can find something new, and a release leaves when somebody gains from it.** A change runs only the
tests it can break, all tests run once for about ten changes, and one release carries what they proved. A project whose
whole check is short runs it before every landing and bundles nothing. The rules, and which of them are live:
[how a change ships](shipping.md).

## A plan, from sitting to read-back

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="pictures/model-plan.dark.svg">
  <img src="pictures/model-plan.light.svg" alt="A sitting, a plan page, a Later stage a plan starts in and is promoted from by one plan-only commit, landed rows, an active plan that changes by verbs and events, and a closed plan read back into the next sitting. An upkeep plan never closes.">
</picture>

**A plan starts Later, is promoted by one plan-only commit, then changes by verbs and events, and direction comes from a sitting.** Rows run from `docs/plan/<plan>/`
(`docs/plan.md`). A row waits only for what it needs. A product's upkeep plan is its standing plan: a figure, a weekly
budget and no-gos, into which members file.

## Chain and waits

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="pictures/model-chain.dark.svg">
  <img src="pictures/model-chain.light.svg" alt="Issues of three plans joined by after, needs, follows and supersedes edges and held by gates. A broken needs edge is mended, and a wait is walked back to its root.">
</picture>

**Walk a wait back until it reaches something that can act.** `after` is released by any close, `needs` only by a ship; a
`needs` blocker that closes without shipping breaks its edge, and it is mended, never released silently. A gate is a wait
outside the chain: a date, a release, a pull request or you, and a gate on you may name a default and a date.

## Four members

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="pictures/model-team.dark.svg">
  <img src="pictures/model-team.light.svg" alt="The Queue Manager, the Basalt Maintainer, the Throughput Manager and the Production Analyst around the core, what wakes each, the figure it counts, and the limits code holds on them.">
</picture>

**A member is woken by evidence, and code holds its limits.** Some acts need judgment across Issues and no code takes
them. A shift starts from a packet built in code, acts by its own verbs and ends in an end state; it does not start on a
clock, and it has no persona. A charter in `team/` names its figure and the rule that ends the role.

## Loops that close

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="pictures/model-loops.dark.svg">
  <img src="pictures/model-loops.light.svg" alt="The queue, production, library and factory loops, each waking, acting, shipping and reading back, with ideas going up into planning.">
</picture>

**A loop has one figure and one read that closes it.** A finder whose Issues are mostly dropped or leave the figure flat
is muted. The figure is the sum over all cases, never the case a loop picked: a loop can improve each of its samples while
the whole gets worse. The production loop's second read is its next weekly answer, which judges a closed finding by its new
figure (`docs/loops.md`).

## Your part

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="pictures/model-owner.dark.svg">
  <img src="pictures/model-owner.light.svg" alt="A day at home and weeks away: the letter and your lists, a sitting, and between them only a Decision, an owner gate or an Errand.">
</picture>

**You come in before the work and after it.** Dark for code, lit for decisions: no diff to read, no merge to press, and
your taste set before the work. What reaches you and why is in the README
([where you come in](../README.md#where-you-come-in)).

## Principles

A principle that decides no real case is cut. Each case below is one the factory met up to 2026-12-05.

1. **You decide before the work, not inside it.** A point a row would wait for gets an answer or a dated default in the
   sitting. *Case:* an arena verdict re-armed a timer daily with 17 rows behind it.
2. **Every wait names its root, its owner and its end.** *Case:* a project drain set with no setter and no end held 25
   Issues for two weeks while every screen showed it.
3. **One fact, one store; state is derived.** *Case:* edges lived in three places and the Pulse read one of them.
4. **Code wakes and remembers; a session judges from a packet in a fresh context.** *Case:* a standing steward ran 135
   passes in three days, 87 with nothing to do, on its own history.
5. **One owner per verb, held by the server, not by a prompt.** *Case:* the same steward woke three leads into a full
   queue; a policy row now answers 403.
6. **Enable, never gate: correct clear intent, and give every refusal the command that works.** *Case:* 61 ships were
   refused over the prefix of an acceptance line.
7. **Plan for the cheapest seat that finishes; bundle only where the merge binds.** *Case:* rows that bundled several
   features each failed their first CI run most.
8. **A change counts when its figure moved.** *Case:* a speed fix closed, the slot minutes did not move, and nobody read
   them.
9. **Evidence makes work; spare capacity never does.** *Case:* with nothing ready, 34 passes started by a clock said "no
   change".
10. **Libraries grow with their apps; a gap is filed upstream, never worked around.** *Case:* 73 waivers of a basalt rule
    in a week, none turned into an ask.

## For whom

- **First, the owner:** one senior developer with a portfolio of unrelated repos, one always-on machine and a few
  Claude subscriptions.
- **Then the reader:** a factory engineer building one for a company. This repo is an implementation, and it is also
  the proof: it embodies the language, the patterns and the loops, and shows the degree of automation they reach.
  Nobody runs it as it stands; every factory is set up and configured for its place.

## Jobs it does for the owner

1. Show what needs the owner, and nothing else, until asked.
2. Show what runs, what comes next and what shipped, globally and per project, with the dependency chain.
3. Take work in natural language and do the project management itself: triage, merge, amend, order, chain.
4. Mean it when it says shipped: deployed and verified in production. That proves the change runs; whether it is right shows
   in a second look at the page or the figure.
5. Find its own friction, fix it, and prove the fix worked.

## Not this

A product for others, multi-tenancy, a tracker where people manage work, human merge approval, evals and benchmarks,
rollback machinery (a bad change gets a new change), or personal analytics (Argo keeps those).

## Surfaces

| Surface | Job |
|-|-|
| Console (this repo) | Factory (the Overview: what holds it back, what shipped, what is at work), Documents, Yours, Work, Results, Limits (machines, subscriptions), Products, and the Issue, project and artifact pages. **Chats:** he says what should happen, and the chat's agent plans it, lands the rows, watches them and reports. A PWA on the tailnet |
| Herdr | Working in terminals, plus a glance that links to the Console |
| Iris | A Hermes interface, and the factory on the owner's phone: the questions he answers (Decisions, reviews, owner gates) with their pictures, and the factory board as a pin |
| Hermes | Conversation, and the owner's delegate: files signals, reads state and steers the factory on his word under its own token; a verdict, an Errand's approval and his read marks stay his |
| Argo | Personal dashboards and deep data. The factory reads its usage schema, it does not copy it |
| ntfy | The line to the owner when away, for checkpoints and the one daily letter. Work the factory settles never pages |

## How we know it works

The KPIs of the table below are read in 7-day windows with `factory read kpis`. Every KPI states what it counts
over what, which way is good, its target and where the target came from, and the decision it drives; a figure that drives
none is not a KPI. A target is `at most` for a figure where lower is good and `at least` where higher is good, never a band:
a value better than the target is on target. A KPI with no number yet says why and when one is due. The targets live in one
table beside the friction loop's rules (`THRESHOLDS` in `packages/contract/src/thresholds.ts`), and the friction loop acts
on them: a KPI off its target over a whole window goes on the weekly retro's reading list with its largest part. The table below is generated
from the catalog (`packages/contract/src/kpi-catalog.ts`; `bun scripts/kpi-table.ts` rewrites it, and a test and
`make check` fail when it differs), so the code, the screen and this page say one thing.

<!-- kpi-table:start -->
| KPI | Good | Target | Where the target comes from | Counts | Over | Decision it drives |
|-|-|-|-|-|-|-|
| Owner acts per 100 shipped Issues | Lower | at most 2 | The maturity check of the renovation, 2026-11-27 (plan row ren-owner-load-line): 95 acts on 802 shipped Issues in the week to 2026-11-26 (11.8 per 100), 5.0 % of them needing him; the part needed_him aims at 1 % | His answered Decisions, his verdicts, the Errands of an Issue he closed, and his notes, wakes, cancels and reopens (one burst of a kind counts once); the part needed_him is the share of shipped Issues with at least one of them | Issues closed done or healed in the window (per 100) | Which act to remove first: off target, the retro reading list names the largest kind, and an act that repeats becomes a rule, a default or a brief change |
| Errands that took the owner per day | Lower | at most 1 | The maturity check of the renovation, 2026-11-27 (plan row ren-owner-load-line): 160 Errands took him in the 14 days to 2026-11-27, 11.4 a day | Errands that reached him or that he closed | Days in the window | Which class of Errand to take off him: the parts split by class (secret, file, withheld, command, hands) and by who raised it; beside them, the share the screen turned away |
| First verification passes | Higher | at least 90% | docs/product.md, 2026-11-07 (the signed doc said at least 80%; the table was raised to 90%) | First watches that ended passed with CI read | First watches that ended passed or regressed in the window | Whether shipped changes hold in production; the parts name why each regression failed (CI, verify, deploy, probe), the share that passed with CI unread, so the fix goes at the cause, and what each pass proved. Read beside the share with a full proof, the regressions of later watches and the first watch dwell |
| Fix-follow within 72 hours | Lower | at most 8.4% | The owner’s direction of 2026-11-27, "A removal is judged by fix-follow, not by argument", held to the baseline: 8.4 %, 39 of 465 Issues shipped from 19 to 23 November were followed by a fix within 72 hours (docs/plan.yaml, row ren-fix-follow-read) | Shipped Issues whose code lines another Issue’s fix or revert changed within 72 hours: three lines or more that are 30 % of the fix | Shipped Issues with a landed range whose 72 hours ended in the window | Whether what ships needs fixing more often than before a check was removed: off target, the parts name the repos where it happens, and the removed check comes back there |
| Cycle, median | Lower | at most 3 h | Proposed in the Spec of Issue 2606 (2026-11-20) and taken by the owner with "looks good", no measured basis beyond 1.5 times the worse full week (2.0 h) | Median of filed-to-closed time | Issues that closed done or healed in the window (from 2 December 2026; history windows read the same way) | Whether work is getting slower end to end; the parts (time by state) and the queue wait say where. Read beside the p90, the oldest open Issue (a tail the median hides), the dropped or cancelled closes, the dollars per done Issue by seat and the CI runs per closed Issue |
| Queue wait, 90th percentile | Lower | at most 8 h | Proposed in the Spec of Issue 2606 (2026-11-20) and taken by the owner with "looks good", no measured basis beyond the worse full week (8.3 h) | 90th percentile of filed-or-reopened-to-admitted time | Admissions in the window | Whether to raise a cap or a seat count, or change a chain: the parts split the queued time by what held it (capacity, an after edge, a draining queue, production red) |
<!-- kpi-table:end -->

Each is a count over the window that SQL can repeat (`read/kpis.ts`, `read/kpis-flow.ts`, `apps/server/test/read-models`);
a breakdown (touches by kind, queued time by reason, why first watches regressed) is the KPI's `parts`, and the figures
that explain it without adding up to it (the asks, the Spec rate, the working share, the dollars per Issue) are `beside`
it. Its history starts at the counting epoch. The friction counts (`factory read friction`) are not KPIs: each is a count
of waste with a rule from the same threshold table that puts it on the retro's reading list (`domains/improve/friction.ts`). The light-seat
gate reads its own figures (`factory read seats`). What no table holds (tool calls by category, idle gaps, `make check` runs)
is the transcript pass of `factory retro`. The tool errors are the usage side's (`usage.tool_outcomes`, the bundle's `toolErrors`). The friction loop's weekly pass files one Issue whose lead reads that bundle,
writes a Report (the numbers against last week, the patterns in a sample of transcripts, the ledger of earlier retro
signals with what each number did) and files one marked signal per change (`docs/architecture.md`, the `friction` loop). The bundle's `workers` hold each model worker's answers over 30 days (`read/retro-workers.ts`): the weekly retro files one signal on agent-workflows for the prompt whose decided answers stood least, from at least ten decided, with its newest five cases.
