# Architecture: what is built

**A modular monolith on Bun: plain TypeScript and zod, Postgres as the only store, domains with no I/O behind ports,
Elysia at the edge, and a generated CLI.** It has been the running factory since the cutover of 2026-11-08. Words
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
  client/     typed client (Eden) and the CLI's transport, including the change-stream follower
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
  `refused` or `unreadable`.
- An intake poller reads the outside world and hands signals to the sink; it touches nothing else of the server.
- `apps/cli/src/hook.ts` imports only `node:fs` and the spool half of the contract.

## The Issue machine

States (stored; screens show the five words of `docs/language.md` "Where work stands", `workOf` in
`packages/contract/src/work-words.ts`; `scripts/vocabulary.ts` fails `make check` on a state word in a screen's text):
`settling`, `queued`, `working`, `waiting`, `watching`, `closed`. `apply(state, event)` is a total table in
`domains/work/table.ts`: every cell is a transition with its effects, a named refusal or a named ignore, and a missing
cell fails `tsc`. The diagram and the wait table in `docs/language.md` are generated from it.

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
- **The filer.** `filed`, `noted`, `amended` and `cancelled` may carry `filer` (`packages/contract/src/filer.ts`), so what a
  session filed can be counted and read back. The CLI sends one header (`x-factory-filer`) on every generated command's write: the session
  (`CLAUDE_CODE_SESSION_ID`, else a lead's `FACTORY_SESSION`) and the working directory's base name, never the home
  directory's. A hand-written verb (slot, deploy and merge lock, hook) sends none: none of them records these events. It is kept on what the caller said: the owner's Issue verbs (new, amend, note, session note, cancel, withdraw), an owner's
  Replan filing and ask, and the cancels a Replan applies (the factory's own edge notes carry none). A
  plan row's Issue stores `{plan: "<project>:<key>"}`, a signal's `{source}`. Optional everywhere: a missing or
  unreadable header is no filer. `issue show` prints it, never to the read token (a folder may be a work repo's name),
  and `issue list --filer-session <id>` lists a session's Issues, closed ones included.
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

Every input is one envelope (`source`, `kind`, `origin`, `trust`, `repo`, `fingerprint`, `title`, `text`, `link`:
`packages/contract/src/intake.ts`) and goes through `receive` in `app/intake.ts`; the answer is a triage outcome
(`docs/language.md`).

- **Sources.** The owner (`factory signal`; Hermes through the narrow `signal` caller as `owner:hermes`), agents
  (`agent:<repo>`), the alert door (Kuma and HyperDX; infra alerts come through it, not a poller), and two pollers:
  GitHub (the owner's new issues, anyone else's needing the label and held, and a red default branch of every project but
  a work one) and launchd. `repo`
  comes from the route, the door registry or the caller, never from an outside payload. A failing check is filed as an
  `incident`: its fix goes past the repo's `leads` cap, and while it is unsolved only its fix is admitted (stop the
  line).
- **A red Actions job** starts its Issue with what failed (`adapters/intake/github-job.ts`): the job's name and failed
  steps (the text names them), the last 60 lines of the first failed step (scrubbed, 4,000 characters) and the
  `gh run view` command. Two reads per job, when the `down` is first seen; a log that cannot be read is named in its
  place, and a commit status has no job. Beside a long history the log gives way first, from its front. All of
  it is the repo's text, so data.
- **One workflow's checks** are one open Issue: each red Actions check, a commit status that
  links a run of the repo included, carries its workflow (one more read per red run; a run that cannot be read stands for
  itself), and its `down` joins the open Issue that holds that workflow (`openOfWorkflow`; `docs/guide/signals.md`
  "Incidents and amendments").
- **App feedback** is a door source: `POST /feedback/<app>` with the app's token becomes `POST /signals/feedback`
  (`FeedbackRequest`), from `feedback:<app>`, trust `outside`; the fingerprint is the repo (or app) and the title,
  never version or route.
- **A monitor with no route** is placed by the heal pass without the owner (`domains/intake/place.ts`: its name
  holds a project's name, or a `<name> - Push|Door` sibling is routed; `set_by` `factory:name`). One down past 10 min
  with no place is filed in `FACTORY_HOME_REPO` when set, else held after 6 h (`unroutedHeldMs`) as a signal with no
  repo.
- **Backlog sweep.** With `FACTORY_GITHUB_BACKLOG=1` the first GitHub pass after a start also files every open issue
  of each polled project (`writeback: false`; everyone but the label and the owner is `outside`, held). Unset it
  after.
- **Who may file where** (`domains/intake/rules.ts`): a work repo hears the owner (NL18) and the lead of an Issue of any project,
  who speaks for him; an unknown repo hears no one, a project the automatic sources its `signals:` lists. A lead's signal
  for a work repo (agent trust, its source the filer Issue's own repo) is filed or joined like an agent's in an open
  project; outside text, machine sources and an agent signal with no filer Issue are dropped (`work_repo`). The `screen`
  loop releases a lead's finding still held for a work repo, oldest first, and files it as promoted.
- **An alert's subject** is the monitor a door route names, and for a grouped HyperDX alert its group too
  (`<monitor> [<group>]`, `alertSubjectOf`): 23 containers under one alert name are 23 subjects with one route.
- **Incidents.** Monitoring alerts on one host or dependency inside `FACTORY_INCIDENT_WINDOW_MIN` join one incident
  and one Issue, while one of its alerts is still down. Once all have reported up the incident is over: a later alert is
  not joined by host, though the triage workflow may still amend an open Issue with it.
- **Quiet after a close without a change** (`domains/intake/quiet.ts`, a rule, no model). An alert's Issue closed
  `dropped`, or `done` without a ship, keeps its subject quiet for 24 h from the close: a firing raises the count, is
  stored on the closed Issue, and waits pending for the day's end; an `up` ends the quiet, so the next firing files.
  Still red after the day, it files one Issue whose signal carries the count and the closing note. A subject that opened
  three Issues without a ship in seven days files the next as `Fix or retune the alert: <subject>`, in the project the
  last closing note names (`cause owner: <repo>`). No source sends a severity, so no firing is "worse" and breaks the
  quiet.
- **What an alert's Issue starts with** (`domains/intake/evidence.ts`). A `down` that files adds to its facts
  `history` (the subject's last ten `down` and `up` events and its firings in 24 h and 7 d), `before` (the last three
  Issues the subject opened: outcome, whether it shipped, 300 characters of the closing reason) and, for a log alert,
  `look` (the `agw hdx query` commands: the alert, the dashboard tile or saved search its link names, run over the
  window, and the window's error spans by span name and `error.type`). All from the factory's own record, read before
  the filing transaction; a read that fails is said in `history` and the alert files. No outside service is asked.
  The facts stay within what the brief prints: the source's long strings give way, never the evidence.
- **Amend or new.** A loop's finding (`intake.api.file` with a `LoopFinding`) is matched by its key alone
  (`findingKeyOf`: loop, class, repo, subject): an open Issue of that key takes it as a note, one closed within its
  repeat window counts it as a repeat (24 h from the filing, or `LoopFinding.repeatWindowMs` from the close), else it
  files anew; no title match, no workflow call. Any other signal that clearly overlaps an open Issue's title amends it
  and reaches its lead as a note; otherwise, unless a fingerprint, subject or open incident settles it, the
  `factory-triage` workflow sees the repo's open Issues and those closed in the last day and answers amend `<Issue>`,
  "already settled" (acked `dropped`, stored dismissed by the judge) or neither; a `down` whose subject never reported `up` since its last Issue was filed is still firing, so that answer is ignored and it files (unless it is quiet, above). `POST /signals` waits for it at most
  `triageWaitMs` (8 s); later it files anew and the run goes on unwatched, and the same signal sent again rejoins it
  by its key. A signal with the retro marker (`Retro: <date> kpi=…`) skips both and files its own Issue. A `Drill: <case> failed` signal joins only an open Issue of its own case and skips both the workflow and the fingerprint. A `down`
  waits out a grace as `held`: the grace of its door route (ten minutes unless `factory door route-set --grace-ms`
  says otherwise; 0 files at once), or a project's own heal rule, which overrides it and runs `make restart` in its
  repo (`adapters/intake/runbook.ts`) first. An `up` inside the grace is `healed` and files nothing. A repeat of an alert
  on its open Issue raises the subject's count; its lead gets a note at the first repeat, then at most one an hour, with
  the count. A `down` during a watch is recorded as a regression at once.
- **Quarantine.** An outside signal is held and reaches a lead only when the owner, his orchestrator or the Judge promotes it, fenced as
  data. A later outside signal with a promoted one's fingerprint amends the Issue while it is open (`noted`, fenced),
  else is held anew. A quarantined signal can be dismissed (`POST /signals/:id/dismiss`, owner, orchestrator or Judge, a reason of 1 to 500
  characters; `dismissed_by` is `owner`, `orchestrator`, `judge` or `probe`); only a quarantined signal can be dismissed or promoted. A
  **probe** (`probe: true`) passes the guards, is stored dismissed by `probe`, files nothing and never reaches triage.
- **Screen.** The `screen` loop has the Judge look at quarantined signals; its verdict can only promote, dismiss or join
  the one signal it was shown to an open Issue it was shown (`domains/intake/screen.ts`), and a promoted signal's text stays
  outside text, fenced in the brief. The first look decides: nothing waits on the owner. A `leave` becomes a filed Issue in a
  known project, with the screen's recommendation as the lead's steer, else a dismissal with the reason.
- **The repo's own Actions bot.** A GitHub issue written by `github-actions[bot]` is trust `machine`, not a stranger's. Its
  subject is the repo and the title without dates, times and run numbers (`workflowSubject`), so one workflow's failures
  are one Issue: while it is open each further GitHub issue adds one note with the count and raises the subject's repeats
  (`botIn`); with none open the next one files anew.
- **Loop guard.** A change a loop made never fires that loop again.

## Capacity and leads

What runs on this host, and why an Issue waits. The reasons are in [the capacity guide](guide/capacity.md) and [the
leads guide](guide/leads.md). Every setting a settings loader reads, with its default and what it tunes, is in
[settings](settings.md), generated from the loaders. The CLI reads a few knobs of its own, which the table does not
list; the two that pin a step are named under Steps off the mini. Each rule names the symbol that holds it.

**Admission** (`domains/capacity/admission.ts`) is pure and decided again at every claim, in this order:

- **Queue**: `drain` starts nothing, except an incident in a project's drain (the whole queue's drain holds it too), and the message says since when, who set it and why (`set_by` and `reason` of
  `capacity_queue_states`; a row set before they were stored, or a priority's own row, has no setter).
- **Doctor** (`domains/capacity/doctor.ts`, `adapters/doctor/`): the project's `doctor` target says whether this host
  can run it. A red reading holds the project's Issues queued, with the failing lines first in the reason, and skips its
  hygiene `check` probe; the Issue self-watch filed to fix it (`doctor_red`) is not refused. A doctor that cannot run
  admits.
- **Boot grace** (`domains/capacity/boot.ts`): for 30 minutes after boot, no lead until the newest samples show low
  load and memory; then one lead every 2 minutes.
- **Load and processes** (`domains/capacity/host.ts`, `hostRule` in `app/planning-settings.ts`): a load ceiling in
  multiples of the cores and a process-count cap, always on. The panic class is a process storm, not memory.
- **Memory**: the swap-out and swap ceilings, then the **learned fit** (`learnLeadCost`,
  `domains/capacity/leadcost.ts`): a repo's lead is the median of its newest ten attempts' peaks, set against the free
  memory of the newest host sample less headroom and less what young leads still take (`leadGrowth`). A falling cost
  is believed after three settled attempts. Refusal kind `memory`.
- **Disk fit** (`domains/capacity/disk.ts`).
- **Lanes and claims**: `lanes` in `project.yaml` caps a resource inside a repo (`domains/capacity/lanes.ts`);
  `leads` in `project.yaml` caps the repo's claims. A fix is never held.
- **Test line and lead aim**: `lineRefusal` (`domains/capacity/admission.ts`, kind `tests`) and `aimRefusal` (kind
  `aim`, looked at last) hold new leads; see Test slots.
- **Seats** (`domains/capacity/allowance.ts`): each account has its own lead cap, raised by a bounded bonus while the host
  is idle. The repo's own cap is never raised, and no account goes past its window.
- **Account**: `packages/accounts` alone decides which accounts are open and in what order
  (`adapters/planning/accounts-source.ts`); the server keeps no window limit of its own. An account a turn ended on a
  401 for stays closed until its login Errand closes (`account_auth_marks`). A reading not renewed for ten minutes
  admits nothing.

**Walls and moves.** A lead that runs into an account's limit (`limit_stop`) stalls as `wall` and waits for the
window's reset (`wallResetAt`, `windowOf`). A turn that goes quiet on an account the factory closed below its own limit (the
weekly ceiling, the 5-hour maximum) is a lead working, not a wall: the held sweep (`holdWalledLeads`) stalls it only when
the account is `spentOf` (a window at 100 % or a rate limit hit). While its account is closed and another is open with room, the steward
moves the lead (`seats.move`, `moveWalled`, `noteLead`): the same session resumes under the other account's
`CLAUDE_CONFIG_DIR`.

**Owed Issues first.** A woken lead is the same session on its admitted account, so the account cap never refuses its
resume; a herd woken at once takes the repo's places oldest wait first.

**API errors** (`domains/leads/apierror.ts`, `kindOfApiError`, `app/leads-api-errors.ts`). Claude Code fires
`StopFailure`, not `Stop`, when a turn ends on an API error: the hook spools `api_error`, and a turn silent too long
has its transcript read (`TranscriptTails`). Transient errors (429, 5xx, a timeout, a 403 `authentication_failed`) get
one `continue` after a growing delay, at most five per incident; three leads failing within five minutes are one edge
incident, staggered (`STAGGER_MS`). An auth error (401, a revoked token) marks the account and raises one login
Errand.

**The lead's life**

- **Start** (`app/leads-start.ts`): claim, worktree `factory/<issue>-<attempt>`, terminal, then the brief
  (`domains/leads/brief.ts`).. The standing orders are byte-identical in every brief, so the prompt cache serves them.
  A start the host fails (a fetch, the terminal) has no budget: the outbox tries it again at most 5 minutes apart, the
  attempt keeps its number and its claim, and the Issue's summary names the last failure (a git or `wtp` command's with
  its last stderr line), the tries and the next one. Only a refusal, which a retry cannot change, is a lost lead.
- **Hooks**: `factory hook` appends to the spool and posts to the socket; the server replays the spool with idempotent
  keys. Session state is derived when read, never stored.
- **Notes** (`app/leads-note.ts`): typed once; the delivery key is claimed before the typing. A note from the owner
  binds the lead. The factory's, the steward's and the Judge's notes are data.
- **Quiescing** (`app/leads-quiesce.ts`, `domains/leads/quiesce.ts`): a lead quiet in a wait is ended and marked
  dormant; worktree, branch and session id stay. Never quiesced: a stall, a turn in progress or with background work,
  a lead with a process under it, a slot in its worktree. The wake is `claude --resume` (`HcTerminals.revive`) with
  `--strict-mcp-config` (`HcTerminals.argv`). A live terminal that runs no agent after a restart is a lost lead
  (`followLeads`, `lead_losses`).
- **Stop rule** (`domains/leads/stop.ts`): a lead that stops with nothing reported is sent back once; the next stop is
  let through, since a finished background task can restart it.
- **Finalize** (`app/leads-finalize.ts`): claim back, terminals closed, transcripts archived (zstd; the Claude copy goes once the archive copy reads back; kept `FACTORY_ARCHIVE_RETENTION_DAYS` days), worktree and branch
  removed when its commits are on the base (no commit ahead, a merge that changes nothing, or, with no merge commit
  among them, each commit's patch there, `git cherry`). Tracked files that are only gone, as a removal cut off part way
  leaves them, are restored first and hold nothing; `git worktree remove` has its own long timeout. The untracked files a lead left are copied to
  `<archive>/<issue>/<attempt>/worktree/` first (ignored files are dropped), a tracked change keeps the tree and
  says which file. The build output in it (`target/` beside a `Cargo.toml`, `node_modules`) is deleted at finalize
  whether the tree stays or not. A kept tree of a closed Issue is looked at again hourly (`app/leads-sweep.ts`, started by
  the lead tick, never awaited), which is also the pass that clears the trees kept before this rule. On close, every `factory/<issue>-*` branch goes once its work is on origin's
  default (`adapters/git/branches.ts`).

**Backoffs** (`kernel/backoff.ts`). The steward's backoff makes a stall a timed wait: one hour, doubling per backoff of the
attempt, at most twelve (five rungs). Past the last rung, with the same cause, nothing from a person since and nothing
but stalls from the lead, it is a drop. No backoff, drop or Errand acts past an event that arrived while the workflow
answered. A block after the first backoff of an attempt is the awaited event not come: it does not count towards moving the
lead up. An awaited event with no Issue and no pull request is `issue defer --until`, never a block.

### Replan

A Replan is an Issue (`Replan: <project>`) whose lead rereads the plan against the open and recently closed Issues and
proposes changes as a Spec: new, changed or dropped rows, `after` edges to add or remove, Issues to cancel or re-file.
Every non-obvious choice is a Decision raised before the Spec is submitted. The owner files it with
`factory planning replan <project> [--ask "..."]`; the planning pass files one when a timed wait of
`FACTORY_LONG_WAIT_MS` or more has Issues behind it, and when a row with `after_needs: shipped` is held behind a
dropped or cancelled row (trigger `held`: its note names each held row and the Issue holding it; one Replan covers
every held row of the project, and a hold that was answered with "no plan change needed" files no second one). It also
files one when a head has waited on the owner for two hours (an open Decision, a Spec under his review such as an owner
gate's, an Errand) with open Issues or unfiled rows behind it: trigger `stalled`, once per head and wait, its note naming
what the owner is asked and every Issue and row behind the head. A gate holds what needs its answer, and that Replan frees
the rest: per direct dependent its Spec says in one line whether it needs the answer or the head's output, and a
dependent is freed only when its work stands under every answer the owner can give and a revert undoes it. A freed Issue
is an edge removal; a freed row is the head taken out of its `after`, named in the block's `free` list (`plan` lists every
other change to a row). A proposal whose `plan` is empty and that cancels nothing is settled by rule and applied at once,
the plan edit through the ship path; any other change goes to the owner. Needs you shows on each item what it
holds, and on the head's card what went ahead without the answer. One is open per project at a time; asking again while it is open
adds the words to it as a note. On a verdict of Looks good the lead edits `docs/plan.yaml` through the
project's ship path and applies edge changes and cancellations with `factory issue replan <id> --attempt <n> --body '<json>'`. The server gates
that verb: the Issue must be a Replan its lead works on (current attempt), its latest Spec revision must carry a Looks
good verdict, and every Issue it re-edges or cancels must be an Issue of the Replan's own project (a
blocker may be any open Issue; one exception: a removed edge's dependent may be another project's open Issue when every Issue it
waits after is of this project, since removing the edge only frees it). The whole call is refused otherwise, nothing applied; each op then answers for itself, and
a repeated `call` changes nothing more. The owner-only edge and cancel routes stay shut to a lead: the verb is what an
approved Spec buys. It acts as the orchestrator, so the owner-touch counts stay the owner's alone. Code: `app/planning-replan.ts` (`applyReplan`, `withdrawIssue`), `factory.replans`. The only cancel is `factory issue withdraw`.

**Test slots** (`domains/capacity/slots.ts`). `factory slot run` takes a host-wide slot around each heavy command; a
wait past 45 minutes exits 75. A server that is down grants host-local slots (`~/.local/state/factory/local-slots`),
so repair still runs.
A run of a few test files (`--quick`) takes the host's one-place quick lane instead, with no grant and a 2 min limit
(`docs/operations.md` "Check tiers").

- **Grant**: a base count of slots and a cap above it. A step beyond the base waits while the load tripwire holds
  (`loadTrip`, `SUSTAINED_LOAD_SAMPLES` in `domains/capacity/host.ts`: over the lead ceiling in each of the newest
  five minute samples). A trip is held until the newest three samples are at three quarters of the ceiling or under: one
  reading back under the ceiling reopens nothing (on 2026-11-21 the gate reopened 42 times on such a dip and 26 were
  followed by a load over 47). While swap grows or the tripwire holds, only the first step runs, base slots included.
- **Fit**: a step's peak is learned per project (`stepNameOf`, `domains/capacity/costs.ts`; a run without `--name` is
  named after its program, and `make` after its targets too: `<project> make check`) as the p80 of its eight
  newest runs; a step with nothing learned is sized by a prior and never refused (`stepPrior`). Free memory is the
  kernel's (`freeMibOf`, `kernel_free_pct`).
- **Order**: `lineOrder`. A small step passes a head that does not fit; a passed head's memory is reserved after ten
  minutes (`reservedStartMs`). Exclusive steps (`exclusiveStepOf`): an `apple` step runs one at a time, whichever repo
  runs it.
- **Aim** (`domains/capacity/slot-aim.ts`, `app/capacity-aim.ts`): once a minute the slot count moves AIMD on the
  kernel's pressure level and swap (`factory.slot_aim`, `factory.slot_shadow`). Level 2 halves it once per episode,
  which ends after five minutes without a level 2 minute; growing swap and swapouts halve it every minute. The lead aim
  (`leadAimStep`, `slot_aim.lead_target`) gates lead admission by the test line and the load tripwire, never by memory
  pressure: it steps to one less than the leads running when either turns bad, once per episode, and fails closed with
  neither read. While a signal is read, a fix passes the count.
- **Waits**: each wait counts its reason in `factory.slot_waits`; `factory read capacity-loop` shows the split.
- **Holds**: every grant is a row in `factory.slot_holds`, written by `saveSlots` with each change of the slots:
  `released_at` is the release call, at the latest the end of the lease.
- **Results**: each step writes `factory.step_costs` and its JUnit results (`apps/cli/src/junit.ts`,
  `factory.test_results`). Only a run inside a slot reports.

### Steps off the mini

A repo names its steps in `project.yaml` (`docs/project.md`); `remote: true` says a step passes in the step image on
Ubuntu 24.04. The step host is the owner's setting ([settings](settings.md)). One call can be pinned to a host with
`FACTORY_SLOT_HOST=mini|vps`, or kept on the mini with `FACTORY_SLOT_REMOTE=0`; the CLI reads both
(`apps/cli/src/slot.ts`), so they are not in the table.

- **Placement** (`app/capacity-slots.ts` `touchSlot`, `domains/capacity/remote.ts`): the VPS takes a step when
  `decideRemote` finds room and `worthTheVps` holds. It holds the learned VPS run against the expected mini wait (zero
  when a slot is free now) plus the mini run: sooner there, and the step goes, a free mini slot or not (issue 2668).
  While a queued Issue waits for the mini's load, memory or lead aim (an open `queue_intervals` row of those kinds), a free slot is
  not free: the step goes as long as the VPS run is at most 1.7 times that, and so does a step with no run learned
  (issue 3608). A step that needs what only the mini has (`mac`, `apple`, `secrets`, `services`), or the exclusive step
  `apple`, never leaves the mini.
- **Admitted, declared, placed**: `read throughput` (`tests.remote.projects`) and the Throughput screen name every
  project that declares a remote step or is admitted, so an unadmitted one with remote steps shows.
- **Pressure line** (`kernel/remote-pressure.ts`): the VPS's own memory and io stall against a p99 baseline.
- **Why** (`step_placements`): `free`, `no_room`, `not_sooner` or `held`.
- **Run** (`apps/cli/src/remote-step.ts`): the worktree travels as a git snapshot (`commit-tree`) into a bare
  repository on the host. The image is built once per content and revision (`IMAGE_REVISION`). Its shellcheck is
  pinned to the version of the mini and CI (`SHELLCHECK`): a tool whose version differs gives a different verdict, and
  every such red benches the step. Install runs with
  network, the step without, under a memory ceiling of 1.5 times the learned peak.
- **Results**: the exit code is the step's own. ssh's 255 and docker's 125 to 127 are the host's failure: the step
  goes back to the mini's line. A red on the VPS runs again on the mini, and only that result counts; a green there is
  `disagreed`.
- **Bench** (`kernel/remote-bench.ts`, derived from the ledger): a disagreement benches the step on the mini for an hour,
  doubling up to seven days; the first green VPS run halves it.

## Quality

- **Ship** (`app/quality-ship.ts`, `domains/quality/gate.ts`). The lead names the merged commits, or none and the
  factory finds what the Issue's branches landed (`Commits.landed`, by content: the first default-branch commit that
  holds every file the branch changed, or the first-parent commit that brought a merged branch in). Git must find them
  on the default branch and newer than the Issue's cut (its first attempt's); the lead's word is never taken.
  Refusals: no such commits; an Issue flagged `checkpoint: spec` with no Spec (see Checkpoints); after a Watch
  regressed on the default branch's CI, a ship while that CI is still red for the commit it lands at and no later
  commit has cleared it (`ciStillRed`, NL42); a repeat ship after an alert regression that names nothing new while the alert is still down
  (`afterAlertRegression`, `alertStillDown`); under deploy mode `make`, a deploying change while `make version` names
  a commit that does not hold the landed one (`notDeployed`, NL49).
  The commits evidence also records `landedRange`, `base..head` of what the change added to its base branch (one
  commit for a squash, the run of own commits for a rebase merge or a push): the join from a commit there to the ship
  that brought it. A squash rewrites the branch's commits, so `commits` alone is not it. Absent where git could not say.
- **Evidence, never a refusal.** Review: recorded when agw's ledger covers the range, its absence with the reason; a
  commit agw routes to light is `not_required` (NL12, NL23); `factory issue ship` prints the range to `/review` when
  it is `uncovered`. Acceptance: one `--acceptance "met: ..."` or `"not met: ..."` line per acceptance line of the
  Issue, normalised, cut at 500 characters, a malformed line refused (422) with the corrected line; a ship that states
  none is friction (`unstated_acceptance`). CI: the pull request the commits landed through and its head's CI (`Ci`
  port, `adapters/quality/ci.ts`; `green`, `red`, `running`, `missing`, `unknown`); red or missing is friction
  (`unproven_ci`). A project that ships by push, or has no `project.yaml`, records no `ci` evidence.
