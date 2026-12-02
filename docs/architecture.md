# Architecture: what is built

**A modular monolith on Bun: plain TypeScript and zod, Postgres as the only store, domains with no I/O behind ports,
Elysia at the edge, and a generated CLI.** Words
follow `docs/language.md`; the rules a change must keep are in `AGENTS.md`; why something is as it is, in
`docs/decisions.md`; the teaching text is `docs/guide/`. This page says where things are and how they fit; what is not
built is the last section. A rule is one line with the symbol that holds it, and the symbol's docblock has the
reasoning. Paths not starting with `apps/`, `packages/`, `docs/`, `scripts/`, `tests/` or `config/` are under
`apps/server/src/`.

## Layout

```
apps/
  server/     Elysia app: domains, application services, adapters, read models; migrations in apps/server/migrations
  door/       the alert door: loopback, one token (`machine`), posts alerts and refusal reports to the server
  cli/        `factory`: commands generated from the OpenAPI document, plus hook, slot, land and more
  console/    the Console: a Vite and React PWA; the server's second listener serves its build
packages/
  contract/   zod schemas: every request, response and event; the OpenAPI source; the spool format the hook shares
  client/     the CLI's transport, including the change-stream follower
  accounts/   the Claude Code subscription picker and `claude-account` (`packages/accounts/docs/accounts.md`): a pure
              rule over ports; the server reads it in-process (`adapters/planning/accounts-source.ts`)
tests/
  scenarios/  use cases against a real server and Postgres with fake hc and agw: the acceptance suite
  e2e/        Playwright against a seeded server: every Console screen, and the source of the README's screenshots
integrations/ client pieces other machines install: the Claude Code hook entries, the Herdr glance mod, rd's contract
config/       roles.json (tier and effort per role), infra.json (host to repo), throughput.json (the counting epoch)
scripts/      deploy, verify, launch, env-file, merge-guard, and the build's checks (boundaries, vocabulary, README)
deploy/       LaunchAgent templates
docs/         product, language, architecture, operations, decisions, plan format, research, evidence
```

## The server

```
apps/server/src/
  kernel/        Result, ids, clock, keys, the event envelope, agw call types, WORKFLOWS. Imports nothing else
  domains/       pure: types, rules, state machines, ports (interfaces). No I/O, no SQL, no Elysia
    intake/        signal envelope, trust and routing rules, fingerprints, incidents, correlation
    planning/      projects, plans, the chain, queue order; the steward's stall rules, settling, queue edges
    capacity/      accounts and windows, memory, load, repo claims, queue state, test slots, admission
    work/          the Issue: events, the total transition table, effects, the review wait
    leads/         attempts, the brief, notes, session state from hook events, the stop rule, the reaper
    quality/       the ship gate, evidence, the watch and verify
    checkpoints/   Decisions, artifacts and revisions, collections, the owner's pages, rechecks
    errands/       Errands and requests, need, triage by rule, match keys, the desk
    hygiene/       probes and findings, the lifecycle, scripted fixes, dependency refresh, fix commits
    improve/       the loops that watch the factory: selfwatch, overload, throughput, friction, retro, digest, ledger
  app/           use cases: one transaction to claim, the port call outside it, one to record
    loops/         the runner (`passLoop`, `createSaid`) and each loop's pass with its `LoopSpec`
  adapters/      postgres stores, hc terminals, agw, git, ntfy, blobs, intake pollers, the hook socket, uptime, otel
  api/           Elysia route groups, auth and the caller policy
  read/          read models (SQL projections) for the API and the stream
  compose-*.ts   wiring of each domain; `compose-loops.ts` hands each loop its ports and builds the runner;
                 `main.ts` boots, takes the process lock first and shuts down in order
```

**Rules, enforced in `make check` by `scripts/boundaries.ts`:**

- `domains/*` import only `kernel` and their own folder. A domain reaches another only through `app/`.
- Each domain owns its tables. `read/` crosses them and is read-only.
- A port is an interface in its domain; an adapter in `adapters/` implements it; tests use fakes of the same
  interface.
- Only the unit of work, the migration runner and the read models' bounded read (`read/bounded.ts`: read-only, with a
  statement timeout) open a transaction. A port is never called inside one: claim, commit, call, record.
- Every port returns `Result<T, PortError>`; only a programming error throws. `PortError.kind` is `timeout`, `gone`,
  `refused` or `unreadable`. Two classes need none: a port whose adapter cannot fail into its caller, because a failure
  is already a value of the answer (`null`, `false`, a run with no exit) or is swallowed (a cached reading, a
  best-effort write); and a store or read port, which runs inside a transaction, where a throw rolls it back.
- An intake poller reads the outside world and hands signals to the sink; it touches nothing else of the server.
- `apps/cli/src/hook.ts` imports only `node:fs` and the spool half of the contract.

## The Issue machine

States (stored; screens show the three counts and the reasons of `docs/language.md` "Where work stands", `reasonOf` in
`packages/contract/src/reasons.ts`; `scripts/vocabulary.ts` fails `make check` on a state word or a count label that is not the table's in a screen's text):
`settling`, `queued`, `working`, `waiting`, `watching`, `closed`. `apply(state, event)` is a total table in
`domains/work/table.ts`: every cell is a transition with its effects, a named refusal or a named ignore, and a missing
cell fails `tsc`. The state, wait, event, queue reason and outcome tables in `docs/language.md` are generated from it and the contract.

- **One writer.** `app/` stores the event, the new state (`UPDATE … WHERE id = $1 AND version = $2`) and the effects
  in an outbox in one transaction, then the outbox runs the effects (`app/outbox.ts`): claimed with a lease, retried
  with a doubling delay. Boot gives back every claim still held on an effect, a watch, a Decision step or a page: one
  process holds the process lock, so each is a dead process's. A late event that names an old attempt, watch, wait or
  checkpoint is ignored or refused by the table.
- **Facts.** An Issue's facts are the notes it was filed with (`issue new`'s first note, a plan row's and its later
  changed-facts notes), each carrying them as data (`sheet`, `kernel/sheet.ts`; an older note is read back from its
  text, where a line starting `lowercase_name: ` begins a fact). `factory issue amend` (`POST /v1/issues/:id/amend`, the
  owner's row of the policy; `app/issue-amend.ts`) records `amended` with the whole result, so every later reader (the
  brief, triage's and the queue's words, the light rule, the Judge's case, `chain --paths`, `issue show`'s notes) takes
  the latest; in triage's and the queue's words and the Judge's list of open Issues, an Issue made from a signal keeps the
  signal's text first. A caller inside the server writes the one key `steward` through `amendStewardKey`, which the brief
  shows under its own heading. A note that carries an amend is cut at 24,000 characters, not 4,000. An amend by the owner
  or his delegate counts as their word wherever a note does (the steward's spent-ladder check `ladderSpent`, the Judge's `overruled`).
- **The filer.** `filed`, `noted`, `amended` and `cancelled` may carry `filer` (`packages/contract/src/filer.ts`): the session and the working directory's base name, sent by the CLI in one header (`x-factory-filer`). It is kept for the owner's Issue verbs, his Replan filing and ask, and a Replan's cancels (not the factory's own edge notes); a missing header is no filer. A hand-written verb sends none. `issue show` prints it, never to the read token; `issue list --filer-session <id>` lists a session's Issues, closed ones included.
- **The owner's pause.** `factory issue pause <id> --reason "..." [--until <iso>]` records `paused`: a working Issue
  waits as `paused` and its lead hears it once; a stall or `timer` wait is replaced by it silently; a second pause
  updates in place; other waits, an unstarted Issue, a watch and a closed Issue refuse. It is no stall (the steward
  and the Judge never see it), a lead's `block`, `defer`, `ask`, `ship` and `close` are refused with the pause named,
  and the repo claim is free. It ends with `woken` from the owner or orchestrator (`factory issue note <id> "..."
  --wake`) or once `until` has passed (the planning pass); the steward's wake is refused.
