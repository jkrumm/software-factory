# The language

One word per thing, in code, CLI, events, screens and docs. Built on Warp's factory vocabulary and the owner's field
notes, signed 2026-11-07. A word in a **Retires** cell fails `make check` in `apps/`, `packages/`, `tests/` and `scripts/` when `scripts/retired-words.ts` lists it; words that collide with plain English are left out there.

## Core tier

Fifteen words to learn first; every other word in this file builds on them. Each links to its full row below.

| Core word | In one line |
|-|-|
| [Plan row](#work) | One Issue not yet filed, a file in a project's `docs/plan/<plan>/` |
| [Issue](#work) | One unit of work: one repo, one branch, one ship |
| [Lead](#who-works) | The agent program's session that owns one attempt of one Issue |
| [Seat](#work) | The tier, effort and role a lead runs on |
| [Project](#work) | A repo the factory knows by its `project.yaml`: open, or a shadow project |
| [Signal](#work) | Anything that arrives and may become work |
| [Decision](#where-the-owner-comes-in) | One question only the owner can answer, with its options and a default |
| [Owner gate](#where-the-owner-comes-in) | An Issue whose Spec waits for the owner's own verdict |
| [Errand](#where-the-owner-comes-in) | Something only the owner's hands can do |
| [Ship](#shipping) | Land and deploy; the **watch** follows, and **Verify** ends it |
| [Loop](#who-works) | A named recurring job; one run of it is a pass |
| [Sitting](#december-words) | One planning session with the owner, run by the `/plan` skill |
| [Queued](#where-work-stands) | The Issues no lead has begun, each with the reason that keeps it (the host, the test line, a red line, paused by you, and more) |
| [At work](#where-work-stands) | The Issues a lead began and has not shipped: Running, or waiting on a named wait |
| [Proving](#where-work-stands) | Shipped and deployed, the watch on |

Four words are easy to stretch, and each keeps one sense: **seat** is what a lead runs on, **hold** is to keep a
resource (a claim, a slot, a lock), **settle** is an Issue leaving `settling`, **class** is the group a host process
works for (a Decision's `class` field is that word's only other use; no screen says it). Their other senses have words of their own (the count of leads, backoff, bench, quarantined signal, muted finder,
answer, the checkpoints loop, the heal pass, finder, exclusive step, kind, resource), and the old phrases
fail the build.

## The factory now

What the Overview and its rooms count, from `GET /v1/now`. The sentences are those of `NOW_WORDS` (`packages/contract/src/now.ts`); `apps/console/test/now.test.ts` holds the two together.

| Word | Means | Retires |
|-|-|-|
| **Overview** | The page the Console opens on (`/`): what holds the factory back, three counts, the load of the machines, one clock and what is yours (`docs/design/overview.md`) | |
| **Room** (Overview) | A page behind the Overview that answers one question of its own; `apps/console/src/lib/rooms.ts` is the one place of their names | |
| **Queued** | Changes no agent has yet. | |
| **At work** | Agents that build, check, review or land right now. In the lists of Issues it also counts what waits. | |
| **Shipped** | Changes that closed as done or healed in this window. | |
| **Lasts** | How long the filed work keeps the agents busy at the recent pace. | |

## December words

The December design (lens D5, Words) fixes one word per thing. A word in a **Retires** cell is retired.

| Word | Means | Retires |
|-|-|-|
| **Sitting** | One planning session with the owner, run by the `/plan` skill: he decides before the work, not inside it | planning mode, `rd plan` |
| **Beyond** | The look past the ask a sitting takes, and where its answers are kept: gap, extension, cut, Later (a plan a sitting makes later: the product's later plans and initiatives), Declined | |
| **Gate** | A wait outside the chain: a date, a release, a pull request or the owner. A gate on the owner holds an Issue on one question: a plan row states its answers, what each does and the default with the date the factory takes it for the owner; `factory gate answer` ends it, and without a default nothing else does. Not the **owner gate** checkpoint, where the lead owes a Spec | |
| **Released together** | A plan whose `plan.md` says `release: together`: one full run and one release after its last row has landed, for at most 24 hours (`docs/plan.md`) | |
| **Slate** | Every synced plan with its status (active, paused, closed) and one rank order across all repos, both the fold of the plan events the owner or the agent of a chat writes (`factory plan rank, pause, resume, close`; a pause on the owner's word is undone by him, or by the agent on a later message of his); a later plan (its `plan.md` has a `later:` block) stands on it unranked; a plan never ranked is last and unranked | |
| **Phase** | Where a plan stands, one word, derived on every read, the first that fits: **Later** (its `plan.md` has a `later:` block, or the owner paused it), **Over** (it has rows and each Issue closed), **Proving** (every open row is a measurement, with its date), **Building** (a row is in work or can start), **Waiting** (for you, another plan, a release, a pull request, a date or a held row). The `now` of `read plan-roadmap`; a screen says no other | Plan state; Stalled, Scheduled, Done, Starts next, as a plan's state |
| **Later** | A plan whose `plan.md` has a `later:` block. `factory plan shelve` writes the block and `factory plan promote` removes it, each in a plan-only commit. Its rows are not filed, it has no rank, and an Issue filed into it is held with the queue reason `plan_later` ("Later"). The block is its whole state: no owner event | Shelved, as a status (`plan_shelved` is history) |
| **Shelve** | Makes a plan Later, offline: `factory plan shelve <project>/<plan>` writes the `later:` block of its `plan.md` from `--window`, `--when` and `--after`, then runs the folder check and prints the commit. It is no slate verb | |
| **Window (plan)** | The month or span a later plan's `later:` block names (`window`, `YYYY-MM` or `YYYY-MM..YYYY-MM`): a target the owner sets for when to take the plan up. It is a line to act on, never a gate: no Issue waits on it | |
| **Broken edge** | A `needs` edge whose blocker closed without shipping | |
| **Mend** | The verbs that repair a broken edge | hold, heal (as edge repairs) |
| **Rank** | A plan's place on the slate | |
| **Horizon** | Days of planned supply per product | |
| **Runway** | How long the open work lasts at the pace the leads deliver, per project and in all; date and owner waits are not in it | |
| **Product** | The name that groups plans and repos on the board | endeavour |
| **Upkeep plan** | A product's standing plan: a figure's bound, a weekly budget, no-gos | mandate |
| **Stale waits** | Issues held or waiting 72 hours with no act, or working that long with no live lead; parked ones left out | stale holds |
| **Packet** | The summary in code that a sitting or a shift starts from | |
| **Referral** | One member asking another, or planning, to act with a verb it owns (`team refer`, `take`, `decline`) | hand-off |
| **Idea** | An `Idea:` line or a member's finding outside an upkeep plan, read by the next sitting | proposal |
| **Letter** | The one daily text, built in code | daily line, weekly page, 07:00 push, overnight |
| **Park** | The factory pauses an Issue at the end of a stop's budget, naming what releases it | |

## Retiring

Retired by the December design. A word joins the retired-word check only once no code uses it, so these stay here until then. ring is the CSS word only: no code uses the team sense.

| Word | Say instead | Status |
|-|-|-|
| ring | team | code uses only the CSS word; no code uses the team sense |
| Plan steward | the Queue Manager, a member | code still uses it |
| Replan | none named in lens D5 | code still uses it |

## Work

| Word | Means | Retires |
|-|-|-|
| **Signal** | Anything that arrives and may become work. Has a kind, an origin and a trust level | Request as a concept of its own |
| **Triage** | Deciding what a signal becomes: a new Issue, an amendment to an open one, part of an incident, held, or dropped | Classify and dedup, as words a person meets |
| **Incident** | One root cause seen through many signals: the VPS is down, so HyperDX and Kuma all fire. Triage groups them under one Issue. Only a monitor or the owner makes an Issue an incident: `issue new --source alert` is an incident under the owner's token and a bug from the orchestrator, and a signal of agent trust is never one | An Issue per alert |
| **Amend** | Adding to an open Issue's scope or facts instead of filing a new one. The lead hears it as a note | |
| **Triage outcome** | What triage did with a signal: `filed`, `amended`, `incident`, `held` (quarantined, or a `down` waiting out its grace), `dropped`. Its detail says why: `new`, `matched`, `replayed`, `repeat`, `joined`, `regression`, `healed`, `quiet`, `unrouted`, `quarantined`, `promoted`; for a drop `work_repo`, `no_project`, `not_listened`, `no_repo`, `probe`, `finder_held` (the finder of a retro finding is muted, held or on probation), `settled` (the workflow found an Issue closed in the last day already covers a request; a cancelled Issue covers nothing, and no closed Issue covers a `down` alert) | |
| **Settle** | Triage and the chain finishing for an Issue: it leaves `settling` (the event `settled`, `factory plan settle`). The word's one sense | Settle, for a Decision (answer), the loop that runs the Decision steps (the checkpoints loop), intake's pass that waits out a `down`'s grace (the heal pass), an ask a closed Issue already covers (covered), the watch's wait before its first check (grace) |
| **Quarantined signal** | Outside text the factory did not trust enough to turn into work. The Judge decides it at the first look (Screen); the owner may promote or dismiss it first. One quarantined signal is not outside text: a monitor that stayed down with no route and no home repo to place it in: its card says what fired, and promoting it with a repo sets the monitor's route and files the alert there. The Judge does not dismiss it while the monitor is down: it tells the owner once, with an Errand that the monitor's `up` closes | |
| **Promote** | A quarantined signal becomes work: the owner's, his orchestrator's (recorded as `orchestrator`) or the Judge's call. A later plan becomes a plan with rows again: `factory plan promote` removes its `later:` block in a plan-only commit | |
| **Dismiss** | A quarantined signal the owner, his orchestrator (recorded as `orchestrator`) or the Judge turns away, with a reason; it files nothing and stays on record as `dismissed` | |
| **Screen** | The Judge looks at a quarantined signal (the `screen` loop, `factory-screen`; it first releases a lead's finding held for a work repo, which the lead speaks for the owner on) and decides it at the first look: it promotes it, joins it to the open Issue it duplicates as a note, or dismisses it with a reason (a `leave` answer is promoted with the recommendation as the lead's steer in a known project, else dismissed; a monitor still down with no route is not dismissed, the owner is told). A failed call is retried with a backoff, with no end | |
| **Probe** | A test signal a lead marks (`probe: true`) so it is stored dismissed and never held; its ack is `dropped`, detail `probe` | |
| **Door route** | The registry that says which repo a monitor files in. The owner's estate, kept by the factory, not by git | |
| **Work repo** | A repo no `project.yaml` describes, or whose `project.yaml` says `work: true`. The read token never sees its words | |
| **Issue** | One unit of work: one repo, one branch, one ship. Warp's work item | Item, task, ticket. A GitHub issue is a signal |
| **State** | The stored name of where an Issue is, never a word a screen shows (screens show the words of "Where work stands" below): `settling` (triage is not done; shown as queued, cannot run here), `queued` (no lead has started it; shown as queued with its queue reason), `working` (a lead is running now; shown as at work), `waiting` (a lead started and the Issue waits on a named wait; shown as at work with the wait's reason), `watching` (shipped and deployed, the watch is on: the factory runs Verify and the probes, and the Issue closes when they pass; shown as proving), `closed`. Every count is of Issues, never sessions | Phase, as a field |
| **Outcome** | How a closed Issue ended: `done`, `dropped` (given up with a reason, by its lead or, from a stall, by the steward), `healed` (an incident that went away before a lead started), `cancelled` (the owner's stop, or a filer's withdrawal of the Issue its own signal made before a lead took it) | |
| **Event** | A fact recorded on an Issue, stored with who sent it and what it did. State is derived from events, never the other way | |
| **Kind** | What an Issue is: feature, bug, chore, docs, incident. Intake files an owner's or agent's request as feature; triage may refine it when it settles the Issue. A failing check of a project's default branch is an incident, never a bug | |
| **Size** | Triage's judgment of how much work an Issue is: small, medium, large. Kept on the Issue when triage settles it; none for an Issue the rules settled | |
| **Light seat** | The role table's `light` row, the cheap seat a lead starts on when the Issue is mechanical: every other hygiene finding, kind docs, a monitor with no route, and while the delivery tripwire is met, triage's `small` with no `gate`, migration, security word or new surface, and any Issue with no gate, neither an incident nor `large`, whose facts pass the light checklist. Neither route takes layout work on a screen, and the telemetry-lint finding is never light (NL101). The filer's seat always wins, and is moved up like a light lead's only when it says `moveUp: true`. A light lead that struggles is **moved up**: the next lead starts on the `lead` row (`apps/server/src/domains/leads/light.ts`) | |
| **Strong seat** | The role table's `strong` row (opus, medium): where a lead-row seat filed with `moveUp: true` goes when its lead struggles, and the only seat above the lead row a plan names by role. An Issue starts above the lead row only with a stated reason (`seat.why`, one sentence of at most 300 characters): without it, any filer's seat there is stored as the lead row with `moveUp` | |
| **Handover** | What a lead that is moved up from the lead row leaves its successor, in its brief: what the Issue needs, what was tried, what failed and why, the state of the branch, what it would do next. An out-of-depth block's `--reason` is it; for any other sign the leaving lead is asked once and writes it as its last message; a lead that is gone or does not answer leaves its last words. A lead above the light row leaves one too when `factory land` hands its landing to a light session | |
| **Origin** | Where it came from, in words a person uses: you, application, infrastructure, GitHub, feedback, factory | Tool names on screen (never "HyperDX") |
| **Project** | A repo the factory knows, described by its `project.yaml` (every key: `docs/project.md`). `signals:` says which automatic sources it listens to; a work repo listens to the owner and to the lead of an Issue, who speaks for him. `host:` names the host its alerts sit on (a key of `config/infra.json`'s hosts), so its Kuma and HyperDX alerts join that host's incident. `doctor: make doctor` is the project saying whether this host can run it: a read-only command of seconds that exits non-zero with one line per missing prerequisite and its fix; while it is red the project's Issues stay queued (kind `doctor`, with those lines; not the Issue self-watch filed to fix it) and hygiene skips its `check` probe | Manifest |
| **Plan row** | One row of a project's plan: an Issue not yet filed, with its key, its facts and its edges. Shown as Planned while it waits to be filed | |
| **Plan** | A project's folder `docs/plan/<plan>/`: a `plan.md` (name, about, outcome) and a file a row; rows not yet filed are Planned (the format: `docs/plan.md`). A row may target another repo | Wave, track, tranche |
| **Roadmap** | The read of each plan group's phase, steps and next row, one group per initiative (`factory read plan-roadmap`, `GET /v1/plan-roadmap`); the Console's Roadmap card shows it | |
| **Initiative** | The ordered list of plans toward one outcome, in git beside the plans (`docs/roadmap/<slug>.md` in its home repo); its plans may span products. A screen, the letter and `read plan-roadmap --format plain` show it as one line, a **group**, standing for its plans (the file: `docs/plan.md` "An initiative") | Program, epic |
| **Chain** | The dependency graph of Issues and plan rows, across projects. What decides what can run at once | Linked Issues |
| **Queue state** | `run` (admission decides), `drain` (no new lead), for the whole queue or one project. The more restrictive of the two applies; a project's drain lets an incident (urgent) through, the whole queue's does not. A project's drain may be a **pause** (`--paused`, no end): the product starts nothing but security fixes (a dependency finding that names an advisory), incidents wait too, the finding loops file nothing else for it, and `run` ends it. The switch keeps who set it (the owner or the orchestrator), when, optionally, why, and, for a drain, the date it ends (`--until`, at most a year ahead). A drain with no end stays until somebody turns it; one whose end has passed holds nothing, and only that date its setter gave ends it, never an age | |
| **Away** | The owner's one record of being away: from, until (at most 60 days after from), whom it lets reach him (`reach`: `letter` or `none`), what work repos do (`workRepos`: `park` or `run`) and which projects freeze (`freeze`, default software-factory) and, optionally, a cap on the metered API credit for the window (`creditCapUsd`). `factory away set` replaces it, `factory away end` marks its end, `factory away get` reads it with its state: scheduled before from, active between from and until, ended after until or the end mark, derived and never stored. Only the owner and the orchestrator set or end it; a lead reads it. The log keeps every set and end. `signed` holds the commands he signed with `--sign`, each matched exactly. While it is active the checkpoints hold their pages (an incident's still goes), a signed approval Errand runs by itself and no MacBook dialog is pushed; every other Decision, gate and Errand parks and is listed; the credit cap refuses calls to the metered API once spent | Holiday mode, quiet hours (for a span) |
| **Places override** | A product's places until a time the owner or the orchestrator names (`factory queue places`, at most 14 days), in place of its file's `leads:` and its places count, up or down; the clock ends it | Boost |
| **Lent place** | A place beyond `leads:` given while no other project has something to start, only with `factory queue lend on` (off by default); it counts against no repo's places and its lead finishes | Overflow |
| **Project priority** | The owner's integer for a project, -1000 to 1000, default 0, set with `factory queue prio <n> --project <name>` and stored beside the project's queue state. Among queued Issues that may start, what `factory queue next` put first stands before every plan rank, then the owner's orders (filed by a chat's agent on a message of his, or through Hermes, and no plan step); then the effective plan rank decides first, the Issue's own `prio` next and the project's priority after it: of equal rank and Issue `prio`, the Issues of the higher project start first. A fix of a stopped line, a handed-over landing and an owed lead come before all of these, `queue next` included. `factory queue order` says when it decided a place | Share, weight |
| **Queue reason** | Why a queued Issue stays queued, in one plain sentence that names the cause and its numbers. Each kind, the word a screen shows for it and who ends it are in the table of queue reasons (docs/guide/reference/waits.md) | Hold (the memory and load hold) |
| **Claim** | A lead's place in its repo: `leads: N` (64 when the project states none: the host's fit is the limit, NL32) plus one for a fix. A lead in its watch keeps its claim (the host still counts its session) but holds no place of the repo (NL93). A wait that needs a person or a clock gives it back; the lead takes one again before it is told its wait is over | |
| **Place** | One of the leads a repo may run at once: `leads:` in its project file, plus one for a fix; `claim` in code | |
| **Wait cause** | Why something waits, as data: a kind from a closed list, the things it waits for by short name, until when, and who ends it (`you` or `machine`). The kinds are the words of the causes below (waits for a change, a date or you, paused by you for a pause or a later plan, a stopped line, agents at once, its test place is taken, on a reviewer) and room. The queue, `read now`, an Issue, at work, a chat's work and a waiting plan row all say it as `waitCause`, derived in `read/wait-cause.ts` (a plan row with no Issue yet: `domains/planning/plan.ts` and `app/planning-row-states.ts`); admission's own sentence shows in `read queue --format plain --full` | Cause, which is why a ship failed |
| **Room** | What an Issue past the rules waits for: an account, the host, or a place in its repo. The generated queue reasons name each one | |
| **Switch** | The owner's setting of the queue or of one project: run, drain or pause (see Queue state). It keeps who set it and when | |
| **Quiet window** | One window the owner sets on the dev host (`factory queue quiet --project <name> --at <time> --minutes <n>`, `--off` clears it) to measure on an idle machine. From 30 minutes before the start no lead starts, no held note is told and no test slot on the mini is granted; a lead's turn that ends is not sent back or nudged, so it parks. It opens early once the host has read quiet for 2 minutes (no lead of another project in a turn, no mini test slot held by another, load under 6), and its minutes count from that opening; `--at now` opens at once. In the window the named project alone runs, one lead at a time (its oldest claim). Once the project has run a lead or step there and then none for 5 minutes, the window ends by itself; an idle session does not count, one waiting on its own background work does. The step of a landing's merge window goes on. It does not stop a turn or a process already running. A planning session proposes one as a Decision; only the owner or the orchestrator sets it | |
| **Shadow project** | A project whose file is kept on the host (`docs/project.md` "A host-local file"), for a repo whose team does not use the factory. It is always a work project and hears only the owner and the lead of an Issue. An **open** project is the other kind | |
| **Step host** | A second machine that takes a test step declared for it (`remote: true` on a step in `project.yaml`) or a step on trial that needs nothing only the mini has: the step runs there in a container and its output reads as on the mini. The Bench keeps a step off it after a run that differed | |
| **Lane** | A resource inside a repo (`apple`) that an Issue or plan row names; `lanes: {apple: 1}` in the repo's `project.yaml` caps how many leads of the lane run at once, within `leads`. An undeclared lane is unlimited (`docs/project.md` "Lanes") | |
| **Owed** | Working in a repo without a claim, because the wait that gave it up has ended. Owed Issues are served first, so a new lead never takes the place a resumed one waits for. Among themselves they are served by the earliest wait end, then the Issue number; an owed lead is held up only by those ahead of it in that order, never by itself or one behind it. An owed lead counts in the leads of the account it resumes on, and its account never refuses its resume. A refused note asks again every minute. One refused for 15 minutes, with a claim that would be granted to that lead for two of those minutes, is a steward stall; a herd waiting its turn and a place freed a moment ago are not | |
| **Window (account)** | An account's 5-hour or weekly reset | |
| **Account** | One Claude Code subscription the factory runs leads on. Whether it takes work, why not, when it opens again and the order of the open ones are `packages/accounts`' to decide (`claude-account status`, `GET /v1/accounts`); the factory adds only the leads running on it, and no count of them closes an account. A mode (normal, drain, reserve, paused) can be set on it for a time | |
| **Resource** | What the factory spends: the mini, a step host, the MacBook and the subscriptions. Available takes new work; Constrained takes less of it or makes it wait; Off takes none. A step is one test run a lead started | |
| **Subscription** | One Claude Code subscription as the leads use it. A lane is the kind of work asking (interactive, bulk, other) and a place is the account's turn in that lane. Fill first spends it before the others, Hold for a model keeps it for that model and Pause gives it no new lead; each ends by itself | |
| **Quota used at reset** | The capacity-weighted mean of the weekly percent each account stood at when its weekly window reset, per week, from the reset ledger. What the accounts left unused shows as the rest | |
| **Line** | Stop the line: while a repo's incident is unsolved, only its fix is admitted. Only a monitor or the owner opens one. An incident a monitor opened lets the repo's other work start again once every alert of it is up, while its fix, lead and watch go on; a new down, or a reopening, stops the line again | |
| **Seat** | The tier, effort and role a lead runs on: the role table's row, or the one a filer or the owner set (`factory issue seat`, the event `seated`) | Seat, for a count of leads (seat bonus, idle seat, seat-hours, a free seat); the retired figure of unused allowance (idle allowance, allowance-hours) |
| **Test slot** | A lease on the host's test capacity that `factory slot run` takes for a `make check`, test or e2e step; it waits while the host is busy and records what the step cost. A step whose own runs show it is short does not wait in line or for the load | |
| **Bench** | A step kept on the mini after a run off it was red where the mini was green. One non-default branch's red keeps that branch there for an hour; a second branch's of the same test within a day, a third branch's on that host within six hours with no green run there between them, or the default branch's, keeps every run there: an hour, doubling with each such repeat within a week up to seven days, halved by a green run off the mini (`kernel/remote-bench.ts`) | Hold, for this place (remote hold) |
| **Reaper** | The loop that ends, by session key and worktree path, the processes a closed lead attempt left behind | |
| **Class** | The group a host process works for: `lead`, `step`, `tenant`, `factory`, `system`, `owner`, `other`, and `unseen` for the busy CPU no process holds (Memory by class in `factory read throughput`). The word's one sense in prose; a Decision's `class` is a field name only | Class, for a kind of finding (finder), a step one at a time host-wide (exclusive step), a refusal, error or heartbeat (kind), a lane (resource) |

## Where work stands

Three counts and a reason beside each, defined once here and used on every surface: the Console strip, Flow, Chain, the project pages, the Herdr bar, the CLI's plain output, the Hermes skill and the sentence an Issue's summary carries. They count Issues, never sessions, and `Queued + At work + Proving` is the number of open Issues. Running is not a fourth count: it is the share of At work a lead works on now. The one reason table (`packages/contract/src/reasons.ts`) gives every stored kind a row with its count, its reason word and who ends it, and a kind without a row fails `tsc`; `reasonOf` reads an Issue's row from its stored state, its wait and its queue reason, and `WorkCounts` (`packages/contract/src/work-words.ts`) adds the rows up. `scripts/vocabulary.ts` (in `make check`) fails when a screen, the CLI's plain output or the Hermes skill names a stored state, or labels a count with a word that is not the table's, or uses a synonym of a state (held, aside, not started, stands, hangs). `NOW_WORDS` (contract) holds the one word for each state: queued, can start, cannot yet, building, checking, reviewing, landing, going live, proving, shipped, set aside, paused by you, stuck, asks you; "live" is said only where a change was seen live.

| Word | Means | Retires |
|-|-|-|
| **At work** (count) | The Issues a lead began and has not shipped: one a lead works on now (Running), or one waiting on a named wait. Its reasons: waits for you (a Decision, a review, an Errand), paused by you (never counted as waiting for him), waits for a date (a timer), waits for a change (a dependency), on a reviewer (someone else's review of its pull request), stalled (the account's window, a lead that stopped without reporting, a block, a lost lead, a regression) | Started, In work, Paused |
| **Queued** | The Issues no lead has begun. Its reasons are the causes below: the host (load, memory, disk, boot), the pace of starts (the lead aim), its test place is taken, agents at once (the product's places all taken), a lane's cap, subscriptions (their window), waits for a change, a stopped line, paused by you (the queue or its project is draining or a plan is paused or later; an incident passes a project's drain, only a security fix a pause), waits for a date, a gate, being filed, attempts finishing, an unknown project and a red doctor. It is not a quarantined signal. The trend shows it as one line | Not started, Ready, Held |
| **Running** | At work's share a lead works on now: the Issue is in the working state. A lead standing in line for a test slot is still Running. The count is of Issues, not sessions: one Running Issue may have no session open for an instant between two sessions, and a Proving Issue's session is open without being counted here | Running as a count of its own |
| **Proving** | Shipped and deployed: the watch is on, the factory runs Verify and the probes, and the Issue closes when they pass. Its own small count, in no other | |
| **Planned** | A plan row not yet filed as an Issue, in a plan that is not Later: due to be filed, after another Issue, or not before a date. A row of a later plan is Later, never Planned. Never an Issue, so never part of the three counts | |

The Pulse and the Console's Work screen alone split the open Issues into five states, because they ask what keeps each one from moving: **At work** (an agent works on it), **Proving** (shipped, and watched until the change has proved itself), **Waiting** (started, then on a timer, another Issue, someone outside or a reviewer), **Can start** (queued, only a free agent of the host, an account or the pace of starts is missing) and **Cannot yet** (queued, something else comes first: a place of the product, another change, a date, a gate, a red line, a pause). Can start and Cannot yet together are Queued (`GET /v1/pulse`; one rule, `pulseStateOf` in the contract).

`factory read ready` (`plan ready`) heads with **ready** and **blocked** (the Pulse's waiting and held together) and puts every blocked Issue under one **root**, the most stuck of the nodes down its open waits that wait on nothing and of the gates and holds on the way: **work**, **gate**, **owner**, **held** or **stranded**, the first that applies (`rootClassOf` in the contract).

The plan strip (in `factory read roadmap`; no Console screen shows it) splits the rows of a product's plan, not its open Issues, into six classes in the order a row moves: done, in work, ready, waiting on the factory or a clock, on you and held (`RoadmapStrip` in the contract).

### Causes of waiting

Each cause has one word and one filter (`causeOf`, `packages/contract/src/causes.ts`), read by the Console's belt, Work, Flow and Limits and by the CLI. The word says what waits; the filter is what Work narrows by (`?cause=<filter>`). Kinds of one cause are counted together; the record keeps each kind. A screen writes the word in lower case inside a sentence, and adds "in <product>" to Agents at once and Waiting to land where the product is known.

| Word | Filter | Queue kinds | Wait kinds | Limit kinds |
|-|-|-|-|-|
| The pace of starts | `starts` | `aim` | | `ramp` |
| Waiting to land | `landing` | | | `merge` |
| Agents at once | `places` | `claim` | | `places` |
| Subscriptions | `subscriptions` | `window`, `cap` | | `accounts` |
| Tests at GitHub | `github` | | | `ci` |
| Its test place is taken | `test_place` | `tests` | | |
| Paused by you | `paused` | `drain`, `plan_paused`, `plan_shelved`, `plan_later` | `paused` | |
| Waits for a change | `change` | `chain` | `dependency` | |
| Waits for a date | `date` | `date` | `timer` | |
| Waits for you | `you` | `spec` | `decision`, `review`, `errand` | |
| Being filed | `filing` | `settling` (state) | | |
| A stopped line | `line` | `line` | | |
| Attempts finishing | `finalizing` | `finalizing` | | |
| A gate | `gate` | `gate` | | |
| An unknown project | `unknown_project` | `unknown_project` | | |
| A red doctor | `doctor` | `doctor` | | |
| The boot grace | `boot` | `boot` | | |
| Host load | `load` | `load` | | `processor` |
| Host memory | `memory` | `memory` | | `memory` |
| Free disk | `disk` | `disk` | | |
| A lane's cap | `lane` | `lane` | | |
| Next in line | `next` | `none` | | |
| On a reviewer | `reviewer` | | `external` | |
| Stalled | `stalled` | | `wall`, `unreported`, `blocked`, `lead_gone`, `regressed` | |
| Running | `running` | | `working` (state) | |
| The watch | `watch` | | `watching` (state) | |
| Your quiet window | `quiet` | | | `quiet` |
| Nothing waiting | `idle` | | | `idle` |
| No single limit | `no_limit` | | | `other` |
| Not known | `unknown` | | | `unknown` |

A step that runs checks is named in the same plain words: `check-fast` is "quick check", `e2e` "browser tests", `check-static-steps` "code checks" (`checkName`).

The queue reasons, from the one reason table (`packages/contract/src/reasons.ts`): why a queued Issue stays queued, the words a screen shows for it, the count it falls under and who ends it. A reason that names the host, the repo or the accounts is a **room**.

<!-- generated:reasons:start (apps/server/scripts/language-reference.ts: do not edit) -->

| Queue reason | Means | Shown as | Count | Ended by |
|-|-|-|-|-|
| `chain` | an Issue it is after has not closed yet | waits for a change | Queued | machine |
| `line` | the repo's line is stopped by an incident that is still red: only its fix is admitted | a stopped line | Queued | machine |
| `finalizing` | the previous attempt is still being finalized | attempts finishing | Queued | machine |
| `spec` | history: a Spec filed with the Issue waited for the owner; no admission answers it any more | waits for you | Queued | you |
| `date` | filed with a date still ahead (`issue new --not-before`): the clock ends it, nobody acts; with a question to the owner open beside it, only his answer does | waits for a date | Queued | clock |
| `gate` | a gate outside the chain is open: a date, a release or a pull request, which the planning pass reads, or a question to the owner, which ends with his answer (`factory gate answer`) or its default | a gate | Queued | machine |
| `plan_paused` | its plan is paused (`factory plan pause`): `plan resume` ends it | paused by you | Queued | you |
| `plan_shelved` | history: its plan held the old status before later; such a hold is a pause now | paused by you | Queued | you |
| `plan_later` | its plan is later: `factory plan promote` ends it | paused by you | Queued | you |
| `unknown_project` | no project describes its repo | an unknown project | Queued | machine |
| `drain` | the queue or its project is draining; an incident passes a project drain, only a security fix a pause | paused by you | Queued | you |
| `doctor` | the project's `doctor` is red: this host cannot run it yet | a red doctor | Queued | machine |
| `boot` | the host has just started and is not yet read | the boot grace | Queued | machine |
| `load` | the host load is over its ceiling | host load | Queued | machine |
| `memory` | the host is short of memory: swapouts or swap in use are over their ceiling | host memory | Queued | machine |
| `disk` | the repo's worktree, build output included, is learned to take more than the free disk less the headroom | free disk | Queued | machine |
| `tests` | the test line is long: more steps wait for a slot than run, for longer than a step takes (not for a repo whose tests run on another host that is free) | its test place is taken | Queued | machine |
| `lane` | the repo's lane (a resource in `lanes:`) has its leads running | a lane's cap | Queued | machine |
| `claim` | the repo has all the places its `leads:` or, below it, its places count allows | agents at once | Queued | machine |
| `window` | every account's 5-hour or weekly window is used up until its reset | subscriptions | Queued | clock |
| `cap` | history: only intervals stored before 2026-12-01 carry it | subscriptions | Queued | machine |
| `aim` | as many leads run as the lead aim allows by the test line, the load, memory and the test slots (four more for a repo whose tests run on another host that is free; a lead that ended its turn or whose land waits, and runs no step, is not counted), or two just started (its pace) | the pace of starts | Queued | machine |

<!-- generated:reasons:end -->

## Who works

| Word | Means | Retires |
|-|-|-|
| **Lead** | The session of a lead program that owns one attempt of one Issue: understand, build, review, ship, verify | Mother, worker |
| **Attempt** | Lead number *n* of an Issue | |
| **Session state** | What a lead's session is, derived from its hook events: `starting` (no hook yet), `working` (a turn is running), `idle` (its last turn ended), `compacted` (its context was just compacted, no turn since), `walled` (its account hit a limit), `gone` (its session ended or its terminal is gone) | |
| **Delivery** | What was typed into a lead: its brief, or a note. Keyed, so a replay types nothing twice | |
| **Defer** | The lead's verb for a wait it can name: until a time, until other Issues close (`--after`, each an `after` edge of the chain) and a release or pull request has passed (`--gate`, each a gate on the Issue; both are the `dependency` wait), or on the review of its pull request (`--review`, which is the `external` wait) (`factory issue defer`). An `--until` more than 24 hours ahead is taken as 24 hours (longer is dated work, a plan row's `not_before`; `--dated` with a `--reason` naming the event, for a filed Issue that waits on it, allows 30 days), and `--reason` says why, shown as the wait's words. The lead's own `ship` or `close` withdraws the dependency or review wait its `defer` set; a wait someone else set (the steward's defer, a screened Errand's review, a pause) stays. The event is `deferred` | The old verb `wait` |
| **Program** | The agent program a lead runs in its terminal. Claude Code and OpenCode are the two profiles | |
| **Steward** | The supervisor loop over stalled Issues. Acts deterministically first (wake, re-check, requeue, deliver) and asks an agw workflow when a call needs judgment: wake, requeue, backoff, drop or an Errand, never a Decision | "Never a model" |
| **Judge** | The agw workflow that decides a quarantined signal at its first look (Screen). No model answers a Decision: stored answers of `judge` are from when one did | Ask judge |
| **Backoff** | The steward's "wait for it" about a stall: a timed wait instead of a wake, of one, six and then twelve hours per backoff of the attempt (`kernel/backoff.ts`). Past the three rungs, with the cause unchanged, nothing from a person and nothing but stalls from the lead, it is a drop | Hold, for this answer (judge hold) |
| **Loop** | A named recurring job with a trigger, a budget and one way to act. Its judgment is an agw workflow with its own prompt, tools and skills | Scorer, babysitter |
| **Finder** | A kind of finding a loop files Issues for: the loop plus the finding's first key segment (a probe, a kind of judgment, a self-watch condition, the subject of a retro finding; the plan-tidy finding, which comes back by design, is its whole key and is never gated; stored as `loop_findings.class`). Mostly dropped, cancelled or flat (the figure did not move 10 %) Issues **mute** it for 14 days; a finder with no closed Issue, or one just unmuted, is on probation, one Issue at a time; two Issues for one key in one repo within a week **hold** that subject (`GET /v1/finders`). The host conditions, which ignore dropped and cancelled Issues for both, are in `docs/loops.md` "Finders" | Finding class, held class |
| **Pass** | One run of a loop. A pass claims, commits, calls, records: a replayed pass acts on what the first stored | |
| **Round** | The *n*th ask of a workflow about one subject. A subject has a limited number of rounds | |
| **Review** | The lead's own check of its change, once per ship range, standard or deep. Part of the lead's work, never a factory step | Light review, per-commit coverage |

## Where the owner comes in

| Word | Means | Retires |
|-|-|-|
| **Checkpoint** | Where the factory stops for a person: a Decision, a review of a Concept or of a Spec that waits, an Errand. Never a merge | Taste gate |
| **Artifact** | What a lead hands to a person. One model, four kinds: Concept, Spec, Decision, Report. An Issue owns it, or none does (a standalone Report, `artifact new`); links name the other Issues it concerns; it may belong to one collection (a named set with one lead page, pinned or not). Each revision keeps the session that wrote it, and it may name plans (`artifact new --plan`); a lead's Report without `--issue` is linked to its own Issue. On the Console's screens it is a **document** | |
| Concept | A direction for a whole product, UX or architecture, before building. Three or four per project, ever. Its result goes into the project's `DESIGN.md` | |
| Spec | The lead's plan, written before the code it governs: Build, then Decided, and it fits a page (at most 4000 characters outside details blocks, fenced code and images; submit refuses more, and a Build over eight lines). It does not wait and pages no one; the owner may comment at any time, and the lead hears it, or his verdict, as a note. Only an owner gate's waits for him. A Replan's is answered by the factory's looks_good and its reason (stored as the outcome `settled`) unless a row its block names under `plan` is a gate | Spec screen |
| Decision | One question with its case: a **class** (five reasons it reaches the owner: spend, direction, irreversible, people, security; a choice of taste on what he will see is the lead's), one line on why it is his, the question (one sentence ending in a question mark), two to four options each with what it leads to, what changing it costs and whether it is reversible, the recommendation, what was checked (three lines), what happens with no answer, one optional **exhibit** (before and after, pictures, a diagram, a table or numbers: the change shown, never prose) and the Spec it belongs to. No model stands between it and him: a direction or irreversible one whose recommendation can be taken back is answered at once (`--hold` waits), and else with a default a revert undoes it is listed, pages no one and takes the default after its wait (at most a day); with none it pages him and waits. An ask with no class, or with `own_surface`, `owner_fact` or `look`, is the lead's: nothing is stored, nothing waits, and the answer is "decide it yourself" (stored Decisions of those classes still read). Refused when it breaks a limit, every violation named at once; a second ask on the open one amends it. On the card: the question, why it is his, the exhibit, the options as buttons, then what was checked, the Spec and what waits behind the answer, closed. Raised while its Concept or Spec waits for review, it is about that artifact and waits together with the review. The screens say "why it is yours" for the `class` | Ask (noun), question, decision card |
| Report | For information, never waits. A spike is a Report with a verdict | |
| **Yours** | The owner's list as one read (`factory read yours`, `GET /v1/yours`), made from the needs read and the chats: what is his, in matters (errands, questions of chats and agents, words he was asked for, quarantined signals), by where he does it (`here`, `macbook`, `hands`), with the sentence every screen prints ("Four things, about 8 minutes"). Minutes are the Errand's own; a Decision or gate counts 1, an answered direction question he can still turn counts 1 and holds nothing, a document its words at 220 a minute (a chart view has no time). `blindSince` says the desk loop last worked more than 30 minutes ago while a matter has a check. A quarantined signal and a chat's unanswered question are matters and count. A matter he put off (`factory matter later <id> --until <time>` or `--sign macbook`; `--now` ends it) is out of the count and the minutes and stands in `later` with its time or its sign. It comes back by itself, nothing pages him about it meanwhile, a default due earlier still holds, and the lead hears it once | |
| **Errand** | Something only the owner's hands can do: a portal step, a device run, a 1Password prompt. It reaches the owner only after the screen (rules, then `factory-errand`) passes it. Its **card** says what he needs before he stands up: minutes, why him, what if he leaves it, steps, done when | Hands-only asks, the separate human queue |
| **Request** | An Errand no Issue raised (`factory errand request`, what `ask-human.sh` posts): no lead; it reaches the owner at once, except a request from `ask-human`, which passes the Errand screen first (one an agent can do is closed with the reason). It carries the command to run, where the hands must be (`macbook`, `iphone`, `portal`, `any`), a **done when** or a **check**, an expiry (7 days when it has neither), and a key that replaces an older open request with the same key | |
| **Done when** | A shell command an Errand carries (`--done-when`, a lead's or a request's) that exits 0 when the step is done and 1 to 125 while it is not. It runs before anything is stored (8 s): done, no Errand is raised, nothing waits and the refusal is counted as `already_done`; no answer, the raise goes on. Later the first exit 0 closes the Errand. While he is at the desk the desk loop runs it each tick for at most 5 Errands on his list, the longest unchecked first; else it runs with the desk and errands passes. A command that is missing or killed is broken and the lead is told; a timeout or an unreached `ssh` only notes it. It decides over a check given beside it, and a steward's Errand keeps neither | |
| **Check** | The older form, with the opposite sense: a shell command a request carries that exits 0 while the request is still needed. It runs once at intake and the `errands` loop runs it every hour (30 s, no model): exit 1 to 125 closes the request as `not_needed` with the output, but only once the check has exited 0; until then that exit marks it broken. Anything that could not answer (missing command, timeout, signal) keeps it open with a note. A lead's Errand takes the same check, run by the desk pass. A bare reachability probe (`ssh <host> true`, `ping -c 1 <host>`, `nc -z <host> <port>`) is read the other way: it closes once it passes. The owner's plain done closes whatever the check says, and the note says where they disagree | |
| **Turn away** | An Errand the screen refuses because a token or CLI could do it: the Issue's errand wait ends and the lead hears the reason | |
| **Answer** | The owner's words to an Errand that was a question or met one (`factory errand done <id> --outcome answered --note ...`, the Console's Answer button; the orchestrator may relay them): the wait ends, the lead hears them and that the step was not done. Stored as `not_needed` with `answered`; the same need is not raised again for 48 hours | |
| **Turn back** | The verb (the owner's, the orchestrator's, a member's or the agent of a chat's) that ends an Errand wait without doing it (`factory errand turn-back <id> --note ...`, the Console's Turn back button): the Errand closes `turned_back` and the lead hears the note as its next turn, with "do it yourself". With `--self` the note also holds from now on (Standing word) | |
| **Return** | Sends a handed-back or answered Errand to him again as the same matter (`factory errand return <id> --tried "..."` or `--say "..."`; he himself may return any closed one): a new Errand that names the old one, carries every field of it and the last six lines said on the way. Callers: the lead that raised or joined it, a request's asker (`--key`), a member, the orchestrator, he himself. Only a lead's return on a working Issue makes the Issue wait; no rule for a declined or repeated need applies | |
| **Matter** | One thing open with the owner: a Decision, a review, a gate, a question of a document or an Errand. In Yours, open Errands with the same need and thing are one matter that lists their ids, unless their commands differ. Two Errands that ask one thing are joined (`factory errand join <id> <into>`, the Queue Manager's or the orchestrator's): the first closes as superseded and its Issues wait on the second | |
| **Review wait** | The `external` wait: the Issue's pull request waits on a required review by someone else (a lead's `defer --review`, or an Errand that asks the owner to approve or merge a pull request, which the screen turns away). The `reviews` loop reads it every 15 minutes through `gh` or `glab` and wakes the lead on an approval, a request for changes, a new review comment, a merge or a close, and ends at once with the owner's own note on the Issue (a pass of the loop catches one the table did not end: no reviewer need come), which the lead, or the next attempt when its session is gone, reads. It is never in Yours | An Errand to approve one's own pull request |
| **Desk pass** | The `desk` loop's one pass over every open Errand when the owner returns (a Console read after two hours or more away, the MacBook answering after it was unreachable, or his button "Push what waits to my MacBook"; each starts it at once, as does a MacBook command that reached him and was never pushed) and every six hours otherwise: an Errand whose Issue no longer waits for it is closed with that reason, each done-when or check runs (the resolved ones close and wake their lead), the rest are screened again, and the MacBook commands are pushed through `ask-human.sh push`, every pending one oldest first on a return and one while he is away. `ask-human.sh ask` shows its own dialog, so the pass leaves its request for the first 30 minutes (his button does not), and one whose command ran then is offered again no sooner than six hours after that run while he is away. A push that stays pending while the MacBook is locked or idle waits for the screen (Yours says "waits for the MacBook to be unlocked", or "to be in use"): each tick asks the gate's `in-use` verb, and the screen coming back counts as his return. Waiting, like a MacBook that does not answer, is never a failed run | |
| **Verdict** | The answer on an artifact: Looks good (with an optional note; the lead applies the note and every open comment), Changes, No longer applies. With notes is retired: the API and the CLI still accept `with_notes`, store it as `looks_good`, and a stored one reads as Looks good. Every verdict says who gave it (`by`): the `owner`; the `factory` for him (the default after 24 hours, a settle by rule, a withdrawal); or the `orchestrator`, his delegate, on a Spec that is no owner gate, which he reopens with his own verdict. The last two are never read as his. On an owner gate, a Concept or a Report the orchestrator records the owner's own, on his word (`by: owner`, `relayedBy: orchestrator`) | Needed me |
| **Owner gate** | An Issue filed with the checkpoint `gate` (or given it by a plan row that adds `gate` while no lead has started it), the one way a filer makes the owner read: its lead owes a Spec, that Spec waits, and only the owner's verdict ends the wait (his own, or relayed by the orchestrator on his word). No default after 24 hours, no settle by rule. A gate holds what needs its answer, and that is released by him alone. Only a filer sets it, never triage. It is the one checkpoint: `spec` is retired, read from old plan files and events and never evaluated | |
| **Taste pass** | The weekly retro's reading of the owner's verdict notes, comments and Decision answers in his own words: a judgment preference seen twice becomes a rule in the repo's `AGENTS.md` or `DESIGN.md`; a mechanical one becomes a check shown red once on its past case | |
| **Owner act** | One thing the owner did that the KPI `owner_acts` counts: a Decision he answered, a verdict he gave, an Errand of an Issue he closed, a note, wake, cancel or reopen. The orchestrator's acts and a member's are not his. Counted per 100 Issues closed done or healed; its part `needed_him` is the share of those Issues with at least one act on them. What to do: off target, the friction loop names the largest kind of act | Owner load |
| **Actor** | Who caused an event in the log: `owner`, `orchestrator` (his delegate), `owner:hermes` (Hermes, acting with the owner's rights: it sends the owner's events in the `Sent by` column of the events table, never a verdict or an Errand done, and its acts are counted as neither's; it calls with FACTORY_HERMES_TOKEN as the caller hermes), `lead`, `factory`, the loops `steward`, `judge` and `plan-steward`, and one actor per member of a team: `team:queue-manager`, `team:basalt-maintainer`, `team:throughput-manager`, `team:production-analyst` (the member's name in kebab case behind `team:`; the Production Analyst has no tab or token yet and only files, through the telemetry-review loop). A member has one actor for all its shifts, not one per shift. Which events each may send is the `Sent by` column below; a member sends filing, notes, amends, seats, a duplicate's cancel, an Errand turned back and one closed on evidence, and never a wake, a pause, an answer or a verdict. A member calls the API with a token derived from the owner's for its name (the caller `member`), on the collab rows of `apps/server/src/api/policy.ts` | |
| **Member** | One standing role of a team (the Queue Manager, the Basalt maintainer, the Throughput Manager) with its own token and its own actor. Its acts are neither the owner's nor the orchestrator's: `owner_acts` does not count them, and the friction read shows them apart as the group `team_act` | supervision, Unblocker, Tuner, Upstreamer, Scout |
| **Shift** | One run of a member: it starts, works the member's verbs under the member's actor and ends in an end state. Every shift of a member writes the same actor | |
| **End state** | How a shift ended, as the member records it with `factory team log`: `acted`, `nothing`, `handed`, `needs-owner` or `failed`, and one closing line | |
| **Ask** | The lead's verb that raises a Decision (`factory issue ask`) | |
| **Change (an answer)** | The owner's verb that puts another option in place of an answered Decision's (`factory decision change <id> "<option>"`), one taken for him or his own. The first answer stays stored; the last change holds. The option that holds already confirms it and tells nobody. An open Issue's lead hears it; a closed Issue's work is undone by an Issue the factory files | Overrule, reopen |
| **Answered at once** | A direction or irreversible question whose recommendation can be taken back is answered with it at the ask, unless the lead holds the work (`--hold`) or he decided it otherwise before: nothing waits, he has not chosen it, and he can change it | |
| **Take the default** | The lead's verb that answers its own open Decision with the default it named, once it went on with that option (`factory decision take-default <id> --attempt <n>`). Recorded as answered by `default`, the source saying the lead took it; the Decision no longer holds the Issue, so a ship is not refused for the rest of its wait (a review wait or another open Decision still holds it). A default, taken by the lead or by the wait running out, is no ruling by the owner: where the work files its own next round (a row that files its successor is spend), the lead asks again with no default and says what a round costs (NL54) | |
| **Standing word** | What he answered "from now on" holds (`factory permission list [project]`; `factory permission withdraw <id>` takes it back and what was done stays; `factory permission restore <id>` undoes that for ten minutes). Of a Decision (`factory decision answer <id> <answer> --from-now-on`): scoped to the project and the class, offered to the next `issue ask` of both, which asks again with `--under <id>` (settled at once with the lead's recommendation, answerer `permission`, no wait, no page) or `--under none`. "Do it yourself" (`factory errand turn-back <id> --note ... --self`): scoped to the need (`hands` or `place`; a `secret` or `approval` takes none) and to the thing, `--about` words or match key; the next raise or request of both is answered with it, and `--under <id>` with what was tried reaches him. His own `done` on such a matter ends the word. A work project takes none | Permission (on a screen), rule |
| **Answerer** | Who answered a Decision: `default` or `owner`; or `orchestrator`, answering for the owner; or `permission`, a standing word of his. Stored rows may say `judge`, from when a model answered first. Stored as `settled_by`, a column name kept | Settler |
| **Decision status** | `open`, `answered`, or `withdrawn` (the Issue no longer waits for it: it closed or was cancelled) | |
| **Revision** | One version of an artifact's content. A Decision has one; a Concept or Spec gains one with each `revise` | |
| **Annotation** | A comment anchored by a quote and a path on one revision. A later revision keeps it where the answer stated (`--now`), else where the quote, the words around it or its heading still stand (`domains/checkpoints/place.ts`); with none it stands at the end of the comments, his old words quoted | |
| **Mark** | The owner's note on a running page, kept in his words with the element it points at, its page and its viewport: its own record (`factory.marks`), apart from a Report's annotations. It is a draft until he sends it, then sent, answered once a lead gives it a disposition with a note, and closed; an answer turned back makes it sent again. A Send of a product with chats puts them into a chat as one `marks` message. Its **crops** are two screenshots of its element, as sent and after its fix reached the default branch. A mark on the element of a mark closed in the last 14 days reopens that one. Not a read mark or a visit mark | |
| **Chat** | What the owner and an agent say to each other about one undertaking, kept message by message for good (`factory.thread_messages`), so it outlives any session. It has a number (`/chats/12`; in code it is a thread: `factory thread show 12`), a home product or none, and names every product it touches. A product has many chats, a chat many sessions one after the other and any number of plans; a plan is in one chat at a time. Its home must be in `FACTORY_THREADS`; it may be for a work repo, where it files and steers but lands no plan | Thread or Conversation, as a word on screen |
| **Just talk** | A chat about no product; he may have as many as he likes. Its agent starts in his notes and files or changes something only when he says so there; what it files gives the chat no product and no work. No news of plans or Issues comes into it and it is never asked to close. He may pin, rename, move, join or end it as any chat. `/chats/talk` is the page of them all; the one that once was the only talk stands first there | |
| **Act** | One thing the agent of a chat did: a write of its own, or a plan it landed. It stands under the message of the owner it follows, else as the agent's **own** idea | |
| **Message** | One entry of a chat: a message, answer, question, news, marks or a comment on a document. Its **author** says by which way it came: `owner` (one of his devices through the Console, or his memo passed on by Hermes or sent by the Iris server), `host` (any other call to the API), `thread` (the agent), `factory` or `probe`; only `owner` is his word. A message to the agent is received, reading (taken) or answered, derived from its times; it has one answer | |
| **Letter** | The owner's daily message, at most ten lines, built in code from the Pulse's headline, the plan roadmap and the team record: the plans being built (rows built of all) and being proved (the date of the last read), the plans that ended since the last letter with their verdict (met, missed, unclear, not measured), what the team has for him, the Reports that ask for his comments, and pauses and drains. From 07:00 host time, once a day on ntfy and kept (`factory read letter`); a quiet day writes one too. While the owner is away the away letter replaces it: from 07:00 in the record's zone, at most ten lines, sent once through the page queue (`factory away letter`) | |
| **Page** | One message on the owner's line (ntfy). It carries a checkpoint, is never sent twice, and goes on until the checkpoint is answered. A Decision's lists its options (the default marked) and with two or three of them has a button each that answers it; an Errand's states its command and where it runs. From 23:00 to 07:00 (the host's local time) only a page of an incident Issue goes out; the rest go at 07:00 | |
| **Comment ask** | A Report filed with `--comments-within <hours>`: on Yours until the owner opens it (his read mark) or it is retired, and named in the morning letter. It holds nothing. Its author takes the Report's defaults only once he has opened it, or after the time the line shows | A Report with "defaults apply unless you comment" in its title |
| **Needs** | What waits on the owner right now: Reports that ask for his comments, open Decisions, artifacts awaiting a verdict, open gates on the owner and open Errands. `counts.yours` is the number of matters of `read yours`, as on every screen (the overview, the pin board and the glance too): Errands for one thing are one, what he put off is none, and open chat questions and quarantined signals count. Age takes none off. The read holds one more group beside them: intake | |
| **Intake** | The second group of the needs read: quarantined signals and long waits, with a count of its own (`counts.intake`). A quarantined signal of it is a matter of Yours; a long wait is nothing he can act on | |
| **Set by you** | What he told the factory to keep to, under the closed line "What you told it to keep to" at the foot of Yours: each standing word (with what it covers or, from a turned-back Errand, its matter and your note; since when, how often used and Remove, whose toast has Undo), each project whose queue switch is not `run` (with who set it and why, and Undo into its product's chat) and each Issue you paused, with since when; then each server setting written with an end, until that end. Shown, never counted and never paged | |

## Shipping

| Word | Means | Retires |
|-|-|-|
| **Guard** | A machine check a lead cannot talk past (the deploy lock, a ship refusal). **Evidence** is what a guard reads | gate, in its machine-check sense |
| **Ship** | Land and deploy | |
| **Merge window** | One turn to land: a repo's pull requests land one at a time, so a lead waits for its turn, merges in it and gives it back. A turn that ends without a merge merged nothing, and the lead takes another | |
| **Ship refused** | The guard's answer to a ship that does not hold; recorded, and counted as friction. A review never refuses a ship: it is recorded as evidence | |
| **Release** | One `make deploy` the factory runs itself, for a project whose `project.yaml` states `deploy.cadence`: the newest commit all tests passed on leaves when that time is over, or at once for an incident, a security fix, a change that had been taken back or `factory deploy now <repo>`. Each is stored with its reason (`factory.releases`). Without the key every lead deploys its own change, and there are none | |
| **Landed, waits for its release** | What an Issue reads between its merge and the release that makes it live, in such a project: the `release` wait. Its lead is done; the Watch starts when the live version holds the change, and a red release wakes the lead | |
| **Watch** | The window after a ship (its length is the `project.yaml` key `deploy.hold`, a name kept) | Hold, for the watch |
| **Review status** | Of a ship's review: `covered`, `not_required`, `uncovered`, `unknown`. Recorded with its reason, never a refusal | |
| **Verify** | The check that ends the watch: `make verify`, probes, and for an Issue an alert filed the `alert` check: red while one of its subjects is down (retried, then a regression; held instead, for two of its windows after the ship, where the down is from a window that began before the ship and no other check is red), held while every subject is up but has been for less than one alert window (the alert payload's own interval, else 5 minutes), green after one window up | |
| **Wait** | A pause with a named exit | |
| **Stall** | A wait with a machine cause, the steward's to end | |
| **Pause** | The owner's verb for a started Issue that is to wait: the `paused` wait, which only his word (`factory issue note <id> --wake`) or the time he gave (`factory issue pause <id> --reason "..." [--until <iso>]`) ends. The steward, the Judge and the lead leave it alone; the lead hears it once. A stall or a timer is replaced by it; a dependency, a review of its pull request or a person's wait is not, and an Issue no lead has started cannot be paused. Shown as Paused, on you, and not as a need. The event is `paused` | A note that says "keep paused" |
| **Dormant** | A lead whose Issue waits for a person, a timer or another Issue and whose `claude` the factory **quiesced** (ended); its attempt, worktree and session stay, and the wake **revives** the session. Not a stall: nothing is wrong | |
| **Touch** | The owner acting on an Issue | Zero-touch |
| **Avoidable touch** | A touch the factory should have handled: a Decision answered with the lead's recommendation and no note, an owner note, wake, cancel or reopen. Not the first note of a filing, a verdict on a Concept or Spec, or a done Errand | |
| **Friction** | Any counted waste: an avoidable touch, a refusal, an undelivered note | |
| **Not measured** | A KPI with no figure: nothing was counted in the window, fewer samples than the floor of three stand under a share or a duration, or the source is not there (the usage schema). It never reads as zero, and its card says which. A friction count is read against the window of the same length just before it | |
| **Refusal** | An Issue event the state machine refused, or a ship the guard refused. Counted as friction | |
| **Regressed** | A shipped change that failed its watch: Verify or a probe found it broken after the ship. The lead goes back to work twice, the third time it is a stall | |
| **Production** | What is wrong with the live app now: an open incident (a monitor or you reported it) or a regression (a shipped change that failed its watch), until its Issue is closed | |
| **Sweep** | The weekly pass that checks the project's default branch: build, dependencies, links, security advisories. What it finds is a finding and gets an Issue. A check that could not run is no finding. A finding's chip says how long it has stood, red over 7 days | |
| **Verified** | A shipped change whose watch passed: it is live and Verify and the probes found nothing broken. The Pulse counts these as shipped, one per Issue | |
| **Filed** | An Issue that came into being: the owner's request, an agent's, or a signal triage turned into one. Work counts them once each and names where they came from | |
| **Closed without you** | An Errand that ended with no action from the owner: its check, which had said it was needed before, found it no longer needed, a lead whose Issue raised or joined it closed it as not needed, it expired, a newer request replaced it, or the factory ran its MacBook command through a fixed verb. Nothing to do, and its title says which | |
| **Visit** | The owner's run of visit marks (his touches of the Console) with no gap of 30 minutes. The visit mark starts the desk pass when he returns after two hours away | |
| **First verification pass** | A first watch (the window after an Issue's first ship) that ended passed, not regressed, with CI read. The share of those is a KPI; a pass with CI unread is counted apart | |
| **CI not read** | What a watch's `ci` check says when it saw no CI: the read failed, or the commit had no run ten minutes after the merge (in a project with a `batch` block such a commit waits for its batch instead). It is a mark, not an answer: the watch still passes | |
| **Waits for its batch** | What a watch's `ci` check says of a landed commit that only a full run of many changes can prove: the watch stays open until the first such run that holds it is judged | |
| **Fix-follow** | A shipped Issue whose code lines another Issue's fix or revert commit changed: three lines or more that are 30 % of the fix, found by blame (`factory read fix-follow`). The share of shipped Issues followed within 72 hours is a KPI. The same read says for each shipped Issue an alert filed whether its fault came back by day 3 and day 7 after the close | |
| **Fix commit** | A commit on a project's default branch whose subject is a conventional `fix`, stored by the fix-causes loop and blamed for what it repaired (`docs/loops.md`, `fix-causes`) | Fix class |
| **Cycle** | The time from an Issue filed to closed | |
| **Queue wait** | The time from an Issue filed or reopened to admitted (a lead started); settling and the chain are part of it, the time up to a date it was filed to wait for is not | |
| **Window point** | A point of the five-hour Max window that an Issue's sessions used, per Issue | |
| **Cost** | Dollars the usage schema priced for an Issue's sessions, joined at read, never copied | |
| **Long wait** | An Issue in a timed wait of an hour or more with other open Issues waiting behind it. It stands in the needs read, under intake, until the wait ends | |
| **Stale** | An item of the needs read that has waited more than 24 hours | |
| **Surface** | Console, Herdr, Iris, Argo, ntfy | |
| **Caller** | Who a request comes from, decided by its token alone: `owner`, `orchestrator`, `hermes`, `agent`, `machine`, `signal`, `read` or `member`. What each may do: `docs/guide/running.md`, Callers | |
| **Flow** | The read model of Issues by state over time (`GET /v1/flow`), read by Work and the projects; **Chain** is its graph | |
| **Work** | The Console's one place for every Issue (`/work`): its List is every change in the order of its stations, with what cannot start yet beside it; Flow and Chain are its other views | Board, for Flow |
| **Pulse** | The Console's home screen until the Overview took `/`. Its plan lists stand on How fast (`docs/design/fast.md`), how long the work lasts on Products | |
| **Change** | One row of the change stream: a kind, ids and states, never words. Its **cursor** (`<txid>.<seq>`) resumes the stream without losing or doubling a change | |

## The host

The figures of the mini’s host, read once a minute from the host (`top`, `vm_stat`, `sysctl`). A figure the host could not read is a dash, never zero.

| Word | Means | Retires |
|-|-|-|
| **CPU busy** | The share of all the host's cores that were working (user plus system time), percent, from `top`. 100 % is every core fully used, the rest is idle. It says how much of the machine is in use, where **Load** says how many threads wanted it. What to do: near 100 % for many minutes while Issues wait on the host means the host is the limit; read Load next, and wait rather than start more | |
| **Memory used** | The RAM in use, in GB of the RAM installed, as Activity Monitor's Memory Used counts it: app memory plus wired plus compressed. Cached files are not in it, so a high figure is real use, not a full cache. GB here is 1024 x 1024 x 1024 bytes. What to do: nothing at normal pressure; read Memory pressure before acting on a high figure | |
| **Swap used** | The part of the swap file the host has written memory out to, in GB of the swap's current size (macOS grows it on demand, so the size is not a limit). Swap stays full after its cause is gone, so a high figure alone is not a fault: swap that keeps growing is the alarm, and admission turns new leads away above 75 % of the RAM in swap or a fast rate of swapouts. What to do: if it keeps growing, read Memory by class in `factory read throughput` to find what writes memory out; a full but steady swap needs nothing | |
| **Memory pressure** | The kernel's own verdict on memory: normal, warning or critical. It is the one memory figure that says the host is struggling now: a host can hold 90 % of its RAM at normal pressure. What to do: at warning or critical, read Memory by class in `factory read throughput` to see what holds the memory; new test slots are held back until it is normal again | |
| **Load** | The number of threads that wanted a core, averaged over the last minute (the 1-minute load average). It is a count, not a percentage, and it is not CPU busy: on 12 cores load 4 is a third of the cores' worth of threads, load 12 is one thread for every core, and above that threads wait. It also counts threads waiting on the disk, so it can be high with the CPU quiet. Admission uses load because a storm of waiting processes (git, tests) starves everything on the host whatever the CPU percent says. What to do: above the load ceiling nothing new starts, so wait it out; read CPU busy to tell real work from threads stuck on the disk | |
| **Load ceiling** | The load above which no new lead is admitted, stored with every minute so the page reads the ceiling that was in force. Under the throughput rule it is 3 per core. What to do: minutes above it are minutes Queued Issues waited; a ceiling that is crossed every day is the next improvement to file | |

## The figures on a card

Every number on a Console card has a word here or in a table above, and its definition says what the figure counts and, after "What to do:", what to do about it. `apps/console/test/copy.test.ts` fails on a card with no such word.

| Word | Means | Retires |
|-|-|-|
| **Active time** | How long a lead worked on this Issue, summed over its attempts. Time spent waiting on a person, a timer or another Issue is not in it. What to do: when elapsed time is far above active time, read History to see what it waited on | |
| **Turns** | How many times a lead was prompted and worked until it stopped: the brief, each note, each wake. What to do: many turns on a small Issue means the lead was steered a lot; read the notes in History | |
| **Tokens out** | The tokens a lead's sessions wrote, from the usage data, summed over the attempts; the tokens read in and the cache are beneath it. What to do: a high figure on a small Issue is a lead that rewrote a lot; compare the attempts | |
| **Cache read share** | The share of prompt tokens a lead read from the cache instead of fresh. What to do: higher is cheaper; a low share on a long attempt means the context was rebuilt, so look in History for a restart or a compaction | |
| **Shipped this week** | How many Issues closed done in the last 7 days across all projects, against the 7 days before. What to do: a fall while Issues are Queued means something holds them; open Work and read what keeps Issues from starting | |
| **Binding reason** | The queue reason that kept Issues waiting for the most hours in the window, with how many Issues it held. What to do: it is the limit worth lifting; open the Issues it names and read their reason | |
| **Issues closed** | How many Issues closed in the window, whatever the outcome (dropped and cancelled ones too, which the cycle KPI does not time), with the mean per UTC day. What to do: a fall while Issues are Queued means something holds them; read Binding reason next. | |
| **Test slot wait** | How long a step waited for a test slot before it ran: the median over the window and its 90th percentile. What to do: a 90th percentile past 10 minutes with the load low means the base slots are too few; raise them in the settings in force. | |
| **Avoidable cost** | The open improvement that costs the factory most, in minutes of queue wait or MiB over the memory budget; without one, the standing tenants' memory against its budget. What to do: it is the next thing worth fixing; open the improvement's Issue | |

## Events

Every event an Issue takes (`apps/server/src/domains/work/events.ts`). An event naming an attempt, a watch, a wait or a
checkpoint is for that one only: a late one the factory sent is ignored, and a late one a lead sent is refused.

<!-- generated:events:start (apps/server/scripts/language-reference.ts: do not edit) -->

| Event | Means | Sent by |
|-|-|-|
| `filed` | Triage made it an Issue; it begins `settling` | owner, orchestrator, owner:hermes, factory, team:queue-manager, team:basalt-maintainer, team:production-analyst, team:throughput-manager, `thread:<n>` |
| `settled` | Triage and the chain are done; it may be queued. Carries the refined Kind when triage corrected an owner's or agent's request, and the size triage judged (`small`, `medium`, `large`) | factory |
| `admitted` | Capacity lets a lead start: the next attempt | factory |
| `lead_started` | The attempt's lead runs in its terminal, on the seat it records (tier, effort, the role row: `lead`, `light`, or the filed seat's, and the program when it is not Claude Code) | factory |
| `lead_gone` | The attempt's lead was refused at its start (any other failed start is tried again, uncapped) or ended; twice a new attempt, the third time a stall, which the steward requeues at once with a note, else once, an hour after it stalled; after three new starts in all only a note starts another, and one signal is filed for the cause | factory |
| `moved_host` | The attempt ends so its work goes on elsewhere (`drain`, `host_lost`, `to_mini`, `account`): the Issue queues again with no restart counted (a drain of a waiting Issue keeps its wait and queues when the wait ends; a `wall`, `unreported` or `blocked` wait queues at once), and `to_mini` or a third lost host pins it to the mini | lead, factory |
| `seated` | The owner set the seat (tier and effort, or a role of the table, resolved now) the next lead starts on; taken while the Issue is `settling` or `queued`, refused once a lead has started, and a seat that asks to move up is refused once the Issue was moved up; it ends the strong row a move-up named | owner, orchestrator, owner:hermes, plan-steward, team:queue-manager, team:basalt-maintainer, team:throughput-manager, `plan:<commit>`, `thread:<n>` |
| `named` | The short name pages show (`short`) was set or changed (`issue name`, a plan row's `name:`); no lead hears it and no state moves; a closed Issue refuses it | owner, orchestrator, owner:hermes, factory, plan-steward, team:queue-manager, team:basalt-maintainer, team:throughput-manager, `plan:<commit>`, `thread:<n>` |
| `noted` | An amend or a note is recorded and typed to the lead; while it waits, when the wait ends. A note that asks nothing of a lead at work is typed to no working or watching lead: that every alert, or only some, is up again (`recovered`, `partial`), or a `silent` one, such as the red default branch, whose fix `factory land` names when its merge guard refuses. A lead is never typed its own note, except a `session note` to its own session, which asks for typing | owner, orchestrator, owner:hermes, factory, steward, judge, plan-steward, team:queue-manager, team:basalt-maintainer, team:throughput-manager, `thread:<n>` |
| `ask_refused` | Iris refused to put an owner Decision or gate to the owner as a question (`checkpoint`, `kind`, `reason`): recorded once per refused ask, so the Issue's timeline names it; no state moves and no lead is told. A refused review ask is not recorded here: it goes by ntfy | factory |
| `amended` | What the Issue was filed with changed (`issue amend`): the whole facts and the free text as they stand, each changed key with its new text, the reason and the filer; the earlier text stays in the log. A brief built afterwards quotes the latest only; a working or watching lead hears the changed keys as a note, a waiting one when the wait ends. The state does not move; one that changes nothing is ignored, a closed Issue refuses it. `steward` is the one key a caller inside the server writes (`amendStewardKey`), shown apart; a filer may only remove it | owner, orchestrator, owner:hermes, factory, steward, plan-steward, team:queue-manager, team:basalt-maintainer, team:throughput-manager, `plan:<commit>`, `thread:<n>` |
| `asked` | A Decision is raised and the Issue waits for its answer; during a review wait the lead's ask is added to that wait (same `since`, same `told`) | lead |
| `answered` | A Decision got its answer; one raised during a review wait leaves the wait's list, and the wait ends with the last item. Stored answers from before the steward stopped asking may carry a time under the key `hold` | owner, orchestrator, owner:hermes, factory, judge |
| `submitted` | A Concept or Spec is handed over for review | lead |
| `verdict_given` | The owner's Verdict on it; with Decisions still open the wait goes on until the last answer, and the lead hears verdict and answers in one note. The factory sends it for a Concept or Spec nobody answered in 24 hours, flagged Issue or not (the lead goes on with its defaults) and to withdraw a review its Issue moved past; his delegate sends it for a Spec that is no owner gate, and relays the owner's word on everything else (actor `owner`, `relayedBy`) | owner, orchestrator, factory |
| `errand_raised` | The lead needs the owner's hands, or a stall only a person's hands end | owner, orchestrator, lead, steward, team:queue-manager, team:basalt-maintainer, team:throughput-manager |
| `errand_done` | The owner did the Errand (or his delegate the orchestrator, a team member or the agent of a chat closed it on evidence: `confirmedBy`, never an approval Errand; a chat's agent also closes one as not needed on a message of the owner in its chat), or answered it instead of doing it (`answered`: his words, the step not done; the orchestrator may relay them), or something ended its wait without his hands: the screen turned it away (`turnedAway`: the reason; with `awaits` the Issue then waits on that pull request's review), or the desk pass found its check no longer needed (`resolved`). A lead may close an Errand its own Issue raised or joined as not needed, with a note: the Errand stores `closed_by: lead` and the event is sent as `factory` | owner, orchestrator, factory, judge, team:queue-manager, team:basalt-maintainer, team:throughput-manager, `thread:<n>` |
| `paused` | The owner, or the agent of a chat, paused a started Issue: the `paused` wait, which only his word or the time he gave ends (an agent ends its own, or any on a later message of his); the steward and the lead leave it alone | owner, orchestrator, owner:hermes, `thread:<n>` |
| `errand_turned_back` | The owner, the orchestrator, a team member or the agent of a chat turned the Errand back: not done, and `note` says what to do instead; the lead hears it as its next turn, tries it itself and, where it cannot be done, returns it (`factory errand return`, which raises a new Errand that names this one) | owner, orchestrator, owner:hermes, team:queue-manager, team:basalt-maintainer, team:throughput-manager, `thread:<n>` |
| `deferred` | The factory moved a lead's wait off a superseded Issue to the one that replaces it (`replaced`), or: the lead waits until a time, until other Issues close, or until a release or pull request it names (`--gate`); the steward defers a working or watching Issue behind a queued Issue of its repo that waits for the claim it holds, and says why | lead, factory, steward |
| `stalled` | A machine cause stopped the work: `wall`, `unreported`, `blocked`; a lead's block may say it is out of its depth (`depth`) | lead, factory |
| `moved_up` | A light lead, or a lead on a lead-row seat filed with `moveUp`, struggled (a second stall, a block out of its depth, a second refused ship, an ordering slip not counted, a regression of its first watch): its attempt ends and the Issue queues again for a lead on the `lead` row, or, from the lead row, on the `strong` row (`to`) with the lead's handover (`handover`, or `ask` when the factory asks the leaving lead for it); one step each, never twice | factory |
| `handed_over` | `factory land` reached the merge window of a lead above the light row: its attempt ends and a session on the light row lands the Issue in the same worktree, once; `back`: that session could not land and gives it to the seat that built it | factory |
| `woken` | A wait that needs no person ended; it names the wait | owner, orchestrator, owner:hermes, factory, steward, `thread:<n>` |
| `shipped` | The lead landed and deployed: the watch begins; where the project releases on a cadence (`release`), the Issue waits for the release that holds its commit | lead |
| `released` | The live version holds the change of an Issue that waited for its release: the watch begins | factory |
| `watch_passed` | Verify ended the watch green | factory |
| `regressed` | The change broke something; the lead goes back to work twice, the third time it is a stall | factory |
| `reopened` | A closed Issue opens again within 30 days | owner, orchestrator, owner:hermes, factory |
| `cancelled` | The owner's stop; or the filer's withdrawal (`issue withdraw`), sent by the factory with `by` naming the source | owner, orchestrator, owner:hermes, factory, team:queue-manager, team:basalt-maintainer, team:throughput-manager, `thread:<n>` |
| `closed` | Ended without a watch: done or dropped by its lead, dropped by the steward from a stall, healed before a lead started, dropped before a lead started by the plan steward as a duplicate of another open Issue | lead, factory, steward, plan-steward |

<!-- generated:events:end -->

## Also separated

- **Cancel** is the owner's stop of an Issue; **withdraw** is the filer's take-back of an Issue only its own signals made, while no lead has it. "Stop" stays Claude Code's hook.
- **Review level** (standard, deep) is not **model tier** (haiku, sonnet, opus).
- **The owner's call** (product direction, spend, irreversible data loss, other people, security policy, big architecture)
  is not a triage field.
- Deleting code in git is not irreversible data loss.

## Warp, mapped

| Warp | Here | Difference |
|-|-|-|
| Work item | Issue | Same: a reply continues it, a repeat does not duplicate it |
| Foreman | Steward and Judge | A model in every path there; code first here, a workflow only to decide |
| Triage, spec, implement, review agents | One lead with subagents | A handoff between agents costs context |
| Checkpoints: spec, question, merge | Decision, Concept or Spec, Errand | No merge; specs are rare |
| Inbox | Yours | |
| Self-improvement, scorers | The friction loop | Counting first, a model past a threshold |
| Factory as code | `project.yaml`, roles, prompts, agw workflows | |
| Human touches per PR | Avoidable touches per Issue | Minus the touches the owner wants |
| Factory and product engineering | The same words | |
| Ends at a mergeable PR | Ends at production evidence | |

## The Issue, as the code has it

Generated from `TABLE` (`apps/server/src/domains/work/table.ts`) and the wait table (`apps/server/src/domains/work/issue.ts`); `make check` fails when a block is stale. The machine, as a state, the event that moves it and the state it reaches (a wait names the reasons the event enters or leaves):

<!-- generated:machine:start (apps/server/scripts/language-reference.ts: do not edit) -->

| State | Event | Next state |
|-|-|-|
| (new) | `filed` | `settling` |
| `settling` | `settled` | `queued` |
| `settling` | `cancelled`, `closed` | `closed` |
| `queued` | `admitted` | `working` |
| `queued` | `cancelled`, `closed` | `closed` |
| `working` | `lead_gone`, `moved_host` | `queued` |
| `working` | `lead_gone` (lead_gone), `asked` (decision), `submitted` (review), `errand_raised` (errand), `paused` (paused), `deferred` (timer, dependency, external), `stalled` (wall, unreported, blocked), `shipped` (release) | `waiting` |
| `working` | `shipped` | `watching` |
| `working` | `cancelled`, `closed` | `closed` |
| `waiting` | `moved_host` (wall, unreported, blocked), `woken` (lead_gone) | `queued` |
| `waiting` | `noted` (external), `answered` (decision, review), `verdict_given` (review), `errand_done` (errand), `errand_turned_back` (errand), `woken` (timer, dependency, wall, unreported, blocked, regressed, external, paused, release) | `working` |
| `waiting` | `woken` (dependency), `shipped` (timer, dependency, external, release), `released` (release) | `watching` |
| `waiting` | `cancelled`, `closed` (timer, dependency, wall, unreported, blocked, regressed, external) | `closed` |
| `watching` | `regressed` | `working` |
| `watching` | `deferred` (dependency), `regressed` (regressed) | `waiting` |
| `watching` | `watch_passed`, `cancelled` | `closed` |
| `closed` | `reopened` | `queued` |

<!-- generated:machine:end -->

The waits:

<!-- generated:waits:start (apps/server/scripts/language-reference.ts: do not edit) -->

| Wait | Exit | Stall | Ends |
|-|-|-|-|
| `timer` | no person | no | woken by the clock at the time the lead deferred to, or the end of a backoff the factory gave it |
| `dependency` | no person | no | woken by the chain once every Issue it is after has closed and every gate it names has passed |
| `wall` | no person | yes | woken when the account's window opens again |
| `unreported` | no person | yes | woken by the lead's next turn or the steward; one whose context fills up again in a fresh session too is left waiting |
| `blocked` | no person | yes | woken by the steward after it re-checks the cause |
| `lead_gone` | no person | yes | woken by the steward: a new attempt |
| `regressed` | no person | yes | woken, backed off or dropped by the steward |
| `decision` | a person | no | answered by a default or the owner |
| `review` | a person | no | verdict given on the Concept or Spec by the owner, and every Decision the lead raised about it answered |
| `errand` | a person | no | errand done by the owner's hands (or the orchestrator's, with evidence), closed not_needed with a note by its Issue's lead or by a chat on his message, answered by the owner, or turned back with a note |
| `external` | no person | no | woken by the review poll when the pull request is approved, gets changes requested or a new review comment, merges or closes, or by the owner's note |
| `paused` | a person | no | the owner's word (a note with wake), or the time it was paused until; the steward never ends it |
| `release` | no person | no | released by the release loop once the live version holds the landed commit, or woken by it when that release is red |

<!-- generated:waits:end -->

<!-- generated:outcomes:start (apps/server/scripts/language-reference.ts: do not edit) -->

Outcomes of `closed`: `done`, `dropped`, `healed`, `cancelled`.

<!-- generated:outcomes:end -->