- **Which paths deploy** (`domains/quality/evidence.ts`): its built-in inert paths equal `scripts/verify.sh`'s; a
  project's `deploy.paths` globs narrow that (a path deploys only when a glob names it and it is not inert). The gate,
  the watch's `deployedHolds` and `ProjectChecks.deployPaths` all read it.
- **Watch and verify** (`domains/quality/watch.ts`, `app/quality-watch.ts`). The project's `make verify` and probes
  run on the `watch` loop, so a slow verify never holds the leads' pass. What it runs is the synced `project.yaml`
  (`app/quality-projects.ts`: deploy mode, `hold` as the window, the `make verify` target, URL targets, probes); a
  repo without one is read from its Makefile (`adapters/quality/projects.ts`). Only mode `make` reads `make version`.
  A red check is retried with a doubling delay before it is a regression; a red whose failing lines are all host reachability is rechecked at the recheck delay instead and counts only six hours after the window (`REACHABILITY_MAX_MS`); a regression returns the Issue to its lead,
  twice, then it stalls. A checkout that cannot be read is rechecked, never passed. A `verify` that also reads state the repo does not own (a host-wide
  deploy gate) is the repo's to narrow: `deploy.targets` naming `make <own target>` runs that one instead; the factory keeps no list of
  other owners' lines.