- **A review wait takes Decisions.** While an Issue waits for the verdict on a Concept or Spec, the lead may raise and
  amend Decisions about it (`wait.decisions`, each linked by `decisions.artifact_id`). The wait keeps its `since` and
  `told` and ends when the verdict is given and every such Decision is answered, in either order (`verdictGiven`): one
  `note_lead` covers both.
- **Model test** (`apps/server/test/work/model.test.ts`): a seeded generator plays random event sequences and checks
  invariants: a machine wait always has an exit that needs no person; a wait on the owner always states what it holds;
  a closed Issue reopens only by its verb, within 30 days.
- No XState, no workflow engine. Events in Postgres plus a row version are the whole mechanism (NL11).

## Signals and triage

Every input is one envelope (`packages/contract/src/intake.ts`) and goes through `receive` in `app/intake.ts`; the answer is a
triage outcome (`docs/language.md`).

- **Sources.** The owner (`factory signal`), agents (`agent:<repo>`), the alert door (Kuma and HyperDX), and two pollers: GitHub
  (`adapters/intake/github.ts`) and launchd. `repo` comes from the route, the door registry or the caller, never from an outside
  payload. A failing check is an `incident`: its fix goes past the repo's `leads` cap, and while it is unsolved only its fix is admitted.
- **A red Actions job** starts its Issue with its failed steps and the end of the first log (`adapters/intake/github-job.ts`). One
  workflow's checks are one open Issue (`openOfWorkflow`; `docs/guide/signals.md`).
- **App feedback** (`POST /feedback/<app>`) is trust `outside`; its fingerprint is the repo or app and the title, never version or route.
- **No route**: a monitor with no route is placed by the heal pass (`domains/intake/place.ts`). Down past 10 min and unplaced, it is
  filed in `FACTORY_HOME_REPO` when set, else held after 6 h (`unroutedHeldMs`).
- **Backlog.** `FACTORY_GITHUB_BACKLOG=1` files every open issue of each polled project on the first pass after a start; unset it after
  (`docs/settings.md`).
- **Who may file where** (`domains/intake/rules.ts`): a work repo hears the owner (NL18) and the lead of an Issue of any project, who
  speaks for him; an unknown repo hears no one, a project the automatic sources its `signals:` lists. Outside text, machine sources and an agent signal with no filer Issue are dropped
  (`work_repo`).
- **Alert subject**: the monitor a door route names, with the HyperDX group as `<monitor> [<group>]` (`alertSubjectOf`).
- **Incidents**: alerts on one host or dependency inside `FACTORY_INCIDENT_WINDOW_MIN` join one incident and one Issue while one is still down.
- **Quiet** (`domains/intake/quiet.ts`, no model): an alert whose Issue closed without a ship keeps its subject quiet for 24 h from the
  close; firings in that time wait for the day's end, and an `up` ends the quiet. Three Issues with no ship in seven days make the next
  one `Fix or retune the alert: <subject>` in the project the last closing note names. No source sends a severity.
