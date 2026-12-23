# Loops: the rules behind them

The loops, their intervals and the workflows they ask are in [Loops and agw](architecture.md#loops-and-agw). This page holds the rules each one applies.

What each loop decides and files (the rules are in the named docblocks; `docs/guide/loops.md` lists them):

- `leads` (`app/leads-tick.ts`): spool replay, start, notes, finalize, the outbox. `planning` (`app/planning-pass.ts`): plan rows whose `after` rows
  closed, dependency and timer waits whose time came, and the Replans (`read/owner-waits.ts`). `watch`: verify and probes ([Quality](architecture.md#quality)).
- `checkpoints`, `send` (`app/checkpoints-loop.ts`): rechecks, Decision steps, unscreened Errands, Spec revisions that wait, the owner's pages.
- `steward` (`app/loops/steward.ts`, `domains/planning/stall.ts`): wakes, requeues, nudges, claim deadlocks. `factory-steward` answers a stall the rules
  leave open: wake, requeue, backoff, drop, errand or none, never a Decision. A drop files the undone work as one signal, then closes the Issue
  `dropped` only when an Issue keeps that work; else it stays open on the ladder's top rung with intake's reason. A quiet lead is not idle while a merge-line call from its worktree waits (`adapters/selfwatch/merge-line.ts`). The main checkout of a
  project with a live lead is read from local refs (`domains/leads/checkout.ts`).
- `triage` (`app/loops/triage.ts`): fingerprint, routes, correlation; `factory-triage` gives a new Issue its kind and size, or names the Issue a signal belongs to. It adds no edge.
- `friction` (`app/loops/friction.ts`, `domains/improve/friction.ts`): the week's counts (`read/friction.ts`) against rules: a rate per Issue closed with a
  minimum sample of 10, or a bare count for the serious patterns (a lead that stopped reporting, a lost lead, an undelivered note); a regression is 0.05 per
  Issue closed from 3. Every 4xx is a row of `api_refusals` (`api/refusals.ts`). The pass files no finding for a pattern, a KPI off target, a judge over its line or an Errand repeat (a need that reached the owner twice in
  14 days, `domains/improve/errand-repeats.ts`): they are the retro's reading list, and it files nothing but the retro signal (`domains/improve/retro.ts`), when none went in 7 days, with that list in its text; the
  retro also reads what the owner typed in his own sittings (`apps/cli/src/retro-sittings.ts`, part 2g) and files the corrections made in two of them. The
  retro's Report names the three largest sources of waste (`read/retro-waste.ts`; the queue hours of a drain are a line of their own, `drain`, not waste). The retro lead files each fix as a finding (`signal file --subject <figure key> --figure <n> --direction`,
  `app/retro-findings.ts`): a finder named for the subject, the same gate and ledger as every finder, read again 7 days after its Issue closes (`READ_AFTER_DAYS.retro`).
- `hygiene` (`app/loops/hygiene.ts`, `domains/hygiene/`): one project a tick, a throwaway checkout of its default branch swept by the probes of
  `packages/contract/src/hygiene-catalogue.ts` (rendered as `docs/hygiene.md`; no probe calls a model). `factory-hygiene` judges stale documents against the
  code. A probe with a `fix` is fixed by script first (`adapters/hygiene/fixes/`); for a pull-request repo the bump lands inside the merge window and nothing
  is deployed (NL44, NL46). `planLifecycle` (`domains/hygiene/hygiene-lifecycle.ts`) closes and reopens Issues by their keys. Settings: `hygiene:` in `project.yaml`.
- `selfwatch` (`app/loops/selfwatch.ts`, `domains/improve/selfwatch.ts`, `overload.ts`, `standing.ts`): fifteen deterministic conditions, no model. Most are the
  factory itself on this repo; `health_line` (a `factory read health` line standing 30 minutes), `doctor_red`, `budget_breach` (a project's `budgets:`
  against its last 24 hours of `step_costs`; also a `fast` budget no run of 7 days measures) `start_fault` (an attempt tried 60 minutes without starting, `domains/improve/start-faults.ts`) and `step_host_hold` (a step host held for over 30 minutes: somebody has to repair it) are not. The
  `fail` share counts only steps outside a lead's worktree (a clean tree at a commit of the default branch is a lead's probe before its first commit, still left out), so a lead branch's red-green loop is left out
  (`failBreachHeld`). A subject files once through the finder gate; changed evidence files again as a note. A red default branch is filed by intake alone.
- `ci-ledger` (`app/loops/ci-ledger.ts`, `githubCiLedger`): the finished workflow runs and their jobs in `factory.ci_runs` (30 days), one row per attempt (the key is repo, run id and attempt): a rerun's earlier attempts are read from GitHub and kept, so a failure a rerun turned green still counts. A figure of runs or durations takes a run's newest attempt (`read/ci-attempts.ts`), a figure of failures every failed attempt, and a head's CI time its first attempt; a rerun counts apart as `reruns`. `read throughput` shows the
  runner wait per project and the hosted jobs across repos (`runners`), since the repos share one limit.
- **GitHub's budget** (`adapters/github/meter.ts`): the account's 5000 REST requests an hour are shared by the server and every `gh` of every session.
  The server's own REST fetches go through one meter (its `gh` subprocesses do not, so they are in `used` and under no caller): conditional GETs (a 304 spends nothing), and counts per caller. The host pass stores the counts and the used
  figure per window every minute it has any, so a restart loses at most a minute, and reads `rate_limit` every five (`factory.github_budget`, 14 days; the highest any answer said, as GitHub's replicas disagree). `read host` shows it as `github`.
  Under 15 % left, the GitHub intake poll and the CI ledger wait for the reset. A factory session's `gh run watch` refreshes every 60 s
  (`integrations/claude-code/bin/gh`, put on PATH by `factory hook session-start`): at gh's own 3 s one watcher spends the whole hour.
- `screen` (`app/loops/screen.ts`): up to 10 quarantined signals a pass, one `factory-screen` call each outside any transaction; a failed call holds the
  signal with a backoff of `min(10 min * 2^n, 6 h)`.
- `errands` (`app/loops/errands.ts`): hourly over open requests: `expired` past `expires_at`, a `check` run for up to 20 a pass, and from 24 h old
  `factory-errand-needed` (only `not_needed` with a reason closes it, by `judge`).
- `reviews` (`app/loops/reviews.ts`): every 15 min over `external` waits (`gh pr view`, `glab mr view`); a failed read changes nothing.
- `desk` (`app/loops/desk.ts`, `domains/errands/desk.ts`): every 15 min, asks whether the desk pass is due (the owner back after 2 h, the MacBook answering
  again, the Console's button, 6 h since the last), then runs checks and pushes MacBook commands, one a pass while he is away.
- `fix-causes` (`app/loops/fix-causes.ts`, `domains/hygiene/fix-commits.ts`, `fix-follow.ts`): every 6 hours, the conventional `fix` commits of 35 days, and the
  code lines each later fix or revert rewrote from each ship's `landedRange`. An Issue is followed when one fix of another changed three or more of its
  code lines, and those are 30 % of the fix (`fix_follow_72h`). No model.
- `host` (`app/loops/host.ts`, `domains/capacity/classes.ts`): every minute, one reading of the host (`host_samples`), one `lead_samples` row per attempt
  worktree (steps under `factory slot run` are not charged to the lead), and the class of every process (`step`, `lead`, `factory`, a tenant, `system`,
  `owner`, `other`; `host_class_samples`, hourly `host_class_hours`; a class's CPU includes its processes' ended children, and the busy CPU no class holds is the class `unseen`, beside the busy core seconds and process starts per second of `host_samples`). The slot aim runs in the same pass.
- `basalt-drift` (`app/loops/basalt-drift.ts`, `domains/basalt/drift.ts`, `adapters/basalt/sources.ts`): hourly tick that acts once a day, from 07:00 host time, for the Basalt Maintainer. One hash of npm's newest `basalt-ui`, `basalt-server` and `basalt-config`; each consumer's pins, its newest commit under its basalt paths (configured roots, `DESIGN.md`) and its waivers with an `upstream:<id>` mark, with a reason ending `no basalt-ui gap` (no gap, not untagged), and untagged; each library's commits past its newest tag and the changie fragments added since it (its own project's, or none named); the open library Issues and a consumer's basalt Issues; open referrals to the member. A source that cannot be read keeps its last value. An unchanged hash writes nothing; a changed one stores a row of `factory.basalt_drift` with the parts and the diff: what moved, and the wake reasons (library release, pin changed, consumer basalt diff, a library Issue queued or waiting 2 hours, hand-off), each of which enters the Basalt Maintainer's wake queue in the same transaction, so one run is one shift. The first run stores the baseline and wakes nobody. A work repo is never read; a `package.json` under `fixtures/` or `spikes/` pins nothing. Every pass also files the bump Issues (`app/loops/basalt-bumps.ts`, `domains/basalt/bumps.ts`): a consumer behind npm's newest release within its major gets one Issue a day, actor `factory`, Haiku high, quoting basalt-ui's migration rows and Breaking entries or the other libraries' `MIGRATING.md` sections at the release tag. Its targets are its keys in `loop_findings` (loop `basalt`, finder `basalt-bump`): a newer release amends the open one, a target asked once is not asked again, and an open Issue titled `Bump basalt...` filed by hand holds the consumer. The finder has no gate: it is never on probation or muted. A major port is never a bump: `planBumps` names it for the Maintainer's weekly Decision batch.
- `letter` (`app/loops/letter.ts`, `domains/team/letter.ts`): every 5 minutes; from 07:00 host time until the quiet hours, today's letter is built once, stored in `factory.letters` (one row a day) and sent on the owner's line until it takes it (at-least-once, as a page). Its plans are `read plan-roadmap`'s (`letterPlansOf`): a `Building:` and a `Proving:` line, each listing what fits and counting the rest; a paused plan is on neither, and a roadmap that cannot be read costs those two lines. The text is redacted as a page's is, cut to 160 characters a line and ten lines. Another track adds a section by an entry in `LETTER_SECTIONS` and its facts in `LetterFacts`. `factory read letter` shows it; the read token has no row, as it quotes people's words.
- `pin` (`app/loops/pin.ts`, `pin-board.ts`): every 5 minutes, the factory board (`read overview`, `needs`, `runway` and `plan-roadmap`, redacted as the read token sees them: what waits on him, three figures, the last three own-repo Issues that closed shipped in 24 h, the programmes by plan name with their build rows and what a built one waits for) as the pin `factory` on his phone (Iris), PUT when its content changed or, unchanged, once it is 10 minutes old, so the card never reads stale; off unless `FACTORY_IRIS_URL` and `IRIS_TOKEN` are set. No model.
- `asks` (`app/loops/asks.ts`, `app/checkpoints-asks.ts`): every 15 seconds, the owner's questions on his phone (Iris), off unless `FACTORY_IRIS_URL` and `IRIS_TOKEN` are set. It takes back an ask whose Decision, review or gate the factory settled, amended or replaced, places the question of an owner gate (which has no page), long-polls every open ask for 20 seconds and records, then reports, each answer once. No model. `docs/operations.md` "Pages to the owner".
- `team` (`app/loops/team.ts`, `domains/team/queue-manager-wakes.ts`, `read/team-wake-facts.ts`): the Queue Manager's wake check, without a
  model, composed only while `FACTORY_TEAM` names it. Every 45 seconds, the events: a need whose Errands (grouped as the friction loop groups them) were raised
  twice within 48 hours, one wake per time the need came back; 3 Issues of one finder, else one repo, filed within 30 minutes (one finder's Issues each to a different repo are a fan-out, no burst), each Issue in one burst only (from midnight to 07:00 host time a burst folds and waits:
  a night of bursts is one shift, `domains/team/wakes.ts`); an
  owner's `team note`; a failed shift of its own (a shift only a failed one had woken wakes nothing more). `team refer` queues its wake itself.
  Every 45 minutes, the sweep: each Issue of `read stale-waits` once a day, and no Issue ready for 60 minutes (`queue_intervals`) while an
  account and the host (leads under the lead aim) have room, once a day. A reason names ids, never a repo or an Issue's words. No condition, no wake, no shift.
- `shifts` (`app/loops/shifts.ts`, `app/team-shifts.ts`): every 10 s, one shift pass for each member of `FACTORY_TEAM`: start its tab on a
  due wake and type the shift, watch the running one, clear a full context, end a paused member's. Not composed while the setting is unset.
- `digest` (`app/loops/digest.ts`): every 3 h, built in code from the Issues (`project_digests`). `throughput`: once a day; see The throughput loop.
- `telemetry-review` (`app/loops/telemetry-review.ts`, `domains/improve/telemetry-review.ts`): a daily beat that asks `telemetry-review` once per product and ISO week (the call is claimed under the week, `claimRound`: a repeated pass finds the claim or the answer and asks nothing; a failed or unavailable call is asked again after 6 hours, three tries in all). A product is a followed project with an upkeep plan (`docs/plan/upkeep/plan.md`, read from the blob the plans' sync stored) that is neither shelved nor closed; its weekly budget (Appetite, "Issues a week", at most 5) and no-gos (the list under Bounds) are read from that file, and a plan whose two cannot be read is not reviewed and is a failed note. The request carries the plan's bound when the Destination's Bound line states it as "no route above <N> times its <D>-day median for <K> daily reads" (null otherwise; a line that is neither that nor "none" is a note of the pass). The request reads the last 7 days of a read-only checkout, with the product's open Issues, the no-gos, at most the budget in findings and 2 dollars. An Issue asleep for a day or more (a timer, a pause or a machine stall, `isAsleep`) is left out of that list, so it covers no fault; the pass notes the count and a finding's signal names up to five of them. A finding whose paths fall under a no-go (a path the entry names is a prefix; besides that, any of its words that names an area, or every word of an entry made of common ones such as "a public API"; "any file an open row ... names" stands for the paths of the open rows of the repo's other plans) is an idea, and so is every finding once `team:production-analyst` filed the week's budget into the plan: no Issue, one `idea` line in the pass's summary (there is no verb to store an idea outside a ship). Each other finding passes the finder gate under the key `telemetry:<type>:<service>:<slug>` and is filed through intake as a signal into `<project>/upkeep` under that actor; its ledger row holds the figure it was filed against (`figure.after`) and the way it should go. A probe follows a ship: 24 to 48 hours after a watch of an Issue in the product ended (passed or regressed), and when no weekly call of the product was claimed in the last 24 hours, the product is asked once more with trigger `probe`, the ship's commit and time, the window from the ship to now and at most 3 findings, claimed under the UTC day (key `telemetry-review:<product>:probe:<day>`, so one a day however many ships). Its findings are filed exactly as the weekly ones are. An unavailable answer files nothing and is a failed note of the pass. The second read is the next weekly answer, not a query of the factory's (`judgeRaised`): from 7 days after its Issue closed, a closed finding whose key the answer raises again is judged by its new figure (moved, flat or worse); one it does not raise is moved with no number, but only when the answer holds findings and fewer than the call's most. So a quiet answer judges nothing, a full one only the keys it raises, and a probe or a failed call nothing.
- `reaper` (`app/loops/reaper.ts`, `domains/leads/reaper.ts`): every 5 min ends the processes of closed lead attempts, by their `FACTORY_SESSION` and
  directory. Unknown processes, pid 1, this server and its ancestors are never touched. SIGTERM first, SIGKILL on a later pass.

**Dated work** (`issue new --not-before`): the Issue queues as any other, its queue reason is `date` (`opensAt`) until the instant passes, and no inferred
edge makes another Issue wait behind it. A lead's `issue defer --until` is cut to 24 hours (`deferIssue`); with `--dated` (and a `--reason` naming the event) it is cut to 30 days, for a filed Issue that waits on a dated event.

**Inferred edges** (`planning_edges.inferred_by`). Triage adds none (`settleRule` answers `size` where it once answered `ask`): a settle answer's kind and size are taken, its edges are
never read. The `inferred_by` column records who added a standing edge.

**Edge readiness** (`planning_edges.ready_since`, `recordReadiness`): each admission look decides an Issue's edges as if they were gone. The first look that
finds it admissible sets `ready_since` on its unsatisfied edges. An edge held that way until `satisfied_at` was not needed; one that held it while something
else would have refused it was needed.

**Finders** (`domains/improve/finders.ts`, the gate in `app/loops/gate.ts`). `hygiene`, `selfwatch`, `throughput` and `telemetry` pass one gate. Of a finder's ten
newest decided Issues (at least 3), a share above one half that were dropped, cancelled or read again as `flat` or `worse` mutes it for 14 days. Then it is on
**probation**: one Issue at a time until one closes done and its figure is not read as flat or worse (a figure that cannot be read counts as not flat). A finder with no closed Issue is on probation too. The third finding of one key in one repo
within 7 days is not filed: that subject is **held** (`factory read finders` lists the holds). Host conditions (`load_over_ceiling`, `swap_growth`, `capacity_lock`) ignore dropped and cancelled Issues: those neither mute nor hold them.

**The ledger** (`domains/improve/ledger.ts`, `factory.loop_findings`): which Issue a loop's finding opened, and the figure it was filed against. The loop reads
the figure again `READ_AFTER_DAYS` after the Issue closed (the retro 7, the others 3; throughput counts from the ship) and stores a verdict: `moved`, `flat`
(within `FLAT_WITHIN`, 10 %, for every loop and the retro), `worse` or `unmeasured`. A finding with no figure (hygiene's `judgment`) is `flat` when the next
full pass raises the same key again, `moved` when it does not. `GET /v1/finders` (`app/loops/finders.ts`) answers per finder:
its figure, `READ_AFTER_DAYS`, the Issues `measured` (`moved`, `flat`, `worse`), those `unmeasured` and the list dollars of its Issues
(null while the usage schema cannot be read). The `friction` loop's old rows stay in the ledger and out of the read.

`factory read agents` (`read/agents.ts`) shows what each agent's filings became over one window of filing days (default 14), with one row per finder loop, `steward` and member. Each row counts the Issues filed, their outcomes, noise among the closed ones (the finders' rule), the owner's acts on them and their lead sessions' list dollars. `factory issue list --filed-by <agent>` opens one agent's Issues.

**The judge ledger.** `GET /v1/judgments` (`factory read judgments`, `read/judgments.ts`) checks each judge's answers
against what followed, from `issue_events` and the tables the judges already write: no column of its own. Each answer is
`stood`, `overruled`, `raised_again` or `unknown` (its horizon has not passed and nothing contradicted it, or it is no judge's to decide, an old `judge` dismissal; left out of the
share). A steward answer may carry `checked`, what it looked at; it is stored with the call (`loop_calls.answer`) and
shown on the newest answers that did not stand. One SQL expression per judge says it (`outcomeOf`; an edge's is `edgeOutcomes`), and the case file's precedents use the same ones, a triage call by the edges it added:

| Judge | Did not stand |
|-|-|
| The steward (wake, requeue) | the Issue neither moved nor had its lead start a turn within 30 minutes, or stalled again with the same first line of the stall text it answered (`unreported` for an idle lead) within a day |
| Triage | an amend whose words came back as an Issue of their own within 14 days, or an ask it found covered that came back as work within 14 days; an edge whose Issues touched no common file (`read/edge-need.ts`) |
| The screen | a dismissed fingerprint came back within 14 days as an Issue of its own or was promoted (a repeat that only noted an open Issue is the alert firing again) |
| The Errand screen and check | the same need (match key or one-line ask, same repo) was raised again within 14 days |

A repeated alert is one answer: the screen's and triage's lines count a subject (source and fingerprint) once per window. Each line shows its answers and, beside them, how many were decided (stood plus did not stand, the base of the share). The window is 30 days by default, as an answer needs up to 14 to count as stood; the Targets screen shows the three newest that did not stand.
The friction loop reads 30 days of it (`THRESHOLDS.judges`) and puts `judge:<judge>` on the retro's reading list when more than 0.2 of at least ten
decided answers did not stand; the figure is the share. A work repo's
words are blanked for the read token.