- **Unreached reds** (deploy mode `make`). Where every accepted ship of the Issue, in any attempt, deploys nothing and
  holds only built-in inert paths ("Which paths deploy" above; `deploy.paths` alone is not enough, since a verify script
  it leaves out still turns a check red) other than `project.yaml`, a `make` target or probe still red after the
  retries (a host-reachability red is first waited on, as for every ship) is stored `inherited`, not a regression: it reads the live system, which the change did not reach (a monitor
  on another host that went down). It is retried first because a later ship reads it as its baseline. `ci` and
  `checkout` stay the change's. Every ship counts, so an inert fix forward after a deploying ship is read as before.
- **Inherited reds.** A `make` target that failed the same way (every failing line, numbers aside, among theirs) in
  the repo's last finished run before the ship, or in the last run of another Issue's watch that regressed in the last
  day and is unanswered, is stored `inherited`: it counts green, is never retried and stays on the Issue's page (one
  red, one owner). A CI red whose merged commit's first parent was red on the same first failing check is inherited
  the same way.
- **A cleared CI red.** A commit's red is permanent, so the Watch and the ship gate pass one that a later commit
  containing it has cleared (`Ci.clearedBy`, on the default branch or the ship's `--base`): its CI is green and each
  failed check ran there and passed, shard suffix aside (`clearingCommit`), so a CI that runs a selection clears nothing
  with a run that skipped the check. It must pass at least one itself; one it does not carry at all may have passed on
  another of the later commits, whatever the rest of that one's CI says (a verdict posted as a status on a newer head).
  Only the oldest 20 and the newest 10 later commits are read; the `ci` check's detail names the one that cleared it.
- **CI of a pull-request repo** (`ship:` `via: pr`). Verify reads the default branch's CI for the exact merged commit
  (`mergedSha`: the first-parent commit that holds the ship's commits, never the branch tip): green passes, red is
  red unless inherited or cleared (above), a run still running or not yet visible within 10 min is neither and is looked at again after
  `FACTORY_VERIFY_RECHECK_MS`; one running past an hour is red; none after 10 min passes with that said. That pass, and one whose CI could not be read,
  mark the `ci` check `unread`: the watch ends as passed, the check reads CI not read, and `first_verification_passes`
  counts the watch apart (rows stored before the mark are read by their words, `read/ci-unread.ts`). Its `proof:` parts
  say what each pass proved; beside it are the share with a full proof and the later watches that regressed. A pending CI
  wins over a red `make verify` until it settles (`outcomeOf`).
- **Reopen** (`app/quality-reopen.ts`) is the owner's, within 30 days of closing.

## Checkpoints

A lead's wait ends at a checkpoint: a Decision, an Errand (a person's hands), a Spec or Concept (a verdict), or a pull
request's review by someone else. Each rule is one line with the symbol that holds it; the reasoning is in
`docs/guide/checkpoints.md`. Paths are under `apps/server/src/` unless shown. The waits are in `domains/work/table.ts`
(`waitHint`); the verbs in `app/checkpoints.ts`, each sub-machine in its `app/checkpoints-*.ts` sibling.

**Decisions** (`domains/checkpoints/decision.ts`)
- A form that breaks a rule (a missing field, no class, a limit, an exhibit over its limit) is refused: 422 `missing_field`, every violation named, nothing stored (`readDecisionForm`, `askDecision`). A Spec named by `artifact` must be this Issue's, and the pictures of an exhibit must be ones its latest revision holds.
- No model answers a Decision. An ask in `OWNER_CLASSES` (spend, direction, irreversible, people, security, look) is
  the owner's; one with no class, or `own_surface` or `owner_fact`, stores nothing, records no `asked` and is answered
  `{decision: null, yours: true, say}` (`yoursSay`). Any other word is refused. A wait over 1440 minutes is read as 1440.
- A lead's recommendation to keep waiting is refused (`refuseNoOpDefault`); what waits on a person is an Errand, an awaited event `issue defer`.
- With a default a revert undoes, a Decision is in Needs you at once, pages no one and takes the default after its wait
  (`defaultStep`); with none it pages the owner and waits (`ownerStep`). Stored steps `judge` and `back` still read.
- A second ask from the same asker amends the open Decision.
- A lead that built on its default settles it with `factory decision take-default` (`takeDefault`).

**Errands** (`domains/errands/`, `app/checkpoints-errands.ts`)
- Need is `secret`, `hands`, `approval` or `place` (`domains/errands/need.ts`). The rule's need comes first
  and the stated one fills what the rule leaves open (`needOf`), except that a stated `place` outranks `hands` for a
  command a fixed MacBook verb runs.
- Before the owner sees it: rules, then `factory-errand`, then the owner. Rules: `screenByReview`, `screenByRule`,
  `screenByNeed` (`domains/errands/errand.ts`); `refuseKeyless`, `refuseBotCheck`, `refuseOffMacbook`, `verbFor`
  (`domains/errands/triage.ts`); `declinedMatch` (`app/checkpoints.ts`, `DECLINE_HOLD_MS`); `refuseHostClass`,
  `refuseUndialogable` (`domains/errands/errand.ts`); `refuseMacbookSelf` (`domains/errands/macbook-self.ts`: a file or
  collect command the mini does itself is answered with the `macbook-file` or auto-run form, unless the gate's refusal is
  quoted). A refusal stores one `errand_refusals` row.
- The same need joins the open Errand (`matchKey`, `app/checkpoints.ts`); `eachJoined` tells every joined Issue how it
  ended.
- `--check` closes the Errand itself (`runCheck`, `resolveErrand`): exit 1..125 closes `not_needed`; 127 is `broken`
  (`checkVerdict`, `tellCheckBroken`). A check runs on the mini, except one that is exactly a MacBook report
  (`MACBOOK_REPORTS`): `adapters/shell/macbook-check-runner.ts` runs it through the gate's `report` verb and takes its
  `[exit N]` as the exit; an unreachable MacBook, a timeout or a missing exit line is `unrunnable`.
- The desk pass (`app/loops/desk.ts`, `domains/errands/desk.ts`) pushes MacBook dialogs through the dotfiles'
  ask-human script (the caller is `pushQueue`, `adapters/shell/ask-human.ts`), for `secret` and `hands` only. A
  `place` waits on Needs you; an `approval` never goes to the MacBook.
- A push that stays pending (`PUSH_PENDING`) is followed by the gate's `in-use` verb: unless the answer is `active`, the
  Errand's `screen_wait` is set. While one is, the desk loop asks `in-use` each tick; the screen coming back
  (`screenBack`) records a return, which pushes the waiting commands (a `place` his button pushed too); a mark goes once
  its own push came to something else, or a run was recorded. Neither a pending nor an unreachable push counts in `run_attempts`.
- Fixed gate verbs run with no dialog (`askHumanVerbs`); a class the owner granted runs by itself
  (`kernel/auto-run.ts`).
- A done is checked: `finishErrand` reopens an Errand whose check still says needed, and keeps a failed run open
  (`run_*` columns). A command that fails twice ends (`retireFailed`, `MAX_RUN_TRIES`).
- Approve (`app/checkpoints-approve.ts`): the owner runs an `approval` on the mini. It is recorded consent, not a
  barrier.
- Turn back closes the Errand `turned_back`; the lead hears the note. The orchestrator's done needs `confirmedBy` and
  is never for `approval` (`finishErrand`).
- A request is an Errand no Issue raised (`domains/errands/request.ts`, `requestErrand`, `SCREENED_SOURCES`). It
  expires 7 days after filing without a check; a new request with the same `request_key` supersedes the open one.
- Recheck: an Errand or Decision in front of the owner past `FACTORY_CHECKPOINT_RECHECK_MS` (6 h) is looked at again
  (`recheckOpen`, `withdrawalReason`): one its Issue moved past is withdrawn, an Errand still waited for goes to the
  screen with the newer events, a Decision stays with him. Each look with an outcome is a `checkpoint_rechecks` row.

**Specs and Concepts** (`domains/checkpoints/spec-path.ts`, `app/checkpoints-specs.ts`)
- A Spec flag (`checkpoint: spec`, or `gate` for one only the owner's verdict ends) owes a Spec. `shipIssue`
  (`app/quality-ship.ts`) refuses the ship until one exists.
- A Spec goes where `specPathOf` says, by rule alone (NL53): a lead's Spec is its plan, recorded at `artifact submit`
  (`recordedAsPlan`) as settled with no wait and no page; an owner gate's, a filed one, a revision after Changes and a
  Replan that changes a plan row wait and are passed to the owner by `routeSpecs`. No workflow reads a Spec.
- No verdict within `SPEC_WAIT_HOURS` (24 h, `packages/contract/src/lane.ts`): `recheckReviews`
  (`app/checkpoints-reviews.ts`) defaults it to `looks_good` by the factory, or `no_longer_applies` when its Issue
  closed.
- The orchestrator may give a Spec's verdict (`delegateRefusal`), never a gate's or a Report's; the owner's verdict
  replaces it (`replaceDelegatedVerdict`).
- A filed Spec (`factory issue new --spec`) is stored as `filed-spec:<issue>` and starts no wait.

**Reports and collections** (`adapters/postgres/collection-store.ts`, `adapters/postgres/checkpoint-store.ts`)
- A Report with no Issue never waits or reaches Needs you; `artifact link` names the Issues it concerns, `artifact
  retire` hides it. A collection groups pages under one lead page; a page belongs to at most one (`409 refused`).

**Pull request reviews** (`adapters/reviews/pr.ts`)
- A required review by someone else puts the Issue in the `external` wait. The `reviews` loop reads each such pull
  request every 15 minutes and wakes the lead on an approval, a change request, a comment, a merge or a close
  (`factory issue defer --review`).

## Loops and agw

A loop is a named tick (`app/loops/runner.ts`: `LoopSpec`, `passLoop`) with a trigger (an interval, or a kick when
something changed), a budget and single-flight passes; `factory loop list` shows each loop's interval, kicks and
passes. Its deterministic part runs in the server; its judgment is a dedicated agw workflow with its own prompt, tools
and skills (`agent-workflows`), called through the agw port with an idle watchdog (`AGW_IDLE_MS`, 10 minutes: an `agw`
process that prints nothing for that long is killed with its process group; `agw` ends a pending wait every 110 s, so
a live run is never cut by the clock). A call is recorded in `loop_calls` under its key, so the next boot takes it up
again. The clock runs from the loop's last pass (`loop_passes`), not from boot, so a 6-hour loop still passes on a
server that restarts on every deploy.

Every workflow the factory asks is one entry of `WORKFLOWS` (`kernel/workflows.ts`): its agw name, request and answer
schemas, the prefix of its idempotency keys and its retry rule. A caller asks `agw.run(name, request, key)`; the agw
port (`adapters/agw/port.ts`) is the only code that knows `agw`. Each entry has an example in
`packages/contract/fixtures/loops.json`, parsed by `apps/server/test/loops/wire.test.ts` together with the copy
agent-workflows holds when it is checked out. An entry marked `failsWhenUnavailable` answers a failed model run with a
neutral result whose reason starts "<name> unavailable:"; the port reads that reason and turns the answer into a
failed call (`gone`), so the retry runs and nothing is recorded as asked, settled or paged on it.

**The case file.** The port the loops get is wrapped (`casedAgw`, `app/case-agw.ts`): every request of the six judges
(the steward, triage, the queue, the screen, both Errand screens) carries `case` (`JudgeCase`,
`packages/contract/src/case-file.ts`; agw's twin is `factory-case.ts`): the Issue as filed and the notes of its filing,
the owner's notes, the repo's brief (its stored `project.yaml` and the head of AGENTS.md from the main checkout's default
branch, `adapters/git/agents-head.ts`), its open Issues with their first words and open edges, the plan rows around the
Issue, this judge's earlier answers in the repo (outcome `unknown` until the judge ledger reads it) and, for the steward,
the lead's last words (`pane`). The database's parts are one bounded read (`read/case-file.ts`), made when the call is,
so never inside a transaction; every text is scrubbed, and a case over `CASE_MAX_CHARS` loses its oldest open Issues and
precedents first (`fitCase`). The steward and the Errand screen also get `checkout`, the repo's main checkout
their read tools look in; the steward also `worktree`, the stalled attempt's, while that directory exists (each a plain
path, `CheckoutPath`). A work repo's case is sent like any other (NL22); the read surface shows none of it (NL18). A case that
cannot be read is left out and the call goes ahead.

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

What each decides in code and what it files:

- `leads` (`app/leads-tick.ts`): spool replay, start, notes, finalize, the outbox. `planning`
  (`app/planning-pass.ts`): reads projects, files plan rows (`docs/plan.md`) whose `after` rows closed, marks the
  chain, wakes dependency and timer waits whose time has come, files a Replan for a project whose chain head sits in a
  long wait or has waited on the owner for two hours with work behind it (`read/owner-waits.ts`); the Replan goes to the plan of each waiting row, and to the head's own project only when Issues wait behind it. `watch`: verify and probes (Quality).
- `checkpoints`, `send` (`app/checkpoints-loop.ts`, `app/checkpoints-pages.ts`): rechecks of checkpoints at the owner
  past `FACTORY_CHECKPOINT_RECHECK_MS` (a Decision is only withdrawn there), Decision steps (default, owner), unscreened Errands
  (`factory-errand`) and Spec revisions that wait (by rule), and the owner's pages.
- `steward` (`app/loops/steward.ts`, `domains/planning/stall.ts`): wake, re-check, requeue, deliver, nudge a quiet
  lead, note a watch whose checkout stays blocked, break a claim deadlock; `factory-steward` says what a stalled Issue
  needs when the rules do not: wake, requeue, backoff, drop, errand or none, never a Decision (an older workflow's
  `raise_decision` is read as a backoff, and so are three asks with no usable answer). A drop files the work left undone as one signal for the repo (the Issue as filer), then closes the Issue `dropped` with a note of the cause and what was tried, and only when an Issue keeps that work (an Issue filed from such a signal files none when dropped). When intake keeps no Issue, the drop is not applied: the Issue stays open on a backoff at the ladder's top rung, with intake's reason in the note. An Errand passes the rules and the screen a lead's
  does, and one a rule refuses is a refused answer. The rules read its command; the stored Errand has no command, no
  check and no host (`asWordsOnly`, in `raiseErrand`): both are words in its detail, since the steward is a model over
  untrusted stall text, and it closes by `errand done` like any Errand without a check. A lost lead is ended by a requeue alone. A quiet lead is no idle one while a call from its worktree waits in a merge line or holds
  the window (`adapters/selfwatch/merge-line.ts`: the entries of `<project>.merge.queue` whose pid lives under the
  start time the entry names, each one's directory from `lsof`): no nudge and no `lead_idle`, however long. While a project has a live lead it reads the main checkout once a pass from local refs
  (`domains/leads/checkout.ts`): off the default branch or dirty is a `main-checkout` health line and, when the branch
  is a live lead's, one note to that lead.
- `triage` (`app/loops/triage.ts`): fingerprint, routes, correlation window; `factory-triage` in settle mode names the
  Issues an Issue must wait for (held to evidence, below), in amend mode the open or settled Issue a signal belongs
  to.
- `queue` (`app/loops/queue.ts`, `domains/planning/queue-edges.ts`): per repo, cycles in the chain, queued Issues that
  wait for nothing, the queue's shape (asked once per shape), the sweep of edges the factory added. `factory-queue`
  answers `after` edges and a tie-break order, recorded in `loop_calls` and read by admission after size. One ask per
  repo per `FACTORY_QUEUE_GAP_MS`, three repos a pass; never against the owner's `prio`.
- `friction` (`app/loops/friction.ts`, `domains/improve/friction.ts`): the week's counts (`read/friction.ts`), cut at
  the counting epoch, against rules: a rate per Issue closed with a minimum sample of 10, or a bare count for the
  serious patterns (a lead that stopped reporting, lead lost, undelivered note; a regression is 0.05 per Issue closed
  from 3). Every 4xx the API answers is a row of `api_refusals` (operation id, caller, status, the field names of a
  422, never a value; `api/refusals.ts`) and the group `api_refused:<operation>:<status>` counts them, a finding at 10 a week. The owner's
  answers that took the recommendation with no note (`touch:decision_answered`) are counted and never a finding of their
  own: `ask_unneeded:decision` holds them all. One signal per pattern, 5 a pass (`kernel/signal-budget.ts`, shared by
  all four signal loops). A pass is
  due after a day or 200 closed Issues (`friction_passes`). It files the retro signal when none went out in 7 days
  (`domains/improve/retro.ts`): an Issue whose lead reads `factory retro --days 7`, writes a Report opening with the
  three largest sources of waste (`read/retro-waste.ts`) and files a signal per change with a `Retro:` marker.
- `hygiene` (`app/loops/hygiene.ts`, `domains/hygiene/`, `adapters/hygiene/`): one project a tick, a throwaway
  checkout of its default branch swept by the probes of `packages/contract/src/hygiene-catalogue.ts` (rendered as
  `docs/hygiene.md`; no probe calls a model). A full pass weekly (`FACTORY_HYGIENE_EVERY_MS`: every probe, the
  project's own, then the judgment), a daily pass of the daily probes; an idle repo's full pass is monthly.
  `factory-hygiene` reads stale and recently edited documents against the code (retried every
  `FACTORY_HYGIENE_RETRY_MS`, 3 attempts). At most 5 findings a project and pass, one signal and Issue
  (`batchSignalText`), a row per key in `loop_findings`. A probe with a `fix` (`stale`, bun `deps`) is fixed by script
  first (`adapters/hygiene/fixes/`, `domains/hygiene/hygiene-fixes.ts`); for a pull-request repo the bump lands as a
  pull request on `factory/hygiene-deps` inside the merge window and nothing is deployed (NL44, NL46). `planLifecycle`
  (`domains/hygiene/hygiene-lifecycle.ts`) reads each Issue through its keys: healed and closed when every probe ran
  green and no lead started, a lead told which keys are green, a red key of a done Issue reopens it (twice at most).
  `deps` and `advisories` fold into one finding per repo, filed past the bar of `docs/hygiene.md`
  (`domains/hygiene/dependency-refresh.ts`). A project's settings are `hygiene:` in `project.yaml`
  (`docs/project.md`).
- `selfwatch` (`app/loops/selfwatch.ts`, `domains/improve/selfwatch.ts`, `domains/improve/overload.ts`, `domains/improve/standing.ts`): sixteen
  deterministic conditions, no model; all but `budget_breach`, `health_line`, `doctor_red` and `start_fault` are the factory itself on this repo. The kinds are
  `migration_clash`, `wait_overdue`, `lead_idle`, `inert_regression`, `heartbeat_stale`, `process_growth`,
  `swap_growth`, `process_storm`, `load_over_ceiling`, `slot_line`, `gates_passed`, `pass_hung` (the pass the runner's watchdog restarted the server over), `start_fault` (below), `health_line` (a line of `factory read health` of kind
  loop, door, checkout, main-checkout, lead-no-agent or macbook-probe that has stood 30 minutes (not an unrouted
  monitor already filed or held for the owner), filed on the line's repo,
  else on this one; its subject is the line's id), `doctor_red` (a project's doctor red for 30 minutes while an Issue of
  the project is queued; admission does not refuse the Issue this one files, or the fix could never start) and `budget_breach` (a project's
  `budgets:` against its last 24 hours of `step_costs`, `readBudgetFacts` in `read/throughput-loop.ts`). The `fail`
  share counts the steps run outside a lead's worktree (a step records no branch: the main checkout stands for the default
  branch) and, inside one, only a clean tree at a commit CI ran on a push to the default branch, so a lead branch's
  red-green loop is left out; its breach is
  not filed while the throughput loop's `failed_run_minutes` improvement of the project is open, nor again after a
  `dropped` Issue unless the share is worse than the one that Issue named (`failBreachHeld`).
  `start_fault` (`domains/improve/start-faults.ts`) is an attempt in any repo tried for 60 minutes without starting. Its
  subject is the failing step, a git or `wtp` command or the step `start_lead` names before the detail
  (`kernel/start-steps.ts`), so Issues that fail on one cause are one finding. It is filed on the host's project, or on
  the one repo whose attempts alone fail; a repo that is a work repo or no project is neither named nor quoted, and
  alone files nothing. The host
  kinds read the host loop's rows; the overload kinds (`load_over_ceiling`, `slot_line`, `gates_passed`) carry an
  evidence block (`overloadEvidence`), which with a run of over-ceiling load lists every test slot hold during it
  (`slotHoldLines`). A subject is its newest row in `loop_findings`: filed once and through the
  finder gate; the same evidence files nothing (a health line and a red doctor are their id alone, so once per cause; a
  work project's line or doctor files nothing, nor does an `account` line; since when each stands is held in memory, and a
  restart starts that count again but keeps the filed rows; a main checkout's row is cleared only once the steward, which
  reads only repos with a live lead, has read it clean); changed evidence is filed again, which intake turns into a
  note on the open Issue; a subject that no longer holds is cleared. A red default branch is filed by the intake's check watch
  alone. `docs/guide/loops.md` lists the kinds.
- `ci-ledger` (`app/loops/ci-ledger.ts`, `githubCiLedger`): the finished workflow runs of this repo and of every
  stored project, queued, started and finished per run in `factory.ci_runs` (pruned after 30 days). Each stored run's
  jobs are read once (`githubCiJobs`, up to 40 runs a repo a pass, newest first) and kept on its row: the jobs that ran,
  their minutes, when each started and completed, the longest wait of one for a runner (job created to started), a self-hosted flag, and whether the only
  job that ran is the stand-in `proven`. `read throughput` shows the wait per project (`ci.runnerWait*`, `ci.jobMinutes`)
  and the hosted jobs at once across all repos (`runners`), since the repos share one limit. It also shows per project
  the CI of one head commit and one whole lead check with the three windows before (`ci.head*`, `check.run`, `history`;
  what each counts and leaves out: `read/throughput-heads.ts`). An unreadable repo is a note in the pass.
- `screen` (`app/loops/screen.ts`, `domains/intake/screen.ts`): up to 10 quarantined signals (after it released a lead's finding held for a work repo), one
  `factory-screen` call each outside any transaction. The answer is checked before anything is done (a promote needs a
  known non-work repo, a duplicate must be an open Issue it was shown, else it is looked into like a `leave`), then
  promote, join (a note on the open Issue) or dismiss as `judge`; a `leave` is promoted with the recommendation as the steer
  in a known non-work project, else dismissed with the reason. A failed call leaves the signal held with a backoff of
  `min(10 min * 2^n, 6 h)`, tried again with no end.
- `errands` (`app/loops/errands.ts`): hourly over open requests (Errands no Issue raised): past `expires_at` closes
  `expired`; with a `check`, up to 20 a pass, exit 0 keeps it, 1..125 closes `not_needed`, anything else is noted;
  with none, from 24 h old and daily (5 a pass), `factory-errand-needed` reads it and only `not_needed` with a reason
  closes it, by `judge`. Closures not by the owner are listed in `GET /v1/since`.
- `reviews` (`app/loops/reviews.ts`): every 15 min (`REVIEW_POLL_MS`) over Issues in an `external` wait, `gh pr view`
  or `glab mr view` in the repo's checkout: an approval, a change request, a comment by someone else, a merge or a
  close wakes the lead (`woken:<issue>:external:<since>`); a failed read changes nothing.
- `desk` (`app/loops/desk.ts`, `domains/errands/desk.ts`): asks every 15 min whether the desk pass is due (the owner
  back after 2 h, the MacBook answering after it was down or its screen coming back for a waiting command, the Console's button, 6 h since the last, a command never
  pushed), then runs checks, a second Errand screen (`rescreenErrand`) and pushes MacBook commands through the
  dotfiles' ask-human script, all of them on a return, one a pass while he is away.
- `fix-causes` (`app/loops/fix-causes.ts`, `domains/hygiene/fix-commits.ts`): every 6 hours, per project, the
  conventional `fix` commits of 35 days on origin's default branch (`adapters/hygiene/fix-commits.ts`) stored in
  `fix_commits`. The same pass (`app/loops/fix-follow.ts`,
  `domains/hygiene/fix-follow.ts`) stores the commits of each ship's `landedRange` (`landed_commits`) and blames the
  code lines each fix or revert commit since the repo's oldest such range removed or rewrote, at most 100 commits a
  repo a pass (`fix_scans`, `fix_links`: one link per fix and blamed commit). `GET /v1/fix-follow`
  (`read/fix-follow.ts`) and the KPI `fix_follow_72h` count an Issue as followed when one fix of another Issue (or of
  none) changed three or more of its code lines that are 30 % of the fix. A fix that only adds lines links nothing; a
  work repo is neither counted nor named. No model.
- `host` (`app/loops/host.ts`, `domains/capacity/classes.ts`, `adapters/planning/snapshot.ts`): every minute, one
  reading of the host in `host_samples` (load, memory as Activity Monitor counts it, swap, the kernel's pressure level
  and free share, compressor, processes, CPU) beside that minute's capacity facts (`leads`, `queued`, `seats`,
  `load_ceiling`); one `lead_samples` row per attempt worktree (RSS and footprint, `domains/capacity/leadcost.ts`;
  steps under a `factory slot run` are not charged to the lead); and the **class snapshot**, every process joined from
  `top`, `ps -Eww`, `launchctl list` and the cwd `lsof` and given the first class that holds: `step`, `lead`,
  `factory`, a tenant (a VM or a launchd job's label), `system`, `owner`, `other`. It stores `host_class_samples`,
  `host_process_samples` and the hourly `host_class_hours` rollup, and runs the slot aim (`app/capacity-aim.ts`) in
  the same pass. `GET /v1/host` reads it.
- `digest` (`app/loops/digest.ts`, `digestOf` in `domains/improve/digest.ts`): every 3 h, per project with an Issue
  open or closed in 7 days, built in code from the Issues (no port) and stored in `project_digests` when its hash
  differs. `GET /v1/projects/digests` counts work by `workOf` from the Issues now.
- `throughput`: once a day, no model; see The throughput loop.
- `reaper` (`app/loops/reaper.ts`, `domains/leads/reaper.ts`): every 5 min ends the processes of closed lead attempts
  (`lead_finalizations.done_at`; an attempt with no row counts as live). One `ps -Eww` and the `lsof` cwd map give
  each process its `FACTORY_SESSION` and directory; a leak is a process whose session names an attempt closed over 5
  min with no live twin, or whose directory lies in such an attempt's worktree (a kept worktree is exempt from the
  path rule). Unknown processes, pid 1, this server and its ancestors are never touched. SIGTERM first, SIGKILL on a
  later pass; each signal is a `reaped_processes` row.

**Dated work** (`issue new --not-before`, the `filed` event's `notBefore`). The Issue settles and queues as any other;
until the instant passes, the queue order gives it the reason `date` (`opensAt`: the instant), it is no candidate, a
dated incident stops no line, and no edge triage or the queue loop infers makes another Issue wait behind it. The admission pass that reads
the clock past it admits it: no event, nobody acts. A lead's own `issue defer --until` is cut to 24 hours
(`deferIssue`), with its `--reason` kept as the timed wait's words.

**Inferred edges** (`checkSettle`, `domains/planning/settle.ts`). A settle answer's `after` edge stands only when a sentence of the
filed title or text names the blocker (`Issue 1177`, `issue_1177`, `#1177`) and says the work builds on, follows or waits
for it; a shared file or topic, or a mention of where a problem was found or seen, is no evidence. An
Issue the owner ranked at `prio` 400 or above (`RANKED_PRIO`) takes none, and the owner's `--after` is stated, not
inferred. A dropped edge is recorded in the call's detail (`dropped: <why>`); one that stands carries
`planning_edges.inferred_by` (`triage: <reason>`, `queue: <reason>`; null when stated) and the queue reason says it.

**Edge readiness** (`planning_edges.ready_since`, `QueueEntry.readyWithoutEdges`, `recordReadiness`). Each admission
look decides an Issue its edges hold a second time as if they were gone. The first look that finds it admissible sets
`ready_since` on its unsatisfied edges; a look that finds it refused for another reason clears it; a satisfied edge is
never touched. An edge with `ready_since` held idle capacity until `satisfied_at` (not needed); one without held it
while something else would have refused it (needed). Readiness is judged per Issue: two Issues behind one free lead
each read ready.

**Finders** (`domains/improve/finders.ts`). `friction`, `hygiene` and `selfwatch` mute a noisy kind. A
finder is the loop plus the finding's first key segment (`judgment:<kind>` for a judgment), across all repos, and its
state is derived from Issue outcomes, never stored: of its ten newest decided Issues (at least 3), a share of dropped
or cancelled above one half **mutes** it for 14 days after its last Issue closed (it files nothing; the findings it kept
are named in the pass record's `overBudget`). After the mute it is on **probation**: one Issue at a time across repos
until one closes done. Both show on Improve and in `GET /v1/finders`.

**The ledger** (`factory.loop_findings`; `domains/improve/ledger.ts`, `app/loops/ledger.ts`) is the one table of which
Issue a loop's finding opened: loop, repo, class, key, signal, and the figure it was filed against (null when it has
none). Once the Issue closed, the next pass reads the same figure again and stores a verdict: `moved` (it fell; a
throughput figure keeps a 10 % band), `flat`, `worse` or `unmeasured` (dropped, cancelled, or no figure). A key filed
again says `Last time: Issue N at figure X, now Y (moved).` in its signal.

`GET /v1/loop-yield` (`read/loop-yield.ts`) answers per signal-filing loop over 7 and 30 days: passes, signals,
Issues, how they ended, the median time to close and how many done Issues moved their figure.

**The judge ledger.** `GET /v1/judgments` (`factory read judgments`, `read/judgments.ts`) checks each judge's answers
against what followed, from `issue_events` and the tables the judges already write: no column of its own. Each answer is
`stood`, `overruled`, `raised_again` or `unknown` (its horizon has not passed and nothing contradicted it; left out of the
share). A steward answer may carry `checked`, what it looked at; it is stored with the call (`loop_calls.answer`) and
shown on the newest answers that did not stand. One SQL expression per judge says it (`outcomeOf`; an edge's is `edgeOutcomes`), and the case file's precedents use the same ones, a triage or queue call by the edges it added:

| Judge | Did not stand |
|-|-|
| The steward (wake, requeue) | the Issue did not move within 30 minutes, or stalled again on the cause of the stall it answered (`unreported` for an idle lead) within a day |
| Triage | an amend whose words came back as an Issue of their own within 14 days; an edge whose Issues touched no common file (`read/edge-need.ts`) |
| The queue loop | an edge needed or not, as above, or one the loop took back because the Issues share no file (a removal for `owner_wait` says nothing of the edge) |
| The screen | a dismissed fingerprint came back within 14 days as an Issue of its own or was promoted (a repeat that only noted an open Issue is the alert firing again) |
| The Errand screen and check | the same need (match key or one-line ask, same repo) was raised again within 14 days |

The Improve screen shows per judge the answers of the window, the share that did not stand and the three newest that did not.
The friction loop reads 30 days of it (`THRESHOLDS.judges`) and files `judge:<judge>` when more than 0.2 of at least ten
decided answers did not stand; the finding's figure is the share, judged by the loop ledger like a KPI's. A work repo's
words are blanked for the read token.

## API, client, CLI

- **Elysia** with zod through Standard Schema and `@elysiajs/openapi`. Who may call a route is the one table in
  `api/policy.ts`; a walk of the OpenAPI document fails the tests on a route without a row. One contract in
  `packages/contract` builds every body; a body that does not parse is exit 9.
- **The CLI is generated** from the OpenAPI document (`apps/cli/scripts/generate.ts`), one command per operation,
  keeping agw's contract: `--format json|plain`, data on stdout, messages on stderr, exit codes, never a prompt. The
  hook, slot, deploy-lock, merge-lock, land, follow, retro (`GET /v1/retro` plus `apps/cli/src/retro-transcripts.ts`),
  role and issue schema verbs are hand-written. With no `FACTORY_TOKEN` or `FACTORY_READ_TOKEN` it resolves the owner
  token from the deployed release's `.env.tpl` through `secrets-run` (`apps/cli/src/credentials.ts`). Retired commands
  answer with the way to the same thing (`apps/cli/src/retired.ts`). Flag help and client-side validation derive from
  the request body's schema (`apps/cli/src/body-schema.ts`; `--schema` prints it).
- **A stop cuts no work** (`shutdown.ts`, `kernel/pass-stop.ts`): the drain signal comes first. The loop runner gives it to
  every pass and starts none after it. Hygiene, self-watch, planning and the CI ledger end at their next step: a hygiene or git child is
  killed with what it started, a hygiene landing lets its merge window go (the next pass closes its branch), and the pass
  throws `PassStopped`, which is neither a failure nor a recorded pass, so the next boot runs it. Event streams close at
  once. The listeners then stop accepting, the requests in flight get 5 s to answer, and the connections close. The passes
  keep a 10 s grace inside the 30 s deadline, the hook socket's close gets 2 s, and a pass cut anyway is replayed by the
  next boot.
- **A restart is waited out** (`packages/client` `sendPatient`, `apps/cli/src/restart-wait.ts`): a call that finds the
  port closed retries with a backoff for up to 90 s (`FACTORY_RESTART_WAIT_MS`), 10 minutes while `data/deploy.lock`
  names a live pid (`FACTORY_DEPLOY_WAIT_MS`); a refused connection is retried for every verb, a reset or timeout only
  for a read and a write the server knows as a repeat (`apps/cli/src/ask-again.ts`; `docs/operations.md`),
  `version_conflict` (409) up to three times. `health get` and the hook never wait. The Console shows
  "Server restarting, reconnecting" and refetches when the stream greets again (`apps/console/src/lib/restart.ts`).
  `scripts/deploy.sh` restarts nothing when the commit is live and healthy (`FACTORY_DEPLOY_FORCE=1` forces), builds
  the newer commit when master moved meanwhile (`DEPLOY_ROUNDS`, 3) and dry-runs the pending migrations in a
  rolled-back transaction (`apps/server/src/migrate-check.ts`) before stopping the old process. Why no gapless
  handover: `docs/decisions.md` NL31.
- **Callers and tokens.** The bearer token alone decides the caller: `owner` (`FACTORY_TOKEN`, required),
  `orchestrator`, `agent` (a lead), `machine` (the door), `signal` (Hermes) and `read`; every other token is optional
  and a caller whose token is unset does not exist. The orchestrator, the owner's delegate, has every owner row except
  four rows that are the owner's own judgment or hands (an artifact's annotations with
  edit and delete, an Errand's approve). Its promote and dismiss of a quarantined signal are its own
  (`dismissed_by` and the Issue's `filed` actor are `orchestrator`). A 403 for a known caller names who may use the
  route. Its events carry the
  actor `orchestrator`; `ownerTouch` (`read/kpis.ts`) counts the owner alone, and its steering is the friction group
  `orchestrator_steer`.
- **Reads** (`/v1/*`, `read/`): needs, flow, chain, Issues, sessions, signals, accounts, queue, loops, friction,
  finders, kpis, retro, host, since and the change stream (`read/stream.ts`: it resumes from an
  opaque cursor without losing or doubling a change). `GET /v1/since` (`read/since.ts`) is the Console's "since you
  were here" band; only the owner's read moves the `console_visit` marker (`app/visit.ts`). Health lines
  (`read/lines.ts`) are kinds `door`, `account`, `loop`, `checkout`, `lead-no-agent` and `main-checkout`.
- **Health.** `GET /health` answers from memory: a background probe (`read/health-probe.ts`, every
  `FACTORY_HEALTH_PROBE_MS`, 10 s) holds the database facts, so a request never waits for Postgres. `ok` is false only
  for a stopped factory: no successful leads tick for 20 min (`TICK_DEAD_MS`), no first tick 5 min after a start on a
  host that is not starved, or a database that errors for 5 min. Else it is `ok` with a `reason`: `starting`,
  `deploying` (`scripts/deploy.sh` holds `data/deploy.lock` and appends to `data/deploys.log`, which `GET
  /v1/throughput` sums per day as `deploys.days`), `starved: …` or `failing: …`. The heartbeat also carries
  `routeP95Ms` and `routeSamples` (`api/route-timer.ts`: the p95 of the server's own routes over 5 minutes; routes
  that wait on a port by design, the report reads and the first 120 s after a start are not timed), since `/health`
  alone answered on 2026-11-14 while every database route timed out. `GET /v1/machine`, polled by every open Console
  page, reads the load and memory alone (`readMachine`), never the whole capacity state. The reader outside the server is the dev host's
  Uptime Kuma push monitor, the one filer of slow routes. Its message names no route: a timed answer of 2 s or more
  (`SLOW_ANSWER_MS`) is logged as it ends (`slow answer: <method> <route pattern> took <ms> ms` in the server's log,
  `api.slow_answer` in the telemetry), so look there first.
- The hook socket is a plain `Bun.serve` unix listener beside the API: its contract (mode 0600, stdout empty bar the
  compaction line) is the hook's, not the API's.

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

`config/throughput.json` holds one ISO time (`FACTORY_THROUGHPUT_FILE` points elsewhere); a missing or bad file stops
the start. Nothing before it counts: throughput, the capacity loop, friction, the ranking's window facts and lead
costs start at `max(asked start, epoch)` and say so as `epoch.cut` (`kernel/epoch.ts`). No row is deleted. A median
over earlier days waits three days after the epoch, the ranking files nothing from a window under a day
(`MIN_RANK_DAYS`), and an improvement filed before it reads `unmeasured`. `read/throughput-answers.ts` writes the
three answers the Throughput page opens on: `host`, `queue`, `cost`. Each read has a test in
`apps/server/test/read-models/` that restates its figures in plain SQL over seeded rows.

- `GET /v1/kpis` (`read/kpis.ts`): seven KPIs with parts, the figures beside them, six history windows.
- `GET /v1/seats` (`read/seats.ts`, `read/seats-model.ts`): the light-seat and cheap-reviewer gates, and the seat mix over
  time (`read/seat-mix.ts`: tier shares, the light row's move-ups by size, five windows before, rebuilt, none stored).
- `GET /v1/capacity-loop` (`read/capacity-loop.ts`, `read/capacity-tuning.ts`): closed Issues, idle allowance-hours, slot
  waits, queue by reason, edges, the setting to change first.
- `GET /v1/retro` (`read/retro.ts`, `read/retro-build.ts`, `read/retro-taste.ts`, `read/retro-settings.ts`): capacity
  figures, build minutes per repo, the owner's caps that bound, the owner's taste, the lead sessions with their transcript paths, the ledger of earlier retro signals; the
  read token gets no path and no words.
- `GET /v1/throughput` (`read/throughput.ts`, `read/throughput-series.ts`, `read/throughput-account.ts`,
  `read/throughput-redact.ts`): host memory and CPU by class, repo and tenant; tests; series; each lead's wall time in
  seven places; the scorecard.
- `GET /v1/sessions` (`read/sessions.ts`, paged by `before`) and `GET /v1/projects` with `/:name`, `/:name/setup`,
  `/:name/hygiene` (`read/project-index.ts`, `read/project-page.ts`, `read/project-setup.ts`).

Rules, one line each:

- Queue order (`orderQueue`, `domains/planning/queue.ts`): the fix of a stopped line, then candidates by the Issue's `prio`,
  then the project's priority (`factory queue prio`, the `prio` column of `capacity_queue_states`, read by the same
  snapshot as the queue state; owed leads never enter the order), then by number. Inside one project and `prio`, Issues
  sort by size, aged one size per `AGEING_STEP_MS`, then by the `factory-queue` order, then by number. Blockers and
  `prio` are never changed. `PUT /queue/prio` is owner only and not on the Console's `WRITES` list: the Projects
  screen shows the Queue column and the lines to copy.
- An edge the factory added comes back out when both Issues shipped with no shared path, or the blocker waited on the
  owner past `OWNER_WAIT_MS` (`domains/planning/edge-need.ts`); `checkQueue` (`domains/planning/queue-edges.ts`) runs
  it through `removeInferredEdge` (`app/planning-chain.ts`), which keeps each removal in
  `factory.queue_edge_removals`. A kind of edge stops (`EDGE_STOP_MIN`, `EDGE_STOP_SHARE`, `kernel/edge-need.ts`) on
  the measure `readEdgeNeed` (`read/edge-need.ts`): a shared file is a proxy for need.
- Lead wall time (`read/throughput-account.ts`): seven places, each taking only the time the earlier ones did not:
  owner, step, slot, merge lock, CI, turn, idle.
- Build minutes: CI runs come through `githubCiTimes` (`adapters/selfwatch/github.ts`); a repo whose CI cannot be read
  keeps its check figures under `build.unreadable`. The six capacity figures the ledger compares are
  `CAPACITY_FIGURE_KEYS` (`packages/contract/src/read-models.ts`).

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

The flow trend (`GET /v1/flow/trend`, `read/flow-trend.ts`) counts running, paused, not started (ready plus held) and
checking per bucket, with the peak and the time-weighted average, from the applied events' `to_state` intervals, never
from samples: 24 hours by the hour, 7 days by the hour (default), 30 days by the day, on UTC buckets.

## The throughput loop

The loop (`app/loops/throughput.ts`, `domains/improve/throughput.ts`, `read/throughput-loop.ts`; its ledger the
throughput rows of `loop_findings`) ranks once a day, with no model, what cost the host's capacity most over the last
7 days in minutes, and files the largest cost per project as a signal. It files nothing against the owner's settings (a
project's `leads:`, a lane's cap, the switch, a priority; NL57). The candidates:

- `failed_run_minutes`: slot-minutes of failed `factory slot run` steps.
- `slot_minutes_per_issue`: slot-minutes per Issue closed `done`, when 25 % above the median of the 14 days before.
- `step_peak_mib`: a step tier whose p90 peak memory is over the project's `budgets.peak` (2 GiB when unset).
- `process_growth_mib`: a process whose footprint grew 1 GiB or more between its first and last notable minute (not
  `postgres`, `kernel_task`, `fseventsd` or transient scanners: `SHARED_MEMORY_PROGRAMS`, `isKernelTask`, `isFileEventsDaemon`, `isTransientScanner`;
  tenants are read below; nor a process of the owner's own apps and terminals, class `owner`).
- `queued_minutes`: the minutes queued Issues waited, one candidate per binding reason (`WAIT_SUBJECTS`, `waitFacts`):
  `memory` and `account`, both on this repo. A `claim` or `lane` wait is a cap the owner set: it is not ranked, and is
  read only as the after of an earlier finding. A wait behind an `after` edge, a stopped line, a Spec, a drain, the
  boot grace or the load is not ranked.
- `tenant_class_mib` and `tenant_growth_mib`: launchd jobs and VMs, from the hourly `host_class_hours` rollups, filed
  on the repo that owns the host's configuration (`DEFAULT_TENANT_PROJECT`): the class's 7-day mean over its budget
  (`DEFAULT_TENANT_BUDGET_MIB`), and a tenant whose newest 24 hours run 1 GiB above its own 14-day median. A VM (`vm:*`) with a median above 0 is
  never a growth finding (`isVmTenant`): its host footprint climbs to its configured ceiling and stays, so a rise below
  it, or a deliberate raise, is no leak. A VM that was not there (median 0) still is one, and every VM counts in the
  class budget.

`failed_run_minutes` and `step_peak_mib` are counted from single runs, so after a fix of one shipped (a ledger row of
the same project and KPI, any subject) only the runs since that ship count while it is inside the 7 days (`lastFixOf`,
`countedSince`), a step tier needing 3 of them; the finding says so and lists the runs it was computed from, at most 20.

A cost under 30 minutes is not a finding; a cost the newest 3 days already left behind is not filed; at most 5 a pass
(`kernel/signal-budget.ts`); a project holds one open improvement. The signal carries the measured before, a target
(half of a time figure; the median for the per-Issue ratio; the peak budget for a step), the query that reads it again
and the retro marker (`Retro: <date> kpi=<kpi> before=<n> direction=down`) as its last words.

**The ledger.** A row per filing is `open`, `shipped` once its Issue shipped, or `dropped` when it closed without a
ship. Three days after the ship the loop reads the same figure over those days (`figureOf`, the SQL of the ranking)
and stores the `after`: `moved` when it fell by 10 % of the before, else `flat` or `worse`, `unmeasured` when the
window has no run, Issue or step. A finding that moved is held out of the ranking until the 7-day window has left the
days before its ship; one that did not is ranked again at once with the earlier attempt named (`reopens`). The weekly
retro's ledger (`read/retro.ts`, `ledgerOf`) joins it by signal.

**A binding cap and the disk fit** (NL57, NL48; `read/retro-settings.ts`, `domains/capacity/disk.ts`). A cap that keeps
Issues queued is the owner's setting: no loop files a signal for it. The weekly retro's bundle (`settings` of
`GET /v1/retro`) lists every cap still set below the default that held an Issue queued for `claim` or `lane` while an
account seat was idle: the project, the lane, the cap, the minutes it bound, the Issues it held and the median seats free
(`host_samples`, kept 14 days). Its lead writes them under "Owner's settings" in the Report and files no signal that
changes `leads:`, a lane's cap, the switch or a priority. Disk is no cap: admission refuses a lead as `disk` when the
repo's learned worktree footprint (`factory.worktree_sizes`, p80 of ten attempts) does not fit the free disk less
headroom (`diskRefusal`; headroom is 10 GiB or 10 % of the volume, so admission stops at about 90 % used, under the disk
alert's 93 %).

**The merge window bounds the leads** (`kernel/merge-capacity.ts`, `read/merge-capacity.ts`). A repo lands one pull
request at a time, and `factory merge-lock` holds the window from the rebase to the merge (`factory land` waits for CI before it asks for the window, and takes a full CI wait inside only when the default branch moved), so the longer of the
median hold and one CI run (its queue plus its run) bounds the merges a day (`allowedPerDay`: 1440 minutes over that) whatever the lead cap says; a lead past that only waits
at `factory land` while it holds a place on the host. The project page's `merge` (`ProjectPageModel`, the Shipped column
of the overview) shows the figure over 7 days.

`budgets:` in `project.yaml` (`budgetsOf` in `packages/contract/src/project-file.ts`) make a breach a signal the day
it happens through `selfwatch`, not this pass; `peak` is also the step target of the ranking.

## Not built

- **The 30-minute forward** (NL5): an unsolved alert reaching the owner. The server reads none of the old core's
  `FACTORY_ALERT_*` settings.
- **A per-request identity on the Console listener:** accepted (NL25). The tailnet ACL is the perimeter; see
  Perimeter.
- **Client work in other repos:** Argo's factory pages leaving for the Console; Iris rendering an artifact inside it.
- **A lead on another agent program** (examined 2026-11-22; the owner deferred it). Leads run on Claude Code only. The three
  subscriptions did about 9,270 dollars of work at API prices in 7 days (leads 7,020), roughly 13,000 dollars a month per
  subscription. The free metered budget is about 300 dollars a month (a 500-dollar rolling 30-day cap; the inference gateway's
  wallet gate refuses optional workflows from 400): under 100 lead-row Issues at Sonnet prices, or an estimated 400 to 600 on
  the cheaper GPT tiers (third-party cost-per-task ratios, not measured on leads). The gateway serves those GPT tiers on its
  OpenAI side only, and the Claude credit pools refuse Claude-Code-shaped requests, so either source needs another program.
  Claude Code is assumed by the start command and resume (`apps/server/src/adapters/hc/terminals.ts`), the six hook events
  (`apps/cli/src/hook.ts`, `integrations/claude-code/hooks.json`), the screen reader (`apps/server/src/adapters/hc/screen.ts`), the transcript
  archive and the account environment. Outside this repo, the guard hooks (one of seven shell guards runs under OpenCode) and
  `rd`, which refuses other agent kinds. It would reopen with a metered budget several times larger, or a need to run
  without the one vendor.