- **Evidence** (`domains/intake/evidence.ts`): a `down` Issue starts with `history` (the subject's last ten `down` and `up` events and its
  firings in 24 h and 7 d), `before` (its last three Issues: outcome, shipped, 300 characters of the closing reason) and, for a log
  alert, `look` (the `agw hdx query` commands and the window's error spans). All from the factory's own record; no outside service.
- **Amend or new.** A loop finding is matched by its key alone (`findingKeyOf`): an open Issue of that key takes it as a note; one closed
  within its repeat window (24 h, or `LoopFinding.repeatWindowMs`) counts a repeat; else it files anew. Other signals that clearly overlap an
  open Issue's title amend it. Otherwise `factory-triage` sees the open and day-recent Issues and answers amend, "already settled", or
  neither. `POST /signals` waits for it at most `triageWaitMs` (8 s). A retro lead's finding (`--subject`) is a loop finding of loop `retro`: it passes the finder gate before intake and is matched by its key;
  `Drill: <case> failed` joins only an open Issue of its case.
- **Grace**: a `down` waits out its door route's grace (10 min unless `factory door route-set --grace-ms`), or a project's heal rule,
  which runs `make restart` in its repo first (`adapters/intake/runbook.ts`). An `up` inside the grace files nothing. A repeat raises the
  subject's count; its lead gets a note at the first repeat, then at most one an hour. A `down` during a watch is a regression at once.
- **Bot**: an issue by `github-actions[bot]` is trust `machine`; its subject is the repo and the title without dates and run numbers
  (`workflowSubject`), and while it is open each further one adds a note (`botIn`).
- **Quarantine**: an outside signal is held and reaches a lead only when the owner, his orchestrator or the Judge promotes it, fenced as
  data. A later one with a promoted signal's fingerprint notes the open Issue, else is held anew. Dismiss takes a reason of 1 to 500
  characters (`dismissed_by`: `owner`, `orchestrator`, `triage` for an ask the workflow found covered, `screen`, `probe`, or `judge` on rows stored before the two were told apart, which the screen's line lists as unknown). A **probe** (`probe: true`) files nothing and never reaches triage.
- **Screen** (`domains/intake/screen.ts`): the Judge's verdict on a quarantined signal can only promote, dismiss, or join the one open Issue it
  was shown. The first look decides; a `leave` becomes an Issue with the screen's recommendation as the lead's steer.

## Capacity and leads

What runs on this host, and why an Issue waits. The reasons are in [the capacity guide](guide/capacity.md) and [the leads guide](guide/leads.md);
every setting a loader reads, with its default, is in [settings](settings.md). Each rule names the symbol that holds it.

**Admission** (`domains/capacity/admission.ts`) is pure and decided again at every claim, in this order:

- **Queue**: `drain` starts nothing, except an incident in a project's drain; the message names who set it and why (`capacity_queue_states`).
- **Doctor** (`domains/capacity/doctor.ts`): a red `doctor` target holds the project's Issues queued and skips its hygiene `check` probe.
  The self-watch's `doctor_red` Issue is not refused. A doctor that cannot run admits.
- **Boot grace** (`domains/capacity/boot.ts`): for 30 minutes after boot, no lead until the newest samples show low load and memory; then one lead every 2 minutes.
- **Load** (`domains/capacity/host.ts`, `hostRule`): a load ceiling in multiples of the cores. A process storm is the selfwatch loop's finding, no gate.
- **Memory**: the swap-out and swap ceilings of the host reading. Nothing is reserved on top for a repo or a lane. Refusal kind `memory`.
- **Disk** (`domains/capacity/disk.ts`): a fit of the repo's worktree footprint (p80 of ten attempts) against free disk less headroom
  (10 GiB or 10 % of the volume, so about 90 % used, under the disk alert's 93 %). Kind `disk`. Disk is no cap.
- **Lanes and claims**: `lanes` caps a resource inside a repo (`domains/capacity/lanes.ts`); `leads` caps the repo's claims. A fix is never held.
- **Test line and lead aim**: `lineRefusal` (kind `tests`) and `aimRefusal` (kind `aim`, last) hold new leads; see Test slots.
- **Account**: `packages/accounts` decides which accounts are open and in what order (`adapters/planning/accounts-source.ts`); no count of leads
  closes one (NL61). The picker still skips an account at its own limit (a window at 100 % or a rate limit, `isSpent`) whatever the verdict says. A reading not renewed for ten minutes admits nothing. An account a turn ended on a 401 stays closed until its login Errand closes (`account_auth_marks`).

**Walls and moves.** A lead that hits an account's limit stalls as `wall` until the window resets (`wallResetAt`, `windowOf`), and the account is marked limit-hit until then (`windowHit`, `hitUntil`: the package's `exhausted` mark, which the picker honours over any sample). A quiet turn on an
account the factory closed below its own limit is a lead working, not a wall; `holdWalledLeads` stalls it only when the account is `spentOf`.
While its account is closed and another is open, the steward moves the lead (`moveWalled`): the same session resumes under the other
account's `CLAUDE_CONFIG_DIR`. A woken lead takes its admitted account, which never refuses its resume; owed places go oldest first.
A resting lead (dormant, a shell, or its turn ended) whose account is `spentOf` is moved the same way before a note
reaches it or its session is restarted (`moveSpent`). Claude Code asks first when `--resume` names a session another account began ("This
session belongs to another account", then "Copy this session to ...?"); the start's proof (`prove`) answers both from the screen
(`accountDialogKeys`), since an unanswered question holds the lead silent for as long as nobody presses a key.

**API errors** (`domains/leads/apierror.ts`, `kindOfApiError`). A turn that ends on an API error fires `StopFailure`. A transient error (429, 5xx,
a timeout, a 403 `authentication_failed`) gets one `continue` after a growing delay, at most five per incident; three leads failing within five
minutes are one staggered edge incident (`STAGGER_MS`). An auth error (401, a revoked token) marks the account and raises one login Errand.

**The lead's life**

- **Start** (`app/leads-start.ts`): claim, worktree `factory/<issue>-<attempt>`, terminal, then the brief (`domains/leads/brief.ts`). A start the host
  fails is retried by the outbox at most 5 minutes apart, the attempt keeping its number and claim. Only a refusal is a lost lead.
- **Program** (`LeadProgram` in `domains/leads/ports.ts`): a lead is a program in a herdr-core terminal. `adapters/hc/terminals.ts` speaks only to the
  core and asks the program's profile for its arguments (start and resume), environment, the step before a start, whether an argv is the program,
  the screen (a note's prompt, a turn ended on an API error, a question before it runs), its event kinds, transcript directories and the section it adds to the brief. Two profiles:
  Claude Code (`adapters/programs/claude-code.ts`) and OpenCode on an open model (`adapters/programs/opencode.ts`, the role row `open`). OpenCode starts through one launcher
  (`FACTORY_OPENCODE_BIN`, dotfiles' `scripts/oc-lead`: tier word in, model out, no model id here) with the session id derived from the spawn key, takes no account, and reports its turns through a
  plugin (`integrations/opencode/factory-lead`) that calls `factory hook` with Claude Code's payloads; it has no subagents, so its brief says the lead reviews its own ranges. A work project's Issue seated on
  that row starts on the lead row, with a note (`leads-start.ts` `seatFor`). A terminal carries `factory.program`; one without it is `claude-code`, and a resume keeps
  the program the session ran on. Stop is the core's `terminal.kill` for every program.
- **Hooks** (`factory hook`): the spool and the socket; the server replays the spool with idempotent keys. Session state is derived, never stored.
- **Notes** (`app/leads-note.ts`): typed once, the delivery key claimed first. A note from the owner binds the lead; the factory's, the steward's and the Judge's are data.
- **Quiescing** (`domains/leads/quiesce.ts`): a lead quiet in a wait is ended and marked dormant; worktree, branch and session id stay. Never quiesced:
  a stall, a turn in progress or with background work, a process under it, a slot in its worktree. The wake resumes the session (`HcTerminals.revive`, Claude Code's `--resume`).
  A live terminal that runs no agent after a restart is a lost lead (`lead_losses`).
- **Stop rule** (`domains/leads/stop.ts`): a lead that stops with nothing reported is sent back once; the next stop is let through.
- **Finalize** (`app/leads-finalize.ts`): transcripts archived (zstd, kept `FACTORY_ARCHIVE_RETENTION_DAYS` days). The worktree and branch go when their
  commits are on the base (`git cherry` for squashed patches). Tracked files that are only gone are restored first and hold nothing; untracked files are copied to the archive, build output is deleted, and a kept tree of a
  closed Issue is looked at hourly (`app/leads-sweep.ts`). On close every `factory/<issue>-*` branch goes once it is on origin's default (`adapters/git/branches.ts`).

**Backoffs** (`kernel/backoff.ts`). The steward's backoff is a timed wait: one hour, doubling per backoff of the attempt, at most twelve (five
rungs). Past the last rung, with the same cause and nothing from a person since, it is a drop. An awaited event with no Issue and no pull request is
`issue defer --until`, never a block.

### Replan

A Replan is an Issue (`Replan: <project>`) whose lead rereads the plan against the open and recently closed Issues and proposes a Spec:
new, changed or dropped rows, `after` edges to add or remove, Issues to cancel or re-file. Every non-obvious choice is a Decision raised
before the Spec is submitted. The owner files one with `factory plan replan <project> [--ask "..."]`; the factory files none. What waits behind a
stopped head is the plan steward's (below), which needs no lead. A gate holds what needs its answer; a Replan frees the rest: a dependent is freed
only when its work stands under every answer the owner can give and a revert undoes it. A proposal with an empty `plan` that cancels nothing is
applied at once through the ship path; any other change goes to the owner. One Replan is open per project.

### The plan steward

The `plan-steward` loop (`app/loops/plan-steward.ts`, rules in `domains/planning/plan-steward.ts`) frees what waits behind a head that stopped, and adds what it can prove to an Issue that still waits. It is kicked by
a change and reads these events, each with Issues or plan rows behind it: an Issue its lead reported blocked, or one that stalled a second time in
one attempt (`issue_blocked`, `issue_stalled`); a head that has waited two hours on an Errand, a Decision, a review or a timer (`head_waits`); a row held
behind an `after` row that closed without shipping, which also covers an Issue closed dropped or cancelled with rows waiting after it (`row_held`). An
Issue that waits after a closed one is woken by the planning pass, so no event is needed for it. A fourth event has no one behind it: an Issue no lead has started (`settling` or
`queued`) that was filed ten minutes ago, whatever filed it, an incident and dated work aside (`issue_waiting`, once per Issue and version, the version being the newest fact, note or
amend of anyone but the plan steward). No Issue waits for it: settling, admission and a lead's start never ask whether it has read, and an Issue a lead started is not read. For each event `factory-plan` is asked once under
the key (project, event, subject, version); its answer is kept with the call (`loop_calls`, loop `plan-steward`, scope the project) and applied once.

`edge_remove` and `prio` are applied on every event. `amend`, `seat` and `join` are applied on `issue_waiting` alone, to the subject alone and only while no lead has started it;
`edge_add` and `split` stay stored with the call, unapplied (a split is compared against Issues with none before it is applied). On `issue_waiting` an edge is taken out only if the factory inferred it
(`inferred_by`); a stated edge (`--after`, a plan row) is freed on a replan event alone. An edge between Issues goes through `removeAfter`, with a note on the freed Issue (actor `plan-steward`) that quotes the proof. A `prio` goes through `setPrio`
only on an Issue no lead has started, only raising it and never above the subject's own priority (the request's `prio`; none sent removes every prio op), with the
same note. A row with `checkpoint: gate` is never changed. An op whose target is an unfiled row is an edit of `docs/plan.yaml`, which the server cannot make:
the loop files one Issue per project, `Plan steward: <project>` (a chore, settled by the factory, no Spec owed, no verdict awaited), whose facts hold
the exact edit and its proof; further edits reach it as notes. Its filed event carries `loop: plan-steward`, which admission reads as urgent, like an
incident: it takes no place of the repo, since it changes one file.

On `issue_waiting` the subject's own writes, all by the actor `plan-steward`: `amend` writes its own `steward` key through `amendStewardKey`, never a filer's key, and an empty value undoes it;
`seat` goes through `seatIssue` (`resolveSeat`, its notice and move-up rules unchanged) with the op's `why`, and never changes a seat its filer stated or the owner or the orchestrator set;
`join` closes a duplicate of another open Issue as `dropped` with a reason that names the other, and puts the duplicate's words on the other as a note. An Issue with others waiting behind it is no
duplicate to drop. The loop's answers are a ledger judge (`plan-steward`): an edge it took out that was stored again within 14 days did not stand.

On a verdict of Looks good the lead edits `docs/plan.yaml` through the ship path and applies edge changes and cancellations with
`factory issue replan <id> --attempt <n> --body '<json>'`. The server gates that verb (`app/planning-replan.ts`, `applyReplan`): the Issue must be a
Replan its lead works on, its latest Spec revision must say Looks good, and every Issue it re-edges or cancels must be of the Replan's project
(a blocker may be any open Issue; a removed edge's dependent may be another
project's open Issue when every Issue it waits after is of this project). The whole call is refused otherwise. The owner-only edge and cancel routes stay shut to a lead; the only
cancel is `factory issue withdraw` (`withdrawIssue`).

### Test slots

`factory slot run` takes a host-wide slot around each heavy command; a wait past 45 minutes exits 75 (`domains/capacity/slots.ts`). A server that is
down grants host-local slots (`~/.local/state/factory/local-slots`), so repair still runs. A run of a few test files (`--quick`) takes the host's
one-place quick lane, with no grant and a 2 minute limit (`docs/operations.md` "Check tiers").

- **Grant**: a base count (`FACTORY_SLOTS`) and the aim above it. A step beyond the base waits while the load tripwire holds (`loadTrip`, `SUSTAINED_LOAD_SAMPLES` in
  `domains/capacity/host.ts`: over the lead ceiling in each of the newest five samples). The trip holds until the newest three samples are at three
  quarters of the ceiling or under. While swap grows or the tripwire holds, only the first step runs.
- **Fit**: a step's peak is learned per project (`stepNameOf`, `domains/capacity/costs.ts`) as the p80 of its eight newest runs; a step with nothing
  learned is sized by a prior and never refused (`stepPrior`).
- **Order** (`lineOrder`): a small step passes a head that does not fit; a passed head's memory is reserved after ten minutes (`reservedStartMs`). An
  `apple` step (`exclusiveStepOf`) runs one at a time, whichever repo runs it.
- **Aim** (`domains/capacity/slot-aim.ts`): once a minute the slot count moves AIMD on the kernel's pressure level and swap. Level 2 halves it once per
  episode; growing swap halves it every minute. It has no static ceiling: five quiet minutes with a waiter add a slot while the load tripwire is clear. The lead aim (`leadAimStep`) gates lead admission by the test line and the load tripwire, never by
  memory pressure, and fails closed with neither read.
- **Holds and results**: each grant is a row in `factory.slot_holds` (`saveSlots`); each wait counts its reason in `factory.slot_waits`; each step writes
  `factory.step_costs` and its JUnit results (`apps/cli/src/junit.ts`). Only a run inside a slot reports.

### Steps off the mini

The step hosts, placement, the MacBook host, the pressure line, runs, results and the bench are in [docs/operations.md](operations.md#steps-off-the-mini), "Steps off the mini".

## Quality

- **Ship** (`app/quality-ship.ts`, `domains/quality/gate.ts`). The lead names the merged commits, or none and the factory finds what the Issue's
  branches landed (`Commits.landed`, by content, never the lead's word). Refusals: no such commits; an Issue flagged `checkpoint: spec` with no Spec;
  a ship while the default branch's CI is still red for the commit it lands at and no later commit has cleared it (`ciStillRed`, NL42); a repeat ship
  after an alert regression that names nothing new while the alert is still down (`alertStillDown`); under deploy mode `make`, a deploying change while
  `make version` names a commit without the landed one (`notDeployed`, NL49). `--repo <name>` reads another repo's landed commits, named with `--commit`
  (`docs/operations.md` "Merging").
- `landedRange` (`base..head` of what the change added to its base branch) is the join from a commit to the ship that brought it; a squash rewrites the
  branch's commits, so `commits` alone is not it.
- **Evidence, never a refusal.** Review is recorded when agw's ledger covers the range; a commit agw routes to light is `not_required` (NL12, NL23).
  Acceptance: one `met:` or `not met:` line per acceptance line, cut at 500 characters; a ship that states none is friction (`unstated_acceptance`).
  CI: the pull request's head CI (`adapters/quality/ci.ts`); red or missing is friction (`unproven_ci`). A project that ships by push records no `ci` evidence.
- **Which paths deploy** (`domains/quality/evidence.ts`): the built-in inert paths equal `scripts/verify.sh`'s; `deploy.paths` globs narrow that.
- **Watch and verify** (`domains/quality/watch.ts`, `app/quality-watch.ts`): the project's `make verify` and probes run on the `watch` loop, so a slow verify
  never holds the leads' pass. A ship with a `--base` is judged by that branch's committed `project.yaml`. A red check is retried with a doubling delay before it is a regression; a red whose failing lines are all host
  reachability is rechecked and counts only six hours after the window (`REACHABILITY_MAX_MS`). A regression returns the Issue to its lead twice, then
  it stalls. A checkout that cannot be read is rechecked, never passed. A verify that reads state the repo does not own is narrowed by `deploy.targets`;
  the factory keeps no list of other owners' lines.
- **An Issue an alert filed waits for its subject** (`alertCheck`, `app/quality-alerts.ts`). Before, only a new `down` during the hold regressed it (`regressIfWatching`):
  a subject still `down` when the hold ended changed nothing and the watch passed. Now each subject (`intake_subjects` rows with a stored alert `down`; a loop's
  finding is none) is one check named `alert`, run with the rest: red while one is down (retried, then a regression), held (`blocked`) while every subject is up for less than
  one alert window, green after. The window is the newest `down`'s `facts.window` end minus start (HyperDX's evaluation interval), between a minute and an hour,
  else 5 minutes (Kuma sends none). The check is never `inherited`: a change that reaches nothing cannot bring a subject back.
- **Unreached reds** (deploy mode `make`): where every accepted ship deploys nothing and holds only inert paths, a still-red target or probe is stored
  `inherited`, not a regression: it reads the live system the change did not reach (`domains/quality/watch.ts`).
- **Inherited reds**: a `make` target that failed the same way before the ship, or in another Issue's regressed watch in the last day, counts green and
  is never retried (one red, one owner). A CI red whose merged commit's first parent was red on the same check is inherited the same way. The watch of a `--repo` ship takes and gives no verify baseline.
- **A cleared CI red** (`Ci.clearedBy`): a later commit containing a red commit that is green, with each failed check passing there, clears it
  (`clearingCommit`). Only the oldest 20 and the newest 10 later commits are read.
- **CI of a pull-request repo** (`ship: via: pr`): Verify reads the default branch's CI for the exact merged commit (`mergedSha`). Running or not yet
  visible is looked at again after `FACTORY_VERIFY_RECHECK_MS`; running past an hour is red; none after 10 min passes with that said. A pass whose CI
  could not be read is marked `unread` and counted apart (`read/ci-unread.ts`). A pending CI wins over a red `make verify` until it settles.
- **Reopen** (`app/quality-reopen.ts`) is the owner's, within 30 days of closing.

## Checkpoints

A lead's wait ends at a checkpoint: a Decision, an Errand (a person's hands), a Spec or Concept (a verdict), or a pull request's review by someone
else. The reasoning is in `docs/guide/checkpoints.md`. Paths are under `apps/server/src/` unless shown. The waits are in `domains/work/table.ts`
(`waitHint`); the verbs in `app/checkpoints.ts`, each sub-machine in its `app/checkpoints-*.ts` sibling.

**Decisions** (`domains/checkpoints/decision.ts`)

- A form that breaks a rule is refused with 422 `missing_field` and every violation named; nothing is stored (`readDecisionForm`).
- No model answers a Decision. An ask in `OWNER_CLASSES` (spend, direction, irreversible, people, security, look) is the owner's. One with no class,
  or `own_surface` or `owner_fact`, is answered `{decision: null, yours: true, say}` and stores nothing (`yoursSay`). A wait over 1440 minutes is read as 1440.
- A lead's recommendation to keep waiting is refused (`refuseNoOpDefault`). With a default a revert undoes, a Decision is in Needs you at once and takes
  the default after its wait (`defaultStep`); with none it pages the owner (`ownerStep`). A lead that built on its default settles it with
  `factory decision take-default` (`takeDefault`).

**Errands** (`domains/errands/`, `app/checkpoints-errands.ts`)

- Need is `secret`, `hands`, `approval` or `place` (`domains/errands/need.ts`). Rules screen first, then `factory-errand`, then the owner: `screenByRule`,
  `screenByNeed` (`errand.ts`); `refuseOffMacbook`, `refuseKeyless`, `refuseBotCheck`, `verbFor` (`triage.ts`); `declinedMatch` (`DECLINE_HOLD_MS`, `app/checkpoints.ts`); `refuseHostClass`, `refuseUndialogable` (`errand.ts`); `refuseMacbookSelf` (`macbook-self.ts`: a MacBook command that
  needs no secret, no physical act and no yes of the owner's is run by the lead over ssh, alias `FACTORY_ASK_HUMAN_HOST`). A refusal stores one `errand_refusals` row. The same need joins the open Errand (`matchKey`).
- `--check` closes the Errand (`runCheck`): exit 1..125 closes `not_needed`; 127 is `broken` (`checkVerdict`). A check runs on the mini, except a MacBook
  report (`MACBOOK_REPORTS`, `adapters/shell/macbook-check-runner.ts`); an unreachable MacBook is `unrunnable`.
- The desk pass (`app/loops/desk.ts`) pushes MacBook dialogs for `secret` and `hands` only, through the dotfiles' ask-human script. A `place` waits on
  Needs you; an `approval` never goes to the MacBook. A push still pending (`PUSH_PENDING`) sets the Errand's `screen_wait` until the screen comes back
  (`screenBack`).
- A done is checked: `finishErrand` reopens an Errand whose check still says needed. A command that fails twice ends (`retireFailed`, `MAX_RUN_TRIES`).
  `approve` (`app/checkpoints-approve.ts`) is recorded consent, not a barrier.
- Turn back closes the Errand `turned_back`. The orchestrator's done needs `confirmedBy` and is never for an `approval`.
- A request (`domains/errands/request.ts`, `SCREENED_SOURCES`) expires 7 days after filing without a check; a new one with the same `request_key` supersedes it.
- Recheck (`recheckOpen`, `withdrawalReason`): an Errand or Decision in front of the owner past `FACTORY_CHECKPOINT_RECHECK_MS` (6 h) is looked at again.
  One its Issue moved past is withdrawn, an Errand still waited for goes to the screen with the newer events, a Decision stays with him.

**Specs and Concepts** (`domains/checkpoints/spec-path.ts`, `app/checkpoints-specs.ts`)

- A Spec flag (`checkpoint: spec`, or `gate` for one only the owner's verdict ends) owes a Spec; `shipIssue` refuses the ship until one exists.
- Where a Spec goes is rule alone (NL53): a lead's Spec is its plan, recorded as settled with no wait (`recordedAsPlan`); an owner gate's, a filed one,
  a revision after Changes and a Replan that changes a plan row go to the owner (`routeSpecs`). No workflow reads a Spec.
- No verdict within `SPEC_WAIT_HOURS` (24 h, `packages/contract/src/lane.ts`): `recheckReviews` defaults it to `looks_good`, or to `no_longer_applies` when its Issue closed.
- The orchestrator may give a Spec's verdict (`delegateRefusal`), never a gate's or a Report's.
- A filed Spec (`factory issue new --spec`) is stored as `filed-spec:<issue>` and starts no wait.

**Reports and collections**: a Report with no Issue never waits or reaches Needs you; a collection's page belongs to at most one collection (`409 refused`).

**Pull request reviews** (`adapters/reviews/pr.ts`): a required review by someone else puts the Issue in the `external` wait; the `reviews` loop wakes the lead on
an approval, a change request, a comment, a merge or a close.

## Loops and agw

A loop is a named tick (`app/loops/runner.ts`: `LoopSpec`, `passLoop`) with a trigger (an interval, or a kick when something
changed), a budget and single-flight passes; `factory loop list` shows each loop's interval, kicks and passes. Its
deterministic part runs in the server; its judgment is a dedicated agw workflow with its own prompt, tools and skills
(`agent-workflows`), called through the agw port with an idle watchdog (`AGW_IDLE_MS`, 10 minutes; `kernel/agw.ts`). A call is
recorded in `loop_calls` under its key, so the next boot takes it up again. The clock runs from the loop's last pass
(`loop_passes`), not from boot.

Every workflow is one entry of `WORKFLOWS` (`kernel/workflows.ts`): its agw name, request and answer schemas, its idempotency
key prefix and its retry rule. A caller asks `agw.run(name, request, key)`; the agw port (`adapters/agw/port.ts`) is the only
code that knows `agw`. An entry marked `failsWhenUnavailable` answers a failed model run with a neutral result whose reason
starts "<name> unavailable:"; the port turns that into a failed call (`gone`), so the retry runs and nothing is recorded as
asked, settled or paged on it. Each entry has an example in `packages/contract/fixtures/loops.json`, parsed by
`apps/server/test/loops/wire.test.ts`.

**The case file** (`casedAgw`, `app/case-agw.ts`, `read/case-file.ts`). Every request of the six judges carries `case` (`JudgeCase`,
`packages/contract/src/case-file.ts`): the Issue as filed and its notes, the owner's notes, the repo's brief (stored `project.yaml` and the head of AGENTS.md,
`adapters/git/agents-head.ts`), its open Issues and edges, the plan rows around it, this judge's earlier answers in the repo, and for the steward the lead's last
words. The database's parts are one bounded read made when the call is, never inside a transaction; every text is scrubbed, and a case over
`CASE_MAX_CHARS` loses its oldest open Issues and precedents first (`fitCase`). A case that cannot be read is left out and the call goes ahead. A work repo's case is
sent like any other (NL22); the read surface shows none of it (NL18).

The loops, their default intervals and the workflows their code asks (generated by `scripts/loops-table.ts`; `make
docs-check` fails when it is stale):

<!-- loops-table:begin (scripts/loops-table.ts) -->

| Loop | Interval | Asks agw |
|-|-|-|
| `leads` | 10 s | none |
| `planning` | 10 s | none |
| `watch` | 10 s | none |
| `checkpoints` | 10 s | `factory-errand` |
| `send` | 10 s | none |
| `steward` | 10 s | `factory-steward` |
| `triage` | 10 s | `factory-triage` |
| `queue` | 10 s | `factory-queue` |
| `plan-steward` | 1 min | `factory-plan` |
| `friction` | 15 min | none |
| `hygiene` | 15 min | `factory-hygiene` |
| `screen` | 10 min | `factory-screen` |
| `fix-causes` | 6 h | none |
| `selfwatch` | 5 min | none |
| `ci-ledger` | 15 min | none |
| `host` | 1 min | none |
| `reaper` | 5 min | none |
| `digest` | 3 h | none |
| `errands` | 1 h | `factory-errand-needed` |
| `reviews` | 15 min | none |
| `desk` | 15 min | `factory-errand` |
| `throughput` | 24 h | none |

<!-- loops-table:end -->

What each loop decides and files (the rules are in the named docblocks; `docs/guide/loops.md` lists them):

- `leads` (`app/leads-tick.ts`): spool replay, start, notes, finalize, the outbox. `planning` (`app/planning-pass.ts`): plan rows whose `after` rows
  closed, dependency and timer waits whose time came, and the Replans (`read/owner-waits.ts`). `watch`: verify and probes (Quality).
- `checkpoints`, `send` (`app/checkpoints-loop.ts`): rechecks, Decision steps, unscreened Errands, Spec revisions that wait, the owner's pages.
- `steward` (`app/loops/steward.ts`, `domains/planning/stall.ts`): wakes, requeues, nudges, claim deadlocks. `factory-steward` answers a stall the rules
  leave open: wake, requeue, backoff, drop, errand or none, never a Decision. A drop files the undone work as one signal, then closes the Issue
  `dropped` only when an Issue keeps that work; else it stays open on the ladder's top rung with intake's reason. A quiet lead is not idle while a merge-line call from its worktree waits (`adapters/selfwatch/merge-line.ts`). The main checkout of a
  project with a live lead is read from local refs (`domains/leads/checkout.ts`).
- `triage` (`app/loops/triage.ts`): fingerprint, routes, correlation; `factory-triage` gives a new Issue its kind, size and Spec flag, or names the Issue a signal belongs to. It adds no edge.
- `queue` (`app/loops/queue.ts`, `domains/planning/queue-edges.ts`): cycles, queued Issues that wait for nothing, the edges the factory added. `factory-queue`
  answers `after` edges and a tie-break order; one ask per repo per `FACTORY_QUEUE_GAP_MS`; never against the owner's `prio`.
- `plan-steward` (`app/loops/plan-steward.ts`, `domains/planning/plan-steward.ts`): a head that stopped or waits two hours, a row held behind one that closed without shipping, an Issue that has waited ten minutes without a lead. `factory-plan`
  answers typed ops with a proof; `edge_remove`, `prio` and, on a waiting Issue, `amend`, `seat` and `join` are applied, the rest stored; at most 3 asks a pass. See "The plan steward".
- `friction` (`app/loops/friction.ts`, `domains/improve/friction.ts`): the week's counts (`read/friction.ts`) against rules: a rate per Issue closed with a
  minimum sample of 10, or a bare count for the serious patterns (a lead that stopped reporting, a lost lead, an undelivered note); a regression is 0.05 per
  Issue closed from 3. Every 4xx is a row of `api_refusals` (`api/refusals.ts`). The pass files no signal for a pattern, a KPI off target or a judge over its line: they are the retro's reading list. It files only the Errand repeats
  (their own finder, 5 a pass: `kernel/signal-budget.ts`) and the retro signal (`domains/improve/retro.ts`) when none went in 7 days, with the reading list in its text; the
  retro's Report names the three largest sources of waste (`read/retro-waste.ts`). The retro lead files each fix as a finding (`signal file --subject <figure key> --figure <n> --direction`,
  `app/retro-findings.ts`): a finder named for the subject, the same gate and ledger as every finder, read again 7 days after its Issue closes (`READ_AFTER_DAYS.retro`).
- `hygiene` (`app/loops/hygiene.ts`, `domains/hygiene/`): one project a tick, a throwaway checkout of its default branch swept by the probes of
  `packages/contract/src/hygiene-catalogue.ts` (rendered as `docs/hygiene.md`; no probe calls a model). `factory-hygiene` judges stale documents against the
  code. A probe with a `fix` is fixed by script first (`adapters/hygiene/fixes/`); for a pull-request repo the bump lands inside the merge window and nothing
  is deployed (NL44, NL46). `planLifecycle` (`domains/hygiene/hygiene-lifecycle.ts`) closes and reopens Issues by their keys. Settings: `hygiene:` in `project.yaml`.
- `selfwatch` (`app/loops/selfwatch.ts`, `domains/improve/selfwatch.ts`, `overload.ts`, `standing.ts`): fourteen deterministic conditions, no model. Most are the
  factory itself on this repo; `health_line` (a `factory read health` line standing 30 minutes), `doctor_red`, `budget_breach` (a project's `budgets:`
  against its last 24 hours of `step_costs`; also a `fast` budget no run of 7 days measures) and `start_fault` (an attempt tried 60 minutes without starting, `domains/improve/start-faults.ts`) are not. The
  `fail` share counts only steps outside a lead's worktree, or a clean tree at a CI-run commit, so a lead branch's red-green loop is left out
  (`failBreachHeld`). A subject files once through the finder gate; changed evidence files again as a note. A red default branch is filed by intake alone.
- `ci-ledger` (`app/loops/ci-ledger.ts`, `githubCiLedger`): the finished workflow runs and their jobs in `factory.ci_runs` (30 days), one row per attempt once the primary key (repo, run id) is dropped: a rerun's earlier attempts are read from GitHub and kept, so a failure a rerun turned green still counts. A figure of runs or durations takes a run's newest attempt (`read/ci-attempts.ts`), a figure of failures every failed attempt. `read throughput` shows the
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
  `owner`, `other`; `host_class_samples`, hourly `host_class_hours`). The slot aim runs in the same pass.
- `digest` (`app/loops/digest.ts`): every 3 h, built in code from the Issues (`project_digests`). `throughput`: once a day; see The throughput loop.
- `reaper` (`app/loops/reaper.ts`, `domains/leads/reaper.ts`): every 5 min ends the processes of closed lead attempts, by their `FACTORY_SESSION` and
  directory. Unknown processes, pid 1, this server and its ancestors are never touched. SIGTERM first, SIGKILL on a later pass.

**Dated work** (`issue new --not-before`): the Issue queues as any other, its queue reason is `date` (`opensAt`) until the instant passes, and no inferred
edge makes another Issue wait behind it. A lead's `issue defer --until` is cut to 24 hours (`deferIssue`).

**Inferred edges** (`planning_edges.inferred_by`). Triage adds none (`settleRule` answers `size` where it once answered `ask`): a settle answer's kind, size and Spec flag are taken, its edges are
never read. The `inferred_by` column records who added a standing edge, and it is the only kind of edge the plan steward takes out of an Issue that merely waits.

**Edge readiness** (`planning_edges.ready_since`, `recordReadiness`): each admission look decides an Issue's edges as if they were gone. The first look that
finds it admissible sets `ready_since` on its unsatisfied edges. An edge held that way until `satisfied_at` was not needed; one that held it while something
else would have refused it was needed.

**Finders** (`domains/improve/finders.ts`, the gate in `app/loops/gate.ts`). `friction`, `hygiene`, `selfwatch` and `throughput` pass one gate. Of a finder's ten
newest decided Issues (at least 3), a share above one half that were dropped, cancelled or read again as `flat` or `worse` mutes it for 14 days. Then it is on
**probation**: one Issue at a time until one closes done and its figure is not read as flat or worse (a figure that cannot be read counts as not flat). A finder with no closed Issue is on probation too. The third finding of one key in one repo
within 7 days is not filed: that subject is **held** (`factory read finders` lists the holds).

**The ledger** (`domains/improve/ledger.ts`, `factory.loop_findings`): which Issue a loop's finding opened, and the figure it was filed against. The loop reads
the figure again `READ_AFTER_DAYS` after the Issue closed (friction 7, the others 3; throughput counts from the ship) and stores a verdict: `moved`, `flat`
(within `FLAT_WITHIN`, 10 %, for every loop and the retro), `worse` or `unmeasured`. A finding with no figure (hygiene's `judgment`) is `flat` when the next
full pass raises the same key again, `moved` when it does not. `GET /v1/finders` (`app/loops/finders.ts`) answers per finder:
its figure, `READ_AFTER_DAYS`, the Issues `measured` (`moved`, `flat`, `worse`), those `unmeasured` and the list dollars of its Issues
(null while the usage schema cannot be read).

**The judge ledger.** `GET /v1/judgments` (`factory read judgments`, `read/judgments.ts`) checks each judge's answers
against what followed, from `issue_events` and the tables the judges already write: no column of its own. Each answer is
`stood`, `overruled`, `raised_again` or `unknown` (its horizon has not passed and nothing contradicted it, or it is no judge's to decide, an old `judge` dismissal; left out of the
share). A steward answer may carry `checked`, what it looked at; it is stored with the call (`loop_calls.answer`) and
shown on the newest answers that did not stand. One SQL expression per judge says it (`outcomeOf`; an edge's is `edgeOutcomes`), and the case file's precedents use the same ones, a triage or queue call by the edges it added:

| Judge | Did not stand |
|-|-|
| The steward (wake, requeue) | the Issue did not move within 30 minutes, or stalled again on the cause of the stall it answered (`unreported` for an idle lead) within a day |
| Triage | an amend whose words came back as an Issue of their own within 14 days, or an ask it found covered that came back as work within 14 days; an edge whose Issues touched no common file (`read/edge-need.ts`) |
| The queue loop | an edge needed or not, as above, or one the loop took back because the Issues share no file (a removal for `owner_wait` says nothing of the edge) |
| The screen | a dismissed fingerprint came back within 14 days as an Issue of its own or was promoted (a repeat that only noted an open Issue is the alert firing again) |
| The Errand screen and check | the same need (match key or one-line ask, same repo) was raised again within 14 days |

A repeated alert is one answer: the screen's and triage's lines count a subject (source and fingerprint) once per window. Each line shows its answers and, beside them, how many were decided (stood plus did not stand, the base of the share). The window is 30 days by default, as an answer needs up to 14 to count as stood; the Improve screen shows the three newest that did not stand.
The friction loop reads 30 days of it (`THRESHOLDS.judges`) and puts `judge:<judge>` on the retro's reading list when more than 0.2 of at least ten
decided answers did not stand; the figure is the share. A work repo's
words are blanked for the read token.

## API, client, CLI

- **Elysia** with zod through Standard Schema and `@elysiajs/openapi`. Who may call a route is the one table in `api/policy.ts`; a route without a row fails
  the tests. A body that does not parse is exit 9.
- **The CLI is generated** from the OpenAPI document (`apps/cli/scripts/generate.ts`) and keeps agw's contract (`docs/operations.md` "The CLI"). Hook, slot,
  lock, land, follow, retro, role and issue schema verbs are hand-written. Retired commands answer with the way to the same thing (`apps/cli/src/retired.ts`).
- **A stop cuts no work** (`shutdown.ts`, `kernel/pass-stop.ts`): the drain signal reaches every pass and none starts after it. A pass that is ended throws
  `PassStopped`, which is neither a failure nor a recorded pass, so the next boot runs it. Requests in flight get 5 s; passes keep a 10 s grace inside the 30 s deadline.
- **A restart is waited out** (`packages/client` `sendPatient`, `apps/cli/src/restart-wait.ts`): a closed port is retried for up to 90 s
  (`FACTORY_RESTART_WAIT_MS`), 10 minutes while `data/deploy.lock` names a live pid. A reset or timeout is retried only for a read or a repeatable write
  (`apps/cli/src/ask-again.ts`). `health get` and the hook never wait.
- `scripts/deploy.sh` restarts nothing when the commit is live and healthy (`FACTORY_DEPLOY_FORCE=1` forces), builds the newer commit when master moved
  (`DEPLOY_ROUNDS`) and dry-runs the migrations in a rolled-back transaction (`apps/server/src/migrate-check.ts`) before stopping the old process.
  No gapless handover: `docs/decisions.md` NL31.
- **Callers and tokens.** The bearer token alone decides the caller: `owner` (required), `orchestrator`, `agent` (a lead), `machine` (the door), `signal`
  (Hermes) and `read`; a caller whose token is unset does not exist. The orchestrator has every owner row except four that are the owner's own judgment or
  hands (an artifact's annotations with edit and delete, an Errand's approve). `ownerTouch` (`read/kpis.ts`) counts the owner alone.
- **Reads** (`/v1/*`, `read/`): the Console's data and the change stream (`read/stream.ts`, resumes from an opaque cursor). `GET /v1/since` (`read/since.ts`) is the
  "since you were here" band; only the owner's read moves the `console_visit` marker (`app/visit.ts`).
- **Health.** `GET /health` answers from memory: a background probe (`read/health-probe.ts`) holds the database facts, so a request never waits for
  Postgres. `ok` is false only for a stopped factory: no leads tick for 20 min (`TICK_DEAD_MS`), no first tick 5 min after a start on a host that is not
  starved, or a database erroring for 5 min. Else `reason` is `starting`, `deploying`, `starved: …` or `failing: …`. The heartbeat carries `routeP95Ms` over
  the server's own routes (`api/route-timer.ts`; the first 120 s after a start are not timed). `/health` does not show a slow route: a route answer of 2 s or
  more (`SLOW_ANSWER_MS`) is logged as it ends (`slow answer: …` in the server's log, `api.slow_answer` in telemetry), so look there first. The reader outside the server is the dev host's Uptime Kuma push monitor, and `GET /v1/machine`, polled by every open Console page, reads load and memory alone (`readMachine`).
- The hook socket is a plain `Bun.serve` unix listener beside the API. Its contract (mode 0600, empty stdout bar the compaction line) is the hook's.

## Perimeter

The API stays loopback. The door is published on the tailnet by dotfiles-private's `tailscale serve` row, the Console
by the mini's dev door on :443 (dotfiles' Caddyfile, NL26); the perimeter is the tailnet ACL by device tag (`tag:mac`,
`tag:phone` and `tag:tablet` to `tag:devhost` on tcp:443; NL25). There is no per-request identity: anything that reaches
the Console reads what the owner reads, plus the owner's fourteen write verbs and never a session start. A write that did
not come through that proxy from another device gets no owner token, so the record says who acted
(`docs/operations.md` "The Console listener"). The door holds only
its own token; the Console proxy never uses the orchestrator's. The Console listener forwards exactly ten answers
(Decisions, artifact verdicts and annotations, Errands done or approved, quarantined signals promoted or dismissed), a
collection's pin and unpin and an account's mode set and clear, guarded against a cross-site page (JSON only bar a
delete, no cross-site fetch metadata, no foreign `origin`, 64 KiB). It starts no session and cancels or reopens no
Issue; promote files one only from a signal already held, dismiss files nothing. The artifact frame (`/frame.html`,
`/frame/*`) is served under its own CSP (scripts, no network, sandboxed); the page's `script-src` stays `'self'`.

## Data

One database, schema `factory`. Migrations in `apps/server/migrations/` apply under an advisory lock with a checksum.
Usage and cost are never copied: they join the `usage` schema at read (`read/usage.ts`), and an Issue's `insights` say
`partial` while a lead is alive.

## The counting epoch and the three answers

`config/throughput.json` holds one ISO time (`FACTORY_THROUGHPUT_FILE` points elsewhere); a missing or bad file stops the start. Nothing before
it counts: throughput, the capacity loop, friction, the ranking and the lead costs start at `max(asked start, epoch)` and say so as `epoch.cut`
(`kernel/epoch.ts`). No row is deleted. A median waits three days after the epoch, the ranking files nothing from a window under a day
(`MIN_RANK_DAYS`), and an improvement filed before it reads `unmeasured`. `read/throughput-answers.ts` writes the three answers the Throughput
page opens on (`host`, `queue`, `cost`). Each read has a test in `apps/server/test/read-models/` that restates its figures in plain SQL.

The reads: `GET /v1/kpis` (`read/kpis.ts`), `/v1/seats` (`read/seats.ts`), `/v1/capacity-loop` (`read/capacity-loop.ts`), `/v1/retro` (`read/retro.ts`; the read
token gets no transcript path and no words), `/v1/throughput` (`read/throughput.ts`), `/v1/sessions` and `/v1/projects` (`read/project-index.ts`).

- **Queue order** (`orderQueue`, `domains/planning/queue.ts`): the fix of a stopped line, then candidates by `prio`, the project's priority (`factory queue
  prio`; owed leads never enter the order), then by number. Inside one project and `prio`, an Issue a loop's finding filed (`loop` on its `filed` event) stands behind
  for `LOOP_BEHIND_MS` unless it is a bug or incident, then by size, aged one size per `AGEING_STEP_MS`, then the `factory-queue` order. Blockers and `prio` are
  never changed by a loop. `PUT /queue/prio` is owner only and not on the Console's `WRITES` list.
- **Edges come back out** when both Issues shipped with no shared path, or the blocker waited on the owner past `OWNER_WAIT_MS`
  (`domains/planning/edge-need.ts`). A kind of edge stops on the measure `readEdgeNeed` (`EDGE_STOP_MIN`, `EDGE_STOP_SHARE`, `kernel/edge-need.ts`); a shared
  file is a proxy for need. Each removal is kept in `factory.queue_edge_removals`.
- **Lead wall time** (`read/throughput-account.ts`): seven places, each taking only the time the earlier ones did not: owner, step, slot, merge lock,
  CI, turn, idle.
- **Build minutes**: CI runs through `githubCiTimes`; a repo whose CI cannot be read keeps its check figures under `build.unreadable`. The six capacity
  figures the ledger compares are `CAPACITY_FIGURE_KEYS` (`packages/contract/src/read-models.ts`).

## Tests

- **Unit** where logic is pure and dense: the machine, correlation, the gate, admission, the queue order; a **model
  test** of the machine.
- **Scenarios** (`tests/scenarios`): use cases end to end against a real server and Postgres with fake hc and agw.
  They are the acceptance suite, and a lead runs the ones its change touches as its proof.
- **E2E** (`tests/e2e`): Playwright against a seeded server, every Console screen at three viewports.
- `make check`: the whole gate, listed in `docs/operations.md` "Check tiers".

## The Console

`apps/console` is the owner's window (NL1): Vite, React, shadcn on Base UI, Tailwind 4 with Basalt's tokens, TanStack
Router, Query and Table, a PWA. The server's second loopback listener serves the build, published by
the mini's dev door (`docs/operations.md` "The Console listener"). It is read-only apart from the fourteen
verbs (Perimeter) and can never spawn a session. The screens are those of `apps/console/src/lib/screens.ts` plus the
pages an Issue, a project, an artifact and a collection each have; `/checkpoints/<id>`, the link of the owner's pages,
lands on its item. `apps/console/README.md` describes each screen and `apps/console/DESIGN.md` is the design bar.

The flow trend (`GET /v1/flow/trend`, `read/flow-trend.ts`) counts running, not started, in work (running and the waits) and
checking per bucket, with the peak and the time-weighted average, from the applied events' `to_state` intervals, never
from samples: 24 hours by the hour, 7 days by the hour (default), 30 days by the day, on UTC buckets.

## The throughput loop

The loop (`app/loops/throughput.ts`, `domains/improve/throughput.ts`, `read/throughput-loop.ts`) ranks once a day, with no model, what cost the host's
capacity most over the last 7 days, in minutes, and files the largest cost per project as a signal. It files nothing against the owner's settings
(`leads:`, a lane's cap, the switch, a priority; NL57). The candidates:

- `failed_run_minutes`: slot-minutes of failed `factory slot run` steps. `slot_minutes_per_issue`: slot-minutes per `done` Issue, 25 % above the median of the 14 days before.
  Steps named `… check-fast` (a whole fast check in one slot, what `budgets.fast` measures) count only for a repo that recorded them on 3 days of that
  baseline, whose median then takes only such days; the ledger's after counts what its before counted.
- `step_peak_mib`: a step tier whose p90 peak is over the project's `budgets.peak` (2 GiB when unset).
- `process_growth_mib`: a process whose footprint grew 1 GiB or more between its first and last notable minute (`isKernelTask`, `isFileEventsDaemon`, `isTransientScanner` and
  `SHARED_MEMORY_PROGRAMS` are left out, so `fseventsd` is no finding; so are the owner's own apps, class `owner`).
- `queued_minutes`: the minutes queued Issues waited, for the binding reasons `memory` and `account` (`WAIT_SUBJECTS`). A `claim` or `lane` wait is a cap the
  owner set and is not ranked; a wait behind an `after` edge, a stopped line, a Spec, a drain, the boot grace or the load is not ranked either.
- `tenant_class_mib` and `tenant_growth_mib`: launchd jobs and VMs from `host_class_hours`, filed on `DEFAULT_TENANT_PROJECT` against
  `DEFAULT_TENANT_BUDGET_MIB`, and a tenant 1 GiB above its own 14-day median. A VM with a median above 0 is never a growth finding (`isVmTenant`).

`failed_run_minutes` and `step_peak_mib` count single runs. After a fix shipped (`lastFixOf`) only the runs since then count, and a step tier needs 3
(`countedSince`). A cost under 30 minutes is not a finding, nor one the newest 3 days already left behind; at most 5 a pass (`kernel/signal-budget.ts`);
a project holds one open improvement. The signal carries the measured before, a target (half a time figure; the median for the per-Issue ratio; the
peak budget for a step), and the query that reads it again.

**The ledger.** A filing is `open`, then `shipped` or `dropped`. `READ_AFTER_DAYS.throughput` (3) days after the ship the loop reads the figure again (`figureOf`): `moved` when it fell by
10 % of the before, else `flat` or `worse`, `unmeasured` when the window is empty. A moved finding leaves the ranking until the window has left the days
before its ship; one that did not is ranked again at once, naming the earlier attempt (`reopens`).

**A binding cap** (NL57; `read/retro-settings.ts`): the weekly retro lists every cap below the default that held an Issue queued. Its lead
writes them under "Owner's settings" in the Report and files no signal that changes `leads:`, a lane's cap, the switch or a priority.

**The merge window** (`read/merge-windows.ts`): a repo lands one pull request at a time through `factory merge-lock`. The project page shows what the
last 7 days measured: windows, merges, the median hold, and the median and p90 wait. No rate of what a repo could merge is derived from them (NL59).

`budgets:` in `project.yaml` (`budgetsOf`) make a breach a signal the day it happens, through `selfwatch`; `peak` is also the ranking's step target.

## Not built

- **The 30-minute forward** (NL5): an unsolved alert reaching the owner. The server reads none of the old core's `FACTORY_ALERT_*` settings.
- **A per-request identity on the Console listener:** accepted (NL25). The tailnet ACL is the perimeter; see Perimeter.
- **Client work in other repos:** Argo's factory pages leaving for the Console; Iris rendering an artifact inside it.
- **A lead on another agent program** (examined 2026-11-22; the owner deferred it, and OpenCode has since landed as a second profile, reached only by a filed seat on the row `open`; the rule that sends light Issues there and the credit it spends are not built). The figures below are the examination's. The three subscriptions did about 9,270
  dollars of work at API prices in 7 days (leads 7,020). The free metered budget is about 300 dollars a month, which buys under 100 lead-row Issues at
  Sonnet prices, or an estimated 400 to 600 on the cheaper GPT tiers (third-party ratios, not measured on leads). The gateway serves those GPT tiers on
  its OpenAI side only, and the Claude credit pools refuse Claude-Code-shaped requests, so either source needs another program. The server's start,
  resume, account environment and screen reader sit behind one profile each (`apps/server/src/adapters/programs/claude-code.ts`, `opencode.ts`); Claude Code is still
  assumed by the hook events (`apps/cli/src/hook.ts`, which the OpenCode plugin feeds with the same payloads), the transcript parsers and `packages/accounts`; outside this repo, the guard hooks (one of seven shell guards runs under OpenCode)
  and `rd`. It would reopen with a metered budget several times larger, or a need to run without the one vendor.
