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
  e2e/        Playwright against a seeded server: every Console screen
integrations/ client pieces other machines install: the Claude Code hook entries, the Herdr glance mod, rd's contract
config/       roles.json (tier and effort per role), team.json (the team's wake cap, its weekly budgets and day allowances and the context bound of a member's session), infra.json (host to repo), throughput.json (the counting epoch), products.json (the products: key, name, former names and repos; a name is its main repo's, a group of several without one keeps a lower-case name)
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
    planning/      projects, plans, the chain, queue order; the steward's stall rules, settling
    capacity/      accounts and windows, memory, load, repo claims, queue state, test slots, admission
    work/          the Issue: events, the total transition table, effects, the review wait
    leads/         attempts, the brief, notes, session state from hook events, the stop rule, the reaper
    quality/       the ship gate, evidence, the watch and verify
    checkpoints/   Decisions, artifacts and revisions, collections, the owner's pages, rechecks
    errands/       Errands and requests, need, triage by rule, match keys, the desk
    hygiene/       probes and findings, the lifecycle, scripted fixes, dependency refresh, fix commits
    improve/       the loops that watch the factory: selfwatch, overload, throughput, friction, retro, ledger
    team/          the members' record, wakes, budgets, the letter, keeping a tab alive
    basalt/        the drift of the basalt libraries and their bump Issues
    marks/         the owner's marks on a running page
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
- A child's environment is built by `childEnv` or `withoutSecrets` (`adapters/secret-env.ts`): no server file copies
  `process.env` or `Bun.env` into one.

## The Issue machine

States (stored; screens show the three counts and the reasons of `docs/language.md` "Where work stands", `reasonOf` in
`packages/contract/src/reasons.ts`; `scripts/vocabulary.ts` fails `make check` on a state word or a count label that is not the table's in a screen's text):
`settling`, `queued`, `working`, `waiting`, `watching`, `closed`. `apply(state, event)` is a total table in
`domains/work/table.ts`: every cell is a transition with its effects, a named refusal or a named ignore, and a missing
cell fails `tsc`. The state, wait, event, queue reason and outcome tables in `docs/language.md` are generated from it and the contract.

- **One writer.** `app/` stores the event, the new state (`UPDATE … WHERE id = $1 AND version = $2`) and the effects
  in an outbox in one transaction, then the outbox runs the effects (`app/outbox.ts`): claimed with a lease, retried
  with a doubling delay. An effect cancelled while its call runs still holds its Issue's later ones back, so `finalize`
  takes away what a start in flight made. Passes of the lead tick overlap: a note, a start over a shell and quiescing
  hold the lead's guard (`app/lead-guard.ts`); `finalize` and the API-error `continue` do not. Boot gives back every claim still held on an effect, a watch, a Decision step or a page: one
  process holds the process lock, so each is a dead process's. A late event that names an old attempt, watch, wait or
  checkpoint is ignored or refused by the table.
- **Facts.** An Issue's facts are the notes it was filed with (`issue new`'s first note, a plan row's and its later
  changed-facts notes), each carrying them as data (`sheet`, `kernel/sheet.ts`; an older note is read back from its
  text, where a line starting `lowercase_name: ` begins a fact). `factory issue amend` (`POST /v1/issues/:id/amend`, the
  owner's row of the policy; `app/issue-amend.ts`) records `amended` with the whole result, so every later reader (the
  brief, triage's words, the light rule, the Judge's case, `chain --paths`, `issue show`'s notes) takes
  the latest; in triage's words and the Judge's list of open Issues, an Issue made from a signal keeps the
  signal's text first. A caller inside the server writes the one key `steward` through `amendStewardKey`, which the brief
  shows under its own heading. A note that carries an amend is cut at 24,000 characters, not 4,000. An amend by the owner
  or his delegate counts as their word wherever a note does (the steward's spent-ladder check `ladderSpent`, the Judge's `overruled`).
- **Short name.** An Issue may hold a `name` (at most 60 characters): given at `issue new`, `signal file`, a row's
  `name:` or `issue name` (`named`; a closed Issue refuses it), and built in code by the filing loops. A missing one is
  never a refusal. Every read that gives a change's title gives `short` beside it: the stored name, else one made from the
  title at read time (`kernel/name.ts`: no path, prefix or spelled-out version, the first clause or whole words).
  `namedChange` and `namedChanges` (by Issue ids) of `read/short-name.ts` give the two together, and
  `packages/contract/test/change-names.test.ts` fails on a contract shape with a title and no short name. The
  Issue's read also gives the first sentence of `facts.why` as `why`.
- **The filer.** `filed`, `noted`, `amended` and `cancelled` may carry `filer` (`packages/contract/src/filer.ts`): the session and the working directory's base name, sent by the CLI in one header (`x-factory-filer`, which also carries the `message` of a chat's agent, see "Chats"). It is kept for the owner's Issue verbs, his Replan filing and ask, and a Replan's cancels (not the factory's own edge notes); a missing header is no filer. A hand-written verb sends none. `issue show` prints it, never to the read token; `issue list --filer-session <id>` lists a session's Issues, closed ones included.
- **The owner's pause.** `factory issue pause <id> --reason "..." [--until <iso>]` records `paused`: a working Issue
  waits as `paused` and its lead hears it once (a Stop, `pause` with `now`, types nothing and presses the stop key: the resume tells it); a stall (not `lead_gone`) or `timer` wait is replaced by it silently; a second pause
  updates in place; other waits, an unstarted Issue, a watch and a closed Issue refuse. It is no stall (the steward
  and the Judge never see it), a lead's `block`, `defer`, `ask`, `ship` and `close` are refused with the pause named,
  and the repo claim is free. It ends with `woken` from the owner or orchestrator (`factory issue note <id> "..."
  --wake`) or once `until` has passed (the planning pass); the steward's wake is refused.
- **A lead's own wait.** `ship` and `close` are taken from a timed wait, and from the dependency or review wait the lead's own `defer` set (`wait.own`), which they withdraw; after a `ship` the pass takes its edges and gates back (a closed Issue's rows hold nothing). A steward's defer, a screened Errand's review and a pause stay. A supersede of an Issue a dependency wait names moves the wait, with its edge, to the replacement (every replacement of a split) instead of waking the lead: the factory's own `deferred` event with `replaced` (`moveWaits`, `app/planning-chain.ts`); a wait that would close a cycle stays and ends with the close. A bump cancelled with no successor still wakes its waiter.
- **A watch holds no place.** A repo's `leads: N` and a lane's cap count leads that build: the claim of an Issue in `watching`
  stays (memory, load, disk, account and lead-aim counts read it while its session runs) but admission skips it
  (`buildingClaims`, `app/capacity-admit.ts`). A failed watch or a note that gives the lead work counts it again at once; it
  resumes with no wait, and no new lead is admitted until the repo is back within its limit (NL93).
- **A review wait takes Decisions.** While an Issue waits for the verdict on a Concept or Spec, the lead may raise and
  amend Decisions about it (`wait.decisions`, each linked by `decisions.artifact_id`). The wait keeps its `since` and
  `told` and ends when the verdict is given and every such Decision is answered, in either order (`verdictGiven`): one
  `note_lead` covers both. A typed note is delivered only once a turn takes it: a lead that stays idle with no turn since
  is typed to again twice, then stalled and started anew (`app/leads-unheard.ts`).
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
- **Cited files** (`citedOwner`, `app/intake-entry.ts`): an agent signal with no `repo` that cites repo-relative file paths, none of them a file in
  the repo its `from` names, goes to the one other project that has one. Two owners or none: it stays. Work repos and findings are never moved.
- **A red Actions job** starts its Issue with its failed steps and the end of the first log (`adapters/intake/github-job.ts`). One
  workflow's checks are one open Issue (`openOfWorkflow`; `docs/guide/parts.md`).
- **App feedback** (`POST /feedback/<app>`) is trust `outside`; its fingerprint is the repo or app and the title, never version or route.
- **No route**: a monitor with no route is placed by the heal pass (`domains/intake/place.ts`). Down past 10 min and unplaced, it is
  filed in `FACTORY_HOME_REPO` when set, else held after 6 h (`unroutedHeldMs`).
  A screen that can neither place nor join it does not dismiss it while it is down: the owner gets one Errand per outage
  (`app/intake-notice.ts`), which the monitor's `up` or a route closes. A monitor deleted from the source while down sends
  no `up`, so its Errand and `/health` line stay.
- **Backlog.** `FACTORY_GITHUB_BACKLOG=1` files every open issue of each polled project on the first pass after a start; unset it after
  (`docs/settings.md`).
- **Who may file where** (`domains/intake/rules.ts`): a work repo hears the owner (NL18) and the lead of an Issue of any project, who
  speaks for him; an unknown repo hears no one, a project the automatic sources its `signals:` lists. Outside text, machine sources and an agent signal with no filer Issue are dropped
  (`work_repo`). One exception (NL78): where the owner's project file names probes under `hygiene.only`, the hygiene loop's own finding of that repo is filed.
- **Alert subject**: the monitor a door route names, with the HyperDX group as `<monitor> [<group>]` (`alertSubjectOf`).
- **Host of an alert** (`groupOf`): the host whose own repo it is (`config/infra.json`), else the project's `host:`, else the one host its `deploy.targets` name, else the host that lists the repo under `repos` (only for a project naming none). A host the table lacks, or targets on two hosts, group nothing.
- **Incidents**: alerts on one host or dependency inside `FACTORY_INCIDENT_WINDOW_MIN` join one incident and one Issue while one is still down. A down that files its own Issue while another Issue of its repo is in its watch regresses that Issue (`regressWatched`); a held down or a join regresses nothing. A red check of the default branch (the `checks` source) is a watched Issue's only when the failing run's head is a commit that Issue's accepted ships name or landed (`landedShas`), on a repeat too: another land's red regresses nothing here. A down whose own `window.end` is at or before that Issue's ship regresses nothing either (`alertEndedBy`), as a repeat on the watched Issue too: it never saw the change. A repeat on the watched Issue's own subject whose window only began before the ship (`alertWindowStart`) regresses nothing at once either: the Watch's `alert` check judges it. A down filed from the unrouted record keeps no payload, so no window, and still regresses.
- **Quiet** (`domains/intake/quiet.ts`, no model): an alert whose Issue closed without a ship keeps its subject quiet for 24 h from the
  close; firings in that time wait for the day's end, and an `up` ends the quiet. A closing note that names another project
  (`cause owner: <repo>`, never a work repo) moves the next firing there instead: its own grace and heal rule, no incident or
  workflow join, no watched Issue regressed; once in 24 h, after which the quiet holds. A source that sends a change once
  never fires again, so its alert waits for the day's end. Three Issues with no ship in seven days make the next
  one `Fix or retune the alert: <subject>` in the project the last closing note names. No source sends a severity.
- **Evidence** (`domains/intake/evidence.ts`): a `down` Issue starts with `history` (the subject's last ten `down` and `up` events and its
  firings in 24 h and 7 d), `before` (its last three Issues: outcome, shipped and when, 300 characters each of the closing reason and the stated cause) and, for a log
  alert, `look` (the `agw hdx query` commands and the window's error spans). All from the factory's own record; no outside service. A down filed within seven days of a ship of the subject, in that Issue's repo, also ends its text with "The fix of issue_N … did not hold" and that cause (`didNotHold`).
- **Amend or new.** A loop finding is matched by its key alone (`findingKeyOf`): an open Issue of that key takes it as a note; one closed
  within its repeat window (24 h, or `LoopFinding.repeatWindowMs`) counts a repeat; else it files anew. Other signals that clearly overlap an
  open Issue's title amend it. One that states its own `acceptance:` and matches an Issue whose lead has started
  (`attempt` above 0) files its own Issue `after` that one instead (source `signal`). Otherwise `factory-triage` sees the open and day-recent Issues and answers amend, "already settled" (the ask files anew, its text naming that Issue), or
  neither. Triage never dismisses. A `down` alert (checks, deploy, Kuma) is shown open Issues only: no closed Issue covers it, so it files anew, its `before` naming
  the subject's earlier Issues, unless an open Issue takes it or the quiet after a close without a change holds it. `POST /signals` waits for it at most `triageWaitMs` (8 s). A retro lead's finding (`--subject`) is a loop finding of loop `retro`: it passes the finder gate before intake and is matched by its key;
  `Drill: <case> failed` joins only an open Issue of its case. An agent's signal that names a CI run (`/actions/runs/<id>` or `run <id>`) an open
  checks Issue carries in an alert's `url` is a note on that Issue, acceptance or not (`coveringRun`), and the workflow is not asked.
- **Follows.** A lead's signal that files a new Issue writes a `follows` edge (source `signal`, actor `lead`) to the lead's Issue and
  takes its plan (`humanIn`); the repo stays the signal's own. One that joins an open Issue writes neither.
- **Grace**: a `down` waits out its door route's grace (10 min unless `factory door route-set --grace-ms`), or a project's heal rule,
  which runs `make restart` in its repo first (`adapters/intake/runbook.ts`). An `up` inside the grace files nothing. A repeat raises the
  subject's count; its lead gets a note at the first repeat, then at most one an hour. A `down` during a watch is a regression at once, unless its own window ended before the ship, or it is a repeat on the watched Issue's own subject from a window begun before the ship (Incidents, above).
- **Bot**: an issue by `github-actions[bot]` is trust `machine`; its subject is the repo and the title without dates and run numbers
  (`workflowSubject`), and while it is open each further one adds a note (`botIn`).
- **Quarantine**: an outside signal is held and reaches a lead only when the owner, his orchestrator or the Judge promotes it, fenced as
  data. A later one with a promoted signal's fingerprint notes the open Issue, else is held anew. Dismiss takes a reason of 1 to 500
  characters (`dismissed_by`: `owner`, `orchestrator`, `triage` on rows stored before the workflow stopped dismissing (an ask it found covered), `screen`, `probe`, or `judge` on rows stored before the two were told apart, which the screen's line lists as unknown). A **probe** (`probe: true`) files nothing and never reaches triage.
- **Screen** (`domains/intake/screen.ts`): the Judge's verdict on a quarantined signal can only promote, dismiss, or join the one open Issue it
  was shown. The first look decides; a `leave` becomes an Issue with the screen's recommendation as the lead's steer. A dismissal of a
  monitor still down with no route keeps the signal and tells the owner (**No route**, above).

## Capacity and leads

Admission, account walls and moves, lead lifecycle and backoffs are in [capacity and leads](capacity-and-leads.md).

### Replan

The Replan process is in [capacity and leads](capacity-and-leads.md#replan).

### Test slots

The host-wide test slots, their grants, fit, order, aim and results are in [capacity and leads](capacity-and-leads.md#test-slots).

### Steps off the mini

The step hosts, placement, the MacBook host, the pressure line, runs, results and the bench are in [docs/operations.md](operations.md#steps-off-the-mini), "Steps off the mini". A declared-remote step takes a free step host unless the host's 7-day median is more than 1.2 times the mini's, or more than 3 times while queued Issues wait on the mini.

### Lead checkouts

A lead host holds no GitHub credential, so the mini fills it (`adapters/remote/lead-checkout.ts`, port `LeadCheckouts`; folders
in `docs/plan/lh/plan.md` "Layout"). Per repo a bare hub takes the mini's push of the default branch and the attempt's start
commit. Per attempt the lead has a clone that fetches from the hub and pushes to an out repo of its own, so no lead can rewrite
another's branch. Both borrow the hub's objects by relative paths, and the hub never runs gc. The mini fetches only the attempt's
branch, forced, into the attempt's twin: a worktree on that branch in the mini's repo, made on demand by git alone (no `wtp`
hooks), installed again when its lockfile changes, and left where it is while a land, deploy or verify request of the attempt runs.
Clone and out repo are removed only once the mini holds every commit of the clone and no tracked file of it is changed. The host's own trim (`leadCheckoutLines`, `trim.ts`) removes a clone that no container holds, once no file in it changed for two hours (`LEAD_IDLE_MINUTES`) and its attempt has ended (the Issue is closed, or on a later attempt), after saving it on the host: its HEAD, its uncommitted files and every ref it holds go to `factory-leads/late/<key>/save.bundle`, verified. The mini fetches that save as `refs/factory/late/<key>` in its repo, with every other ref of it under `refs/factory/late-all/<key>/`; only then are the clone and the host's copy removed: a failed save or fetch keeps it. A submodule keeps it. Its out repo stays.
Git on the mini never pushes into an out repo, since receive-pack would run the lead's hooks and config outside its container.
The branch goes back through the hub (`giveBack`, `refs/factory/back/<issue>-<attempt>`), and until the lead pushes again the
older commit in the out repo does not move the branch.

The host's `ref/` holds the other repos for a lead to read (`app/lead-refs.ts`, port `LeadRefs` of the same adapter): a followed
repo that GitHub says is public is cloned there from its hub with its own objects, any other has a note in its place.

### Leads on a lead host

An attempt whose `host` is set runs in a container on that host; one without starts on the mini as before. Its terminal is
herdr-core's on that machine (address `<host>/<terminal>`), found by the attempt's key, so typing, reading, interrupting and
closing take the same calls (`adapters/hc/terminals.ts`, option `hosts`; the machine is registered on the first start).

- **Start.** The checkout, the line, a container left under the key removed, then `docker run -it --rm`
  (`adapters/remote/lead-container.ts`): no capabilities, no new privileges, no docker socket, the network and slice of the
  host's room, 4 CPUs as a set of the least used cores, 4 GB, 1024 pids, and the newest complete kit. Its first command puts
  the kit's `factory` first on PATH and refuses to go on without it, links and seeds the account so that no dialog opens,
  installs by the lockfile and becomes `claude`. A brief over 100,000 bytes is a file the prompt names. The variables hold no token.
- **A host that cannot take it** (link or machine down, no complete kit, image, account or core) fails the start or the resume for
  now: it is tried again, never counted, and never ends the lead.
- **The line** (`adapters/remote/lead-lines.ts`, port `LeadLines`): the attempt's socket on the mini and its forward to the host.
  Every tick opens the missing ones before the hook lines are read, so a restarted server hears its leads again; a finished attempt has none.
- **Unknown is not gone.** While the link or the machine does not answer, a lookup by key fails or leaves the key out
  (`Terminals.findMany`), and no pass ends, resumes or counts anything on that. herdr-core's list gives a machine 3 s and then
  leaves its terminals out without a word, so a lead with no live terminal there counts as absent only once its container
  was asked for over the link and is not running, and never on the first look since the link came up (the first after a server
  start too). That pass alone calls such a lead lost: a note that finds no terminal there waits.
- **A ship or a hand-over** from the socket waits until the mini has fetched the branch; a failed fetch answers 503.
- **Sleep and wake.** A waiting lead is dormant by the same rule as on the mini, read off `docker top` over the link
  (`Terminals.contained`, without `docker-init`; unread, nothing is ended). Quiesce and close remove the container before
  they touch the terminal; the factory records `pane_gone`, since a removed container says no `SessionEnd`. The wake, and
  the shell a rebooted host brings back, start a new container on the same checkout with `--resume`. The usage wall reads
  the same list.
- **Finalize** closes the terminal and removes the container, takes the line down, and removes checkout, out repo and twin after the
  last fetch. An attempt kept for its landing keeps the twin.

#### Going on in a new attempt

`moved_host` (`why`: `to_mini`, `account`, `drain`, `host_lost`) ends an attempt and queues the Issue without counting a restart (a drained waiting Issue keeps its wait, unless that is `wall`, `unreported` or `blocked`).
`factory lead to-mini` records `to_mini` for a lead that needs what only the mini has. The steward records `account` for a lead
walled on a host with no open account while another place has one. `to_mini`, and the third `host_lost`, pin the Issue to the mini
(column `pinned`, a placement filter). A wait that holds a question or a time, and a shipped Issue, take no move, bar a drain's.

**Draining a host.** `factory host drain <host> --reason <text> [--wait <minutes>]` empties a step host of leads and steps; `factory host return <host>` gives it back. `factory.host_drains` stores the drain until return: no new lead or step starts, running steps finish, and each `app/host-drain.ts` tick moves leads. `mini` cannot be drained. A dormant lead moves at once. A working one is told to finish, and moves once that turn end is saved; after 60 s without a save, `factory hook save` requests it in its container. After `--wait` minutes, a running turn is interrupted. A waiting Issue keeps its wait: its attempt ends, what ends the wait queues it, and the next lead's brief carries that answer as a note. Watched Issues are left alone. Unmoved leads keep test slots.

A lead host whose link is cut keeps its leads until it has been silent past its allowance; then their attempts end and
are taken up again elsewhere. While the link is down, no pass touches them and notes to them wait. The allowance is the
host entry's `silenceMinutes` (default 20); minutes with the mini offline do not count, and a server restart resets the
count. Past the allowance, each attempt ends with `host_lost` unless its land or deploy is running
(`app/leads-silence.ts`); finalizing it asks the host nothing. When the host returns, a save the mini lacks is kept as
`refs/factory/late/<issue>-<attempt>` and named in a note on the Issue; then the old terminal and container are removed.

The attempt after a `moved_host`, `lead_gone` or `moved_up` goes on from the newest earlier attempt that left a save ref or commits
beyond the base (`Worktrees.savedWork`); its brief says from where and why. A save is `refs/factory/saves/<issue>-<attempt>` in the
mini's repo, one commit of the uncommitted and untracked files on the branch's tip. The new branch starts at the old tip with the
save applied uncommitted (three-way, so later commits stay), on a lead host too. The refs go when the Issue is closed.

A remote lead makes its save at every turn end (`factory hook save`), in its out repo, and posts a `saved` line. The mini then
fetches the ref, reads the host's spool for lines no socket took (its own session's alone) and copies the session's transcripts to
`<data dir>/remote-transcripts/<issue>-<attempt>/`; a stored hook fact names that copy. The same is done when the host's link
returns, every five minutes of an open link, and before a finalize archives the transcripts (`app/lead-saves.ts`).

#### Which machine a lead starts on

Admission picks the machine a lead starts on: a passing lead host always beats the mini, and with none passing, the mini's own rules decide. The rule is `domains/capacity/placement.ts`; the host is stored on the attempt's assignment and claim, and the lead's attempt row copies it.

- **Filters:** A host passes only if all of these hold:
  - It takes leads (`atMost` over 0) and its link is up.
  - The project has its own `project.yaml` without `work: true` and is on the host's list.
  - The lead's seat is on the host's `seats`, where it lists them. `app/capacity-seats.ts` takes the seat from the filed or moved-up row, else from the light rule.
  - An account of the project is signed in there and open.
  - The lane is not `apple`.
  - The Issue is not pinned to the mini, has no handed-over landing, and its last attempt left no work kept (a lead host's unlanded work is kept on the mini too).
- **Room:** On a reading at most 60 s old, the host is under `atMost`, has 6 GB available (again for each lead started since the reading), has production not under pressure, and has its disk at most 78 % full with 10 GiB free.
- **A lead elsewhere:** The mini's boot, load, memory, disk, test-line and lead-aim rules do not judge it, and it counts in none of the mini's aim, pace or disk sums. A woken one takes its claim back without the aim, and waits while the claims on its host and the woken leads there ahead of it fill `atMost` (a fix and a watch too; `atMost` 0 holds nobody). Admission counts it there ahead of every new lead. An account move stays within the accounts signed in on its host. With none of them open it waits while none is open anywhere the project allows, else the attempt ends with `moved_host` (`account`). It never takes the open seat: it starts on the Claude row of the same rung, since no other program has a container.

## Quality

- **Ship** (`app/quality-ship.ts`, `domains/quality/gate.ts`). The lead names the merged commits, or none and the factory finds what the Issue's
  branches landed (`Commits.landed`, by content, never the lead's word). Refusals: no such commits; an owner gate (`checkpoint: gate`) with no Spec; an unanswered annotation of the owner's on its Spec or Concept, or an unanswered mark of his; `--repo` without `--commit`, or into a work repo from an Issue in none;
  a ship while the default branch's CI is still red for the commit it lands at and no later commit has cleared it (`ciStillRed`, NL42); a repeat ship
  after an alert regression that names nothing new while an alert the Issue itself was filed or joined with is still down (`alertStillDown`; a monitor on another Issue holds neither this ship nor its Watch); under deploy mode `make`, a deploying change while
  `make version` names a commit without the landed one (`notDeployed`, NL49), but in a project with `deploy.cadence`: there the ship is accepted and the Issue waits for its release (`docs/loops.md`, `release`). `--repo <name>` reads another repo's landed commits, named with `--commit`
  (`docs/operations.md` "Merging").
- `landedRange` (`base..head` of what the change added to its base branch) is the join from a commit to the ship that brought it; a squash rewrites the
  branch's commits, so `commits` alone is not it.
- **Evidence, never a refusal.** Review is recorded when agw's ledger covers the range, or covers the reviewed range of a review
  `factory land` kept across generated files, migration renames or hand-resolved conflicts, and the squash, merge commit or rebase merge of the head it landed, followed back record by record to a range agw covers (`<issue>.accepted`, re-checked by the server); a commit agw routes to light owes none (NL12, NL23): left uncovered, the ship is `covered` if a standard or deep commit of the range is, else `not_required`.
  Acceptance: one `met:` or `not met:` line per acceptance line, cut at 500 characters; a `met:` line that names a workflow file the ship touched (`.github/workflows/<name>.yml`, by file or stem; a stem before a `/` is a directory) and is no static check of it (actionlint, a grep, a pin, a file read, with no word that says it ran) is stored as `not met` with what the runs said (`unproven` lines, `domains/quality/workflows.ts`) unless GitHub lists a successful run of that file for the merged commit or the pull request's head, or a newer push cancelled the merged commit's push run (no other run of the heads ended any way but cancelled or skipped) and one of the newest successful push runs of that file on the default branch is on a commit that contains it (`greenAfter`; the stored line names that run), or no run but a hand-started or skipped one of the file is on those commits and one of its newest successful `workflow_dispatch` runs on the default branch tested the merged commit or one that contains it (GitHub files such a run under the branch's tip of that moment), or the line names a successful run of that file by id whose event is `pull_request`, `schedule` or `workflow_dispatch` (such a run cannot fire on a push to the default branch; the stored line names it), a line that says the workflow did not run (`no push run of x`, `starts no x job`, `x does not run`) is instead `not met` only when such a run of the named event, not skipped, is on those commits, and runs GitHub cannot list leave the line as stated (NL23); a ship that states none is friction (`unstated_acceptance`) and its answer says so; the same `--call` with lines then fills it in, and a repeat that states other lines than a filled one keeps the stored lines and its answer carries `acceptanceKept`. `--decided` and `--idea` lines are stored on the `shipped` event, which is never rewritten: a repeat of the call that states other ones keeps the stored ones and its answer carries `decidedKept`; `issue show` prints the accepted ship's stored lines (`decided:`, `idea:`; JSON: `shipping[].decided`, `.idea`). A measurement's figures (`--measured`, on `issue ship` and `issue close`: at most 10 `{figure, before?, target?, now, verdict: met|missed|unclear}`) are stored the same way on `shipped` and `closed`; a row that measures and ends as done without them is taken, its answer carries a `notice`, and the brief of its lead has a section that says so. What caused a fault and which operation failed (`--cause`, `--operation` on both verbs) are stored there too, cut to 300 and 120 characters; an Issue an alert filed that ends without a cause is taken and answered with a `notice`, and a healed close stores "recovered before a lead looked".
  A picture an artifact links from a listed host is copied into `<data dir>/pictures` at hand-over (`artifact new`,
  `submit`, `revise`, a filed document), and the read and the Console serve the copy: `pictures` on the artifact read names
  each, the Console gets an HTML artifact with them inlined.
  A project whose file lists `views` refuses a ship that landed one of those paths with neither `--picture` nor `--no-picture "<why>"` (stored as `noPicture`; `judgeShip`). A ship may also carry `--look <url>`, `--live <words>`, `--tried live|tested` and `--picture <file>` (png, jpeg or webp by its first bytes, at most 2 MB; a larger one refuses the ship with 422 before anything is stored, one of another type is left out and the answer says why, `pictureLeftOut`), all the lead's word, on the `shipped` event; a repeat keeps the first (`shownKept`). The CLI sends the picture's bytes, never its path. `--seen-by others|him|library|agents|nobody` (the widest audience; `seenBy` on the same event) says who can see the change: without it the factory sets `nobody` with `seenByFrom: code` where it is certain (the Issue's loop findings are only library bumps or dependency updates; or no changed path deploys and there is no `look`), else it stays not said; an unknown word is left out (`seenByLeftOut`), nothing is refused. `GET /v1/issues/:id/picture` serves the newest, 404 to the read token for a work repo's Issue; pictures stay on this host. The Issue read (`shown`) and a finished plan's card (`pictures`, at most three) carry `look`, `live`, `tried` and whether the picture is still kept, from the last accepted ship (`read/ship-shown.ts`); the read token sees none of it for a work repo.
  CI: the pull request's head CI (`adapters/quality/ci.ts`); red or missing is friction (`unproven_ci`). A project that ships by push records no `ci` evidence. A cancelled run judges nothing, here and in the Watch: its jobs that did not pass count as cancelled (dropped where a newer run of the workflow replaced it), and a commit with a cancelled check and no red is `missing`, never green. A head whose run was cancelled is read by a successful run of the same tree, else by the merged commit's checks. A list of runs that could not be read is an unread CI; where the token is refused it, the red stands.
- **Which paths deploy** (`domains/quality/evidence.ts`): the built-in inert paths equal `scripts/verify.sh`'s; `deploy.paths` globs narrow that.
- **First seen live** (`quality_ships.live_seen_at`, `_by`, `live_commit`; `liveProof`): the first positive proof stays. The ship's own `make version` proof (`ship`), else a watch's green deployed-version check (`watch`), or under deploy mode `auto` and `agentic` a green watch in which a make target or probe ran (`verify`, no commit). A ship that deploys nothing, and mode `none`, stay empty; so does every ship from before.
- **What the users have** (`factory.product_live`, loop `product-live`, `factory read products`): per repo, the newest ship the ref of `deploy.public` holds (without the key, the newest seen live) and the deploying ships after it that they lack, library bumps apart. A repo with no answer is not known, never all waiting; work repos get no row.
- **What is worth an act** (`factory.insights`, loop `worth`, `factory read insights`): nine fixed rules (`domains/improve/worth.ts`; three of them read how the factory is used: a call refused to chats, one refused over and over, slow answers in chats), one open insight per rule and product, ended as no longer true, acted or not useful (`factory insight not-useful`); none acts by itself. `factory read decision-results` sets each plan's decisions beside the figures of its measurement rows.
- **Watch and verify** (`domains/quality/watch.ts`, `app/quality-watch.ts`): the project's `make verify` and probes run on the `watch` loop, so a slow verify
  never holds the leads' pass. A pass judges two watches at once, never two in one checkout, and takes in those that fall due while one runs. A ship with a `--base` is judged by that branch's committed `project.yaml`. A red check is retried with a doubling delay, the last retry after 10 delays, before it is a regression. While the project's deploy lock is held, or is held when a run that was not green ends, nothing is run or recorded (up to the six-hour ceiling below); a red whose failing lines are all host
  reachability is rechecked and counts only six hours after the window (`REACHABILITY_MAX_MS`). A regression returns the Issue to its lead twice, then
  it stalls; when the first watch of a light lead or of a seat with `moveUp` regresses, a stronger lead takes over instead. A checkout that cannot be read is rechecked, never passed. A verify that reads state the repo does not own is narrowed by `deploy.targets`;
  the factory keeps no list of other owners' lines.
- **An Issue an alert filed waits for its subject** (`alertCheck`, `app/quality-alerts.ts`). Before, only a new `down` during the hold regressed it (`regressIfWatching`, which now leaves a repeat from a window begun before the ship to this check):
  a subject still `down` when the hold ended changed nothing and the watch passed. Now each subject (`intake_subjects` rows with a stored alert `down`; a loop's
  finding is none) is one check named `alert`, run with the rest: red while one is down (retried, then a regression), held (`blocked`) while every subject is up for less than
  one alert window, green after. A `down` whose window began before the ship (`alertWindowStart`) holds the check too, for two of its windows after the ship, so at most
  two hours: it may still show what the ship fixed. Not beside another red check, and not where the payload names no window. The window is the newest `down`'s `facts.window` end minus start (HyperDX's evaluation interval), between a minute and an hour,
  else 5 minutes (Kuma sends none). A new `down` that files its own incident while another Issue of the repo is watched also regresses that Issue, with the alert's text (`regressWatched`), unless the alert's window ended before its ship. The check is never `inherited`: a change that reaches nothing cannot bring a subject back. A `checks` subject whose repo the poller's last read did not finish (a failed read, GitHub's rate limit, the budget wait; `githubPoller.unread`, held in memory) makes the check blocked while every `down` subject is so, for the same 6 h past the window as an unreachable host.
  The `checks` poller reads the head of the default branch. An open subject the head has no conclusion for (absent, or still running) is read from the branch's newest concluded jobs and statuses; for one still running, a green counts only from the red's commit or a later one, and a matrix family is judged by each shard's last conclusion.
- **Unreached reds** (deploy mode `make`): where every accepted ship deploys nothing and holds only inert paths, a still-red target or probe is stored
  `inherited`, not a regression: it reads the live system the change did not reach (`domains/quality/watch.ts`).
- **Inherited reds**: a `make` target that failed the same way before the ship, or in another Issue's regressed watch in the last day, counts green and
  is never retried (one red, one owner). A CI red whose every failing check was also red, by name, on the merged commit's first parent is inherited the same way; a failing check still running there holds the watch, as does any check of the commit itself still running beside an inherited red. A job GitHub still lists `in_progress` is read by its steps (`adapters/quality/ci.ts`). The watch of a `--repo` ship takes and gives no verify baseline.
- **A cleared CI red** (`Ci.clearedBy`): a later commit containing a red commit that is green, with each failed check passing there, clears it
  (`clearingCommit`). Read first: the commits of the newest 3 successful runs, on the branch, of each workflow that ran a
  failed check, of any event and of the failed run's own (a nightly or a dispatch proves a red however far the branch has moved); then the oldest 20 and the newest 10 later commits.
- **CI of a pull-request repo** (`ship: via: pr`): Verify reads the default branch's CI for the exact merged commit (`mergedSha`). Running or not yet
  visible is looked at again after `FACTORY_VERIFY_RECHECK_MS`; running past an hour is red (queued for a runner only: past four hours); none after 10 min passes with that said. In a project with a `batch` block (not a
  work repo) it **waits for its batch** instead: a commit with no CI run of its own, or the one a full run tested. Its own CI is
  every check bar what a hand or a clock started (a scheduled or hand-started job); one that cannot be read is no pass. The first judged full run holding the commit ends the wait (a red one no verdict
  is ever stored for yields to a later one): green, or red by chance, passes it. A ship of several landings is judged for
  each, and a green run of the newest answers for all. A run of the newest's own does not answer for an older landing whose
  own CI is not green or that a full run tested. If that run is red with its
  verdict, the changes it names (`batch_verdicts.culprits`) go back and the others pass as `inherited`, even when it could
  name none (the red branch's incident holds that one). The check turns red after `batch.after` plus an hour from landing,
  extended by two hours while a red run has no verdict, and by 24 hours for a row of a plan released together. A change of plan files alone waits for no run. Code:
  `domains/quality/batch-proof.ts`, `adapters/quality/batch-judge.ts`. A pass whose CI
  could not be read is marked `unread` and counted apart (`read/ci-unread.ts`). A pending CI wins over a red `make verify` until it settles.
- **The head's run stands** where the ship found the merged commit's tree equal to the pull request head's (compared once, stored as `head` on the
  commits evidence) and the head reads green: a check of the merged commit that the head ran green under the same name counts as green, and a check the
  head did not run is judged as above. A merged commit with no check yet passes at once, unless `factory.ci_runs` holds, for the branch merged into in
  the last 30 days, a `push` run of a workflow that never ran on `pull_request`. Unequal trees, an unread head, or a repo with no row in the ledger
  change nothing. The check's detail names the head.
  Not covered: a push-only job inside a workflow that pull requests also run, chained behind `needs:`, has no check run until it is queued, so the
  Watch can pass before it appears; a red there reaches the default branch's intake.
- **Reopen** (`app/quality-reopen.ts`) is the owner's, within 30 days of closing.

## Checkpoints

A Decision, Errand, Spec or Concept verdict and a pull request review, and how each wait ends: [checkpoints.md](checkpoints.md).

A document (Concept, Spec, Report) belongs to plans (`factory.artifact_plans`), found by rules, never a model
(`domains/checkpoints/plan-of.ts`, first that finds one): stated with `--plan`, its Issue's plan, a `plan.md` or row facts
that name it, the plan its session landed within 24 hours before, the plan's name in its title; else the product of its
repo. The rules run at the filing and in the checkpoints pass (`app/document-plans.ts`). `plan show <project>/<plan>`, the
plan's panel and `artifact list --plan` list them; `artifact show` says how each stands now (`read/artifact-plans.ts`, the line above the document in the Console) and `artifact link --plan` sets them by hand; a work repo's document is on no list the read token or the roadmap reads.

`artifact search` (`app/artifact-search.ts`, `adapters/postgres/artifact-text-store.ts`) finds documents and comments by
their text, Postgres full text with the `simple` configuration (English and German): title hits first, then rank, an opened
document counting double; never the read token. `factory.artifact_texts` holds the newest revision's text, cut at 200,000
characters, filled by the checkpoints pass (50 a pass, newest first) and never by the write of a revision; a text that
cannot be read or indexed is stored empty with the reason in `failed`. It also holds the first paragraph, the word
count and the steps the plan had when a fresh revision was stored (unknown for an older one).

`read library` (`read/library.ts`, rules in `domains/checkpoints/shelf.ts`) lists the documents: open again, current by
plan, what asks him, open comments, past. Specs, Decisions and an Issue's evidence (its Reports with no comment of his,
no ask, no collection and no study or plan title) are none; a collection with a lead page is one. Past, computed at each read: its plan is
over for 14 days, or a newer document of the same kind stands at it, or it has no plan and was not touched for 14 days;
an open question, an unanswered comment or a pin holds it current. Plan states come off the plan rows alone, with no live
chain, so the read answers a page; never the read token.

`read left --plan|--issue|--chat` (`GET /v1/left`, `read/what-it-left.ts`) is what one of them left, one shape for all three and
nothing copied: kept pictures (six, newest first), web addresses of the ships' `look` (each once), documents with their
minutes, the plan with its state and figures, pull requests (the number of the ship's CI evidence, linked from the checkout's
GitHub origin) and the open asks. An Issue shows its own things and names its plan; a plan joins all its Issues, what shows
something first; a chat joins its plans and what its agent wrote. The read token hears nothing of a work repo or a chat. The
Console draws it as one card (`components/library/left-card.tsx`) in the fold "Checked" of a change's page and in a plan's panel.

## Loops and agw

A loop is a named tick (`app/loops/runner.ts`: `LoopSpec`, `passLoop`) with a trigger (an interval, or a kick when something
changed), a budget and single-flight passes; `factory loop list` shows each loop's interval, kicks and passes. Its
deterministic part runs in the server; its judgment is a dedicated agw workflow with its own prompt, tools and skills
(`agent-workflows`), called through the agw port with an idle watchdog (`AGW_IDLE_MS`, 10 minutes; `kernel/agw.ts`). A call is
recorded in `loop_calls` under its key, so the next boot takes it up again: the retake builds its input anew, so it says `rejoin`, and the
port waits for the run that holds the key and marks the answer `joined` (any other refused key is a failure). The clock runs from the loop's last pass
(`loop_passes`), not from boot.

Every workflow is one entry of `WORKFLOWS` (`kernel/workflows.ts`): its agw name, request and answer schemas, its idempotency
key prefix and its retry rule. A caller asks `agw.run(name, request, key, options)`; the agw port (`adapters/agw/port.ts`) is the only
code that knows `agw`. An entry marked `failsWhenUnavailable` answers a failed model run with a neutral result whose reason
starts "<name> unavailable:"; the port turns that into a failed call (`gone`), so the retry runs and nothing is recorded as
asked, settled or paged on it. Each entry has an example in `packages/contract/fixtures/loops.json`, parsed by
`apps/server/test/loops/wire.test.ts`.

**The case file** (`casedAgw`, `app/case-agw.ts`, `read/case-file.ts`). Every request of the five judges carries `case` (`JudgeCase`,
`packages/contract/src/case-file.ts`): the Issue as filed with its current facts (`currentSheet`) and other filing notes, the owner's notes, the repo's brief (stored `project.yaml` and the head of AGENTS.md,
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
| `friction` | 15 min | none |
| `hygiene` | 15 min | `factory-hygiene` |
| `screen` | 10 min | `factory-screen` |
| `fix-causes` | 6 h | none |
| `selfwatch` | 5 min | none |
| `ci-ledger` | 15 min | none |
| `batch` | 2 min | none |
| `release` | 2 min | none |
| `host` | 1 min | none |
| `reaper` | 5 min | none |
| `errands` | 1 h | `factory-errand` |
| `reviews` | 15 min | none |
| `desk` | 15 min | `factory-errand` |
| `throughput` | 24 h | `factory-throughput` |
| `basalt-drift` | 1 h | none |
| `telemetry-review` | 24 h | `telemetry-review` |
| `team` | 45 s | none |
| `shifts` | 10 s | none |
| `letter` | 5 min | none |
| `asks` | 15 s | none |
| `pin` | 5 min | none |
| `mark-crops` | 30 s | none |
| `product-live` | 1 h | none |
| `worth` | 24 h | none |
| `threads` | 2 s | none |
| `chat-posts` | 10 s | none |

<!-- loops-table:end -->

The rules each loop applies (what it decides and files), dated work, edges, the finders' gate, the ledger and the judge ledger are in [docs/loops.md](loops.md).

## The team

A team member is a charter, a figure and a refusal list. The server runs the members `FACTORY_TEAM` names (none by default): the `team` loop wakes the Queue Manager and the Throughput Manager, the `basalt-drift` loop the Basalt Maintainer, and the `shifts` loop runs their tabs (`docs/operations.md` "The Queue Manager", "The Basalt Maintainer", "The Throughput Manager"). The charter is `team/<member>.md`: the system prompt of the member's tab and the owner's lever, which he edits in planning. It has eight headings, in this order: Mandate, Figure, Wakes on, Shift, Verbs, Refuses, Character, Kill rule. The file's name is the member's name (`MEMBER_NAMES`).

- **A rule held only by the charter is lost at the first compaction.** `scripts/charters.ts` (a step of `make check-quick`, covered by `apps/server/test/team/charters.test.ts`) holds it to the code. It fails on a missing, extra or misplaced heading; on a verb of Verbs that is no command of the CLI or that the member's row in `apps/server/src/api/policy.ts` refuses; on a verb of Refuses that the row allows; and on the word steward naming a member.
- **A bullet names its verb first, in backticks:** `issue cancel`, two words. A refusal the server enforces inside a route the member may call is written with a qualifier (`issue note --wake`) and listed in `NARROWED` with the words of `policy.ts` that carry it.
- **The charter holds what stays true across shifts.** What changed since the last one is the packet; the verb card is `factory --help`. A charter links to them and never copies them.
- **Steward is the loop's word.** A member is named for what it owns: Queue Manager, Basalt Maintainer, Throughput Manager.
- **A member's tab** (`app/team-shifts.ts`): one Claude Code session, key `team-<member>`, in the factory checkout's space, started on the member's first wake and never before. Its folder is `<data dir>/members/<member>`, emptied for each fresh session and part of no checkout (a folder with `.git` at or above it is no start), so what its shell writes there harms nothing; a write by absolute path is not blocked. The charter is read from the main checkout by absolute path. Its argv appends the charter to the system prompt (`--append-system-prompt-file`) and refuses `Edit`, `Write` and `NotebookEdit`; its `FACTORY_TOKEN` is the member's derived token, `USAGE_LANE` and `FACTORY_SESSION` its key, its seat the role row `member-<member>`, its account the one a new lead would get. A program without `members` or a missing charter is no start. A shift is `open` (all wakes due, number N) and one line typed: "Shift N. Wake: <reasons>. Packet: <path>." with the `team log` command that closes it, the packet put beside the tab (`hc put`); the core holds it while the owner types. `team log` without a shift closes the running one. The Queue Manager's tab stands; the Basalt Maintainer and the Throughput Manager are shift members (`SHIFT_MEMBERS`): the tab is closed once its turn has ended, no shift is due and it holds no typed text.
- **Keeping the tab alive** (`domains/team/keep.ts`, `app/team-shifts.ts`, `app/team-hooks.ts`). The member's hooks are `hooked` events of the team record, each start `tab_started`. Between shifts a session that began before today's owner day is closed by the next wake, so that wake starts it fresh on the role table's seat (`why: stale`).
  - **Context.** `team log` stores what the session's last model call held (`shift_logged.contextTokens`, read from the transcript its hooks name). A shift that did not fail and left more than `clearAboveTokens`, or the member's own `clearAboveTokensOf` (`config/team.json`; the Queue Manager's is 80,000), is followed by `/clear` before any next shift (`cleared`), never during one. Never compaction.
  - **Gone or walled.** A terminal that is gone or a bare shell, or a `limit_stop` (its account is marked, and another one picked), starts a fresh session that is sent the running shift again, three times at most. A session is never resumed.
  - **Silent.** No hook event and no screen change for 20 minutes closes the shift `failed`. If its turn never ended it is interrupted and its session replaced (a shift member's is only closed); a screen that moves is never cut off.
  - **Paused.** The running shift is interrupted and closed `failed` on the next pass, and nothing is started: whoever runs the pass runs it at least every 30 seconds.

## Chats

A chat belongs to one undertaking and is a thread with a number in code (`factory.threads`, `app/threads.ts`): a home
product or none, and every product it touches. What is said in it is stored message by message (`factory.thread_messages`),
for good. A chat may be begun with a name no product has (`factory.threads.new_product`, `thread new --new-product`): no home, no
products, shown as a product with "no repo yet". Its agent makes the repo (`config/thread/new-product.md`), and a move drops the name. A chat is on while `FACTORY_THREADS` has its home product (one without a home: has any) and no
product it touches is off, a work repo's product like any other. The setting names slugs, or says `all`: every product whose first
repo is checked out on the host, `-<slug>` beside it leaving one out; a repo synced later has chats from then on. Of two
products with one slug the first has it. No cap on agents: more than eight at once is one `news` a day in the Factory's
newest chat, with the host's load. A chat that is off answers 404, as one that does not exist. The API stores what the Console
listener brings it as `owner` (only `owner` is his word), as it does his sentences Hermes passes on from a memo and a whole memo the Iris server sends, and anything else as `host`; the read token never reads the words, and the change stream carries the two numbers
only.

**A chat may be opened with no message** (`POST /v1/threads/open`, `factory thread open`, a lead's verb too): a home
product, a title, its notes and the plans it holds. Nothing starts and nothing is said in anybody's name; a work repo's plan, a
product that is off, a plan nobody has and a plan another chat holds are refused, and the same id again answers the same
chat. Until someone writes in it, no plan news, close ask or crowded note is stored in it, so its first message is what
starts the agent, which reads the notes.

**A talk** is a chat with no product and no name of a new one (`isTalk`, `packages/contract/src/threads.ts`); a chat over several products has no home product either and is none. He may have as many side by side as he likes. Its agent starts in the main checkout of `brain` (`FACTORY_THREAD_REPOS` names that and the factory) with the charter `config/thread/talk.md`, and its notes have no headings. It gains no product, holds no plan (a plan its agent lands is recorded as an act and no more), has no Work, head or figure, and gets no news of plans or Issues: what its agent files is filed at its product and stays a line in the talk. No pass asks it to close (a probe's talk is asked as any chat, so none is left open). It is renamed, pinned, moved, joined and ended as any chat. Under each answer of a talk, "Own chat from here" (`thread split`) begins another talk with a copy of everything said up to that answer and leaves the source as it was: no factory line, mark or act is copied, and there is no link back. `/chats/talk` is the page of all talks. `factory.threads.standing` marks the talk that once was the only one; nothing writes it, the page puts it first, and a room address under `/chats/talk/` leads to its number. A lead tries a talk live with `thread probe` and no `--product`.

`GET /v1/threads` (`read/chats.ts`, a fixed number of queries) is the one list of them: per chat its state (the first of
asks, stuck, works, waits, back, quiet; ended once it ended, as under "A chat ends"), one line made by code from facts and at most 240 characters on the wire, which a page cuts by its width (the open question, the counts of what it ordered, what it waits for and until when, else when he last wrote; never a cut answer, `standingOf`), which a chat's own read carries too beside its head (a sentence and one line of facts of at most 90 characters, `headOf`), the build rows of the
plans it holds (off the roadmap, kept 30 s). Which chats the rail lists is one rule, `apps/console/src/lib/rail-list.ts`; the start page's "Goes on" picks from it and `thread list` marks none. Chats stand by product
and inside one by when they were made, so none moves. His read mark, pins and put-away mark are `POST /v1/threads/:thread/read|pin|unpin|put-away|put-back`,
the owner's, the Console's and Hermes'.

A message of his holds up to four pictures (`thread_messages.files`, the sha256 of each). `POST /v1/threads/files` takes one as base64 (png, jpeg or webp by its first bytes, at most 4 MB; the Console listener lets 6 MB through for this write alone), `GET /v1/threads/files/:sha` serves it with the rights of a chat's read, and a message naming one the server does not hold is 422. They lie under `<data dir>/thread-files` (`app/thread-files.ts`), apart from the backed-up blobs; the daily clean-up deletes a file no message names after a day. `thread take` prints each one's path under its message. The browser shrinks a picture to at most 2,000 px before it sends it (`apps/console/src/components/talk/box.tsx`, the writing box of a chat and of New chat).

A message holds up to five chips of what he saw when he asked (`thread_messages.about`: label, value, read, arguments, time of the reading, address). "Ask about it" (`components/talk/ask-about.tsx`) puts one on the box of the chat of the moment and sends nothing. `thread take` prints each with the `factory read` command for it, for the reads in `CHIP_READS` alone (`packages/contract/src/about.ts`), so the agent reads the figure again.

The indexes hold one live session a chat (`thread_sessions`) and one chat a plan (`thread_plans`).

The agent behind a chat is its own API caller, `thread`, whose token is `<number>.<hex>`, derived from the owner's (`kernel/thread-token.ts`). It reads what a member reads, other chats included, and writes its own chat only through seven commands (two below, the landing under Acts, the page further down, `factory thread rhythm` above the runner's ends and `thread show <thing>`), while that chat is open. `factory thread show <file> --title <t>` or `show artifact_<n>|issue_<n>` puts a picture or a card (`thread_messages.card`) in the talk; a Report the agent publishes and a ship with a picture of the chat's plan get their card by themselves, once (`app/thread-cards.ts`), and title and state are read with the chat (`read/chat-shown.ts`). `factory thread take` hands it the unanswered messages, each between two lines naming the author (at most 90,000 characters per take), and records `taken_at`; the rules for marks and for document comments are not in the charter, a take that holds one prints them above its messages (`threadTakeText`). `factory thread say --kind question|news [--tell risk] [--to <n>]` is what it says on its own; a question about a message closes that message. Its answer is its closing text: in a session whose key is `thread-<number>` the hook sends it (at most 16,000 characters) with the stop check and the `turn_ended` line, and `app/thread-hooks.ts` stores a block under a line `[#n]` as the answer to message n and one under `[#n goes on]` as an answer too while no background work runs, else as `news` with `to` n, which leaves n open (a block for a message that already has its answer is `news`; blocks of one message join). It turns the stop back once for a taken message still open, and a text without a block then answers the oldest one only. Words said while nothing is open or while background work runs are `news` (with `to` when background work runs and one message is open): no words are dropped, bar those of a turn that woke by itself after a Stop (below) and, after a question that is the chat's newest message, one line of at most 100 characters with no link on no other message (the pointer at the question; a woken turn drops it only for a question it asked itself). A closing text over the limit is cut by the hook, which says so at its end. A closing text of only `Asked.` is read as no words: nothing is stored, and the stop turns back only for an open message, as with an empty text. A spooled line repeats a stored stop only within 60 seconds and with no message taken since; every line also updates the chat's live `thread_sessions` row.

**The way back to Iris** (`domains/threads/outbox.ts`, loop `chat-posts`, `adapters/postgres/outbox-store.ts`): a message of his whose id is a memo Iris knows (`GET /v1/memos/:id`, asked once, `factory.thread_memos`) gets its answer, or the question that takes its place, as a post in the Iris conversation he spoke in (`POST /v1/posts` with `replyTo` the memo; `chat-<n>` of the chat he first wrote in where the memo has none). A question that names no message follows his last one. So do the answer to the news of what that message ordered (it is over, or one of it is lost or waits for him), and once that it is held; these two are never sent in his quiet hours and wait for 07:00. `factory.thread_outbox` holds one row a message under the post's key, stored before it is sent and sent as first built until Iris has it. A message waits 30 seconds, and one he has read is not sent. News goes only when marked as a risk (`--tell risk`, `thread_messages.tell`): into the conversation of the chat's newest message Iris knows, and in his quiet hours at once only when he wrote in that chat in the last 30 minutes.

**Comments on documents** (`app/document-messages.ts`): his comment on a document no open Issue owns, and his verdict's note on one, is a message of the kind `comment` (ids `annotation:<id>`, `verdict:<artifact>:<revision>`), stored with the annotation in one transaction: his words, then a block "from the page, not his words". `chatOfDocument` (`app/threads.ts`) picks the chat: the one whose agent filed it (its `artifact.new` act), else the one holding its plan, else one made for it, named after it; a document of a repo that is no project reaches none. It is `owner`'s only when the Console sent it. An edit changes the untaken message or adds a second one, a delete closes it, and `factory artifact annotation-reply` closes it with its note as the answer. `artifact show` gives each annotation its `state`: sent, reading or answered.

**Marks** (`app/marks-send.ts`, `docs/operations.md` "The marks listener"): a Send on a page of a product with chats is one message of the kind `marks` in the page's chat, `owner`'s from another tailnet device, else `host`'s. The agent answers and files those marks alone (`factory mark reply`, `factory mark file`).

**A sentence from a page** (`POST /v1/threads/say` {to, text, about, id}, `components/talk/say-in-chat.tsx`): a button writes his sentence into the chat `domains/threads/owner-chat.ts` picks: the one named, else the one holding the plan, else the product's chat he wrote in within 14 days (`machine`: the Factory's newest chat with a rhythm first), else a new one. `owner` when the Console sent it, when Hermes names a memo (`thread tell`) or when the Iris server does (the caller `iris`, this route alone, `{to, memo}`: the factory reads the whole memo, refuses one that does not count with 422 and stores nothing while Iris is down, 503), else `host`; the same id is one message. `POST /v1/threads/say/undo` removes it while it is untaken, and ends a chat made for it alone.

**Traces** (`domains/threads/traces.ts`, `app/thread-traces.ts`): what is broken is a message of the kind `note`, author `factory`: it wakes nobody, raises no dot and keeps no quiet chat open. Its id is the event's key, so once. A fault's start and end go to the chat of each product it hits; where there is none, none is opened. `thread_messages.trace` keeps what the line is about, and a read draws a fault's times while `GET /v1/faults` still lists it. A chat holds no line about the queue or the pace; the ones stored before are read nowhere (`RETIRED_IDS`). A cure put next is taken back on its queue row, the Overview or Limits.

**A chat's work** (`read/chat-work.ts`): `work[]` of a chat's read is every change its agent filed (those of chats joined into it too; one filed again as its replacement) and every step of the plans it holds, filed or not, grouped asks, atWork, waits, done (newest first, at most 200); `workCounts` stands beside it and on each chat of the list. An act notes a `thread` change, so the page hears of a filing.

**Acts** (`factory.thread_acts`, `api/thread-acts.ts`): one hook stores every write of the caller `thread` answered 2xx, bar `/v1/threads`, the test slots and what reading a landed plan takes (`project sync`, `plan pass`, a merge window), as an act of its chat: operation id, target, and the message it follows. The CLI sends that number from `FACTORY_MESSAGE` in the filer header. It is kept only when it is a message of the owner in that chat; else the act stands as the agent's own idea and the next take names the number. `factory thread landed` tells a plan it landed: one act per commit, and the chat holds the plan unless another does. A read gives each message its `acts` and the chat's `own` ones, with the target's title and state read then. Nothing is limited: once a day's Issues and plan rows pass 20 and twice the busiest of the 14 days before, the record of changes gets one entry (source `chat pace`, `factory read changes`), and the chat no line.

**Rights** (`domains/threads/rights.ts`, `api/thread-gate.ts`): the agent files and steers work as `thread:<number>`, never as the owner.

- It may run `issue new|amend|cancel|seat|prio|note|pause|refile|link|unlink|supersede`, `plan after|unafter`, `plan rank|pause|resume|close`, `plan put`, `project sync` and `plan pass`, and write Reports (new, links, revisions, retire, restore), answer annotations on any document, and write collections. No answer, verdict, approve, read mark or steer of the factory (queue, capacity, away, accounts, loops, team record) names it.
- Before each write the gate resolves the repos it concerns. A repo the factory does not know refuses it (a work repo is admitted like any other, NL18), as do a chat that is off or ended and a write with no entry in the gate. A cascade cancel stays the owner's.
- A repo of a product the chat does not touch adds the product to the chat, stored as the act `thread.product`.
- With `FACTORY_MESSAGE` naming a message of the owner, `issue new` and `issue note` add that message whole as a second note of the owner, once an Issue and not on one that waits. A new Issue's origin is then `you`, else `factory`. Without `--key` the same message, repo and title file one Issue.
- A plan agreed in the chat is landed with `factory plan put --folder` and starts with no card (`docs/plan.md` "After a row is filed"). A plan the owner paused, or that was paused on a message of his (the stored reason begins `message <n>: `, `domains/planning/slate.ts` `hisHold`), is resumed, paused anew or closed by the agent only on a later message of his; a plan paused that way files none of its rows until then. A plan that becomes later has its pause ended by the planning pass, so a chat's put makes no paused plan later.
- A work repo's plan is put and read like any other, but kept in a bare git repo on the factory's host, never in the repo (`docs/plan.md` "A work repo's plans"); the planning pass reads it there (`stored`, `adapters/planning/git-projects.ts`).
- `issue note --wake` ends every machine wait and the agent's own pause. A pause of the owner's, or one the agent set on his message (its reason begins `message <n>: `), ends only on a later message of his.
- It asks for his hands (`errand request`, which names its product by `--repo` or `--plan`), runs an Errand's check, closes one as a member does (`done` with `--confirmed-by`, `closed_by: thread:<number>`, never an approval), closes one as `not_needed` when `--confirmed-by "message <n>"` names a message of his in that chat that is younger than the Errand (never an approval), turns back one a lead or it can do itself (never an approval or a secret), notes a session and files a signal as `agent:<repo>` with an agent's ceiling. No text says the owner did what it did: a pause or a turn-back reads "the agent of a chat" (with his message where it followed one), a place that knows only the wait says "paused", and its own pause is in neither "what he set himself" nor the product health `paused by you`.

**Its page** (`factory.thread_notes`, `domains/threads/notes.ts`): one Markdown page a chat, at most 8,000 characters, five headings (a missing one is added empty), every version kept; before the first write it is made from the first message. A line under Decided says "the owner" only with the number of a message of his, else the server writes "the agent". `factory thread notes [--write]` and `factory thread name` are its agent's. A title of the agent has at most 32 characters and does not begin with its product's name (`titleRefusal`), anyone else's at most 60; an unnamed chat shows the first four words of its first message (`read/unnamed-title.ts`). `PUT /v1/threads/:thread/notes` with `base` is the owner's, 409 with the newer text when the agent wrote since, and the agent's write is 409 over a change of his its session was not told.

**The packet** (`read/thread-state.ts`): `thread take` prints, before the messages, the page, the held plans (`thread_plans`) with each open row and what it waits for and rows dropped in 14 days, one queue line per product (places in force, agents at work, queued Issues and the first five in order with what holds each), what waits for him there, the other open chats, the other plans of its products (those being built with their rows in work and how many steps wait or are free, so a status question needs no further read), the newest ships, the last ten settled messages (no picture card, no note, and no rhythm look nor its answer when that answer is "Nothing new") and the files of `FACTORY_THREAD_DIR`; of a work repo it holds only the queue line and the asks of the chat's own products. A queued step that no chain holds is named from the queue reasons as `GET /v1/queue` has them (`read/step-waits.ts`); unread, it says "reason unread", never "free to start". Everything but the open messages is at most 14,000 characters. A new session, a compacted one and a message handed out again get it whole (kept on the session's row, `told`); a later take prints what changed. Its state is read outside the request (swept from the chat runner's look every 15 s, at most once a minute for a chat with an open message or a live session; one log line `threads.state ... ms=` a build); a take waits 2 s at most, else says the state is missing. The notes line says when they were written and how many acts came after them; the head names where the Console answers (`FACTORY_CONSOLE_URL`, else its loopback listener), and names none when that is null.

**Its seat** (`domains/threads/seat.ts`) is a full Claude Code session with every permission and no repo's MCP server, role row `thread`, key `thread-<number>`. It starts in the main checkout of the home product's first repo (the factory's own for a chat over several products, `brain` for a talk), with its charter appended to the system prompt (made at each start from `config/thread/charter.md`, for a talk `talk.md`, and `words.md`, what both say), the tools that open a dialog (`AskUserQuestion`, `EnterPlanMode`, `ExitPlanMode`) refused and `bashOutputMaxChars` 128000. Its environment adds `FACTORY_THREAD`, `FACTORY_THREAD_REPOS` (every repo of its products) and `FACTORY_THREAD_DIR` (`<data dir>/threads/<number>`, its drafts, kept between sessions). `scripts/charters.ts` holds each charter as a session gets it to 6 KB (`talk.md` to 60 lines) and every `factory` command it names to the `thread` rows of `api/policy.ts`. Like a team member's it starts fresh, except after a change of tier or effort (below), and it may start in a checkout.

**Its runner** (`app/thread-sessions.ts`, the `threads` loop) looks every 2 seconds, and at once when a message is stored, at the open chats with an unanswered message or a live session. Whoever wrote the message, it wakes the agent.

- **Every decision is read from the tables and the terminal**, so a restart of the server between any two steps loses and doubles nothing. The first pass after a start waits until the hooks' spool was replayed: an answer may lie in it.
- **Start.** An open message and no live terminal under the key: the session's row is written (`started_at`), then the terminal started on the account a new lead would get, then its address stored. A live terminal found under the key is taken over; a row without an address is used again. A terminal that is gone ends its row with `crash`. No second start within 30 seconds. An agent starts fresh, with one exception (**Model**).
- **Point.** A message this session was not pointed at gets the line `Message <n> waits. Run: factory thread take`, into a running turn too, and never its words. A fresh session gets it as the program's first prompt: typed after the start it waited about ten seconds. `typed_at` is written after a send, and an uncertain send counts as typed; for a first prompt it is written before the start, as the session's `started_at`, so a restart in between types nothing twice.
- **Again.** Taken or not, a message without an answer is pointed at again once the agent sits at its prompt, has no background work, and 30 seconds passed since the last line or hook.
- **Draft.** Text in the input box is the owner's: nothing is typed and `held_why` is `draft` until the box is empty. The grey hint of a fresh session and the runner's own line, which an interrupt puts back into the box, are no draft; a next prompt suggested by Claude Code would read as one, so every session starts with suggestions off.
- **Side by side.** A pass leaves out the chats another pass works on, so a slow start holds no other chat. Nothing here resets, cleans or switches the shared checkout.

**What its agent is at** (`agent` of a chat's read, `agentNow` in `domains/threads/keep.ts`) is `starting` (no turn yet), `working`, `helpers` (its turn is over, background work runs), `resting` or `error` (a model error or the account's limit, gone on by itself), with `since`; null with no live session and once the starts are used up. It is derived from the hooks on the session's row (`state_at`: when they last changed it) and stored nowhere else; a `session_started` of a compaction changes nothing. A change of a session's start, address, hook, background or end is one `thread` change (a trigger), a new picture of its screen none. `held_why` also says that a start failed, that its model gave an error and that its terminal waits for something; the next line typed clears it, and a turn that starts clears the last two.

**A chat ends** (`domains/threads/ending.ts`, `app/thread-ending.ts`). The pass that wakes the chats looks once a minute at every open one. It may end when no message is open, no question to him stands, no background work, rhythm or open Issue it filed (its own and those of chats joined into it) holds it, and none of its plans is building or waiting (one that waits for a dated reading does not hold it; one the roadmap does not carry holds it for its first day). With plans it is asked once the last is over and its news stored, without one after two quiet days: one message of `factory`, id `end:<thread>:<since>`, "Nothing is open here. Close it." The agent answers with `factory thread end --out --waits --yours` (refused while something it has not seen keeps the chat open). After an hour with no answer, at once with no account, code writes the three lines from the plans, dates and open matters, and as results only what the record holds (a plan built, an Issue filed and closed with a result, a document), each a Markdown link; never an answer's words. A line with nothing to say is not stored, with none of the three there is no news, and an agent's `out` that only repeats its last answer is dropped. A pinned chat is never ended by itself; `POST /v1/threads/:thread/end` without lines is his End, at any time: the agent is closed, plans go on, the rhythm ends. A question his End left open keeps the chat in the list as `asks` for 14 days (`asksAfterEnd`, `read/chats.ts`), not a joined chat's, with `endedAt` still set; open work and plans do not. The lines of a chat that ended by itself raise a dot until he has opened it (none after his own End); an ended chat with anything unread stays in the list. It keeps messages, notes and plans, and a message of his or the stop of one of its plans opens it with a fresh agent. One that ended by itself stays listed (`held`) until he puts it away (`POST .../put-away`, taken back by `put-back`): one time on its row, which counts only while it is after the end, so a chat opened and ended again is listed again. `POST .../reopen` takes an end back with no message: the rhythm the end took off is back, its next look an interval away, and no agent is started.

**A chat moves** (`app/thread-moves.ts`; callers: the owner, the Console, its own agent). `split` {n, id, product?, products?} makes a chat of the products named, else of the same product, that begins with message n and a copy of the notes, if written (from a talk: with everything said up to the answer to n, the talk left as it was, and no undo); `join` {into} moves plans, rhythm and open messages (a chat that holds a plan neither joins nor moves into a talk), sends the other agent both pages as one message, and ends the chat "Went on in <title>"; `undo` puts it back within the hour unless a moved message was answered; on a chat split off, `undo` (within the hour) joins it back: plans, rhythm and every message since go back with their numbers, so in their old order, the message it began with stands open or answered as its copy did, and the chat ends "Went on in <title>". `move` {product} gives another home and answers `was`, each moved chat's product, products and new name, which a `move` with `products` and `newProduct` puts back; `name` answers the name before (null: none, which sent back removes it); `pass` {n, to | new} (`factory thread pass`) stores his open message whole in the other chat, answered once, there. A read gives such a message `from` or `passed`.

**Ending an agent** (`domains/threads/keep.ts`). Every row keeps why it ended (`end_why`), and what the decision needs lies on it too, so a restart starts no count anew.

- `quiet`: nothing open, no background work, no running turn and no sign of life for 60 minutes; 15 when the last model call read over 200,000 tokens. Text in the input box keeps it. A sign is a hook, and a change of the screen (kept as a hash) only while the hooks have not said the turn ended or the core says `working`: Claude Code redraws an idle screen by itself.
- `account`: a `limit_stop` marks the account (`windows.hit`), and a fresh agent starts on another one. With none open the messages wait as `no account until <time>` and go in by themselves then.
- `hang`: a message open, the agent not at its prompt and no sign for 20 minutes (interrupt, close); or three lines typed without an answer.
- `crash`: the terminal is gone, or an API error that three `continue`, each after 60 seconds, did not heal.
- `asked`: the chat went off (its product left the list), or ended. One that closed its own chat may finish its turn for 2 minutes.
- `fresh`: only looks of a rhythm wait, stored after the agent started, and it rests at its prompt; while its turn or background work runs the look is held, never typed into it. A look with a message of his in the 30 minutes before it is no such look: it goes into the running session, so the agent he talks with is not replaced under the talk.

**What wakes it on its own** (`app/thread-wakes.ts`, in the `threads` loop before the runner). Each is a message of the author `factory`, stored with what was seen or looked at, so a restart stores none twice. The Console never draws one as a bubble: the page read adds its sentence (`told`, `domains/threads/told.ts`, one for each kind, the joined chat's note included) and it stands as a line with the whole text folded under it; a new kind gets its sentence there.

- **Plans.** Once a minute every plan a chat holds is read off the roadmap (`read/plan-news.ts`). A change to over, or to waiting with the holder `stopped`, makes one message (`plan:<plan>:<state>:<when seen>`; text by `domains/threads/news.ts`: the stopped rows with their why, else the closing card). `thread_plans.seen` holds what was last seen; plans held before the migration are seen, not told. A paused, later or closed plan makes none. An ended chat is opened by a stopped plan; an over plan leaves it ended.
- **Steps done.** Once a minute, for a plan a chat holds that is not over: the steps of it closed since the chat's last built message make one message, `plan:<plan>:built:<to>` (text `builtText` in `domains/threads/news.ts`). It comes once the oldest of them closed an hour ago and the chat's last built message is three hours old, or 20 minutes and an hour when one of their ships has a look address (`builtOf` in `app/thread-wakes.ts`). Nothing while a built message of the chat is unanswered. The Issues the chat filed on a message of his are not in it. Under the list of a built message the chat is asked to look at the pages among them before it answers him (`lookAsk`, `domains/threads/orders.ts`): a ship with a look address that is no loopback one, seen by him or others or by no word, the newest five; the repair is one Issue in the plan, and nothing is stored. An over plan's closing message lists its steps above the card. Its sentence is in `domains/threads/told.ts`.
- **A step that stands still.** A plan being built or waiting also names one open step that has stood for an hour with the most open steps behind it over `after` and `needs`: queued with a queue kind that could start now (`NOW_CAN_START`, from the queue reasons), or waiting and held on itself. The chat is told once per step (`plan:<plan>:held:<node>`), by night too, since the message wakes the agent and pages nobody. It hears of one at a time: none while an earlier one of any plan is unanswered or at most 3 hours old. An ended chat and the talk hear none.
- **What it ordered** (`domains/threads/orders.ts`). A chat is told by one message when everything it filed for one owner message has ended. One set is the Issues filed with that message's number (`FACTORY_MESSAGE`), read every 10 seconds once the message is answered or stopped. When the last closes, one factory message lists each as done, not done or taken back, and the agent writes the owner what he can do now. Issues filed for no message of his are no set. An Issue that closed without its result, or waits for him, is told once before that; one that waits with a question is told by the question instead. A superseded Issue counts as its replacement, and a joined chat's sets go to the chat it went into. An ended chat stays ended; reopened, it is told nothing that ended before the reopening. A talk gets none. A done Issue's line in a set that is over stands behind its ship: the ship's result, its look address, the version (the first nine characters of the commit its live proof saw) and how it was tried (`shipLine`, `domains/threads/orders.ts`); the ships are read once, when the set is stored. The ids `order:<message>:over:<set>` and `order:<message>:lost|waits:<issue>` store each message once. An end before the constant `ORDERS_SINCE` is never told.
- **What an agent under it asks him** (`domains/threads/questions.ts`, `read/questions.ts`). A Decision open with him is one record, `Question`: the change that asks, the matter, its answers, the proposed one and what happens without an answer. The chat's read (`questions`, the oldest first), Yours (`matter.question`) and the change's read (`atOwner.questions`) give the same one, and the chat page stands the oldest over its box. An answer in any of them is `POST /v1/decisions/:id/answer`, which goes to the lead. A chat whose work holds the Issue (filed by it, or a step of a plan it holds) is told the question once and its answer once: `question:<chat>:<decision>:asked|answered`. A chat that was not told the question hears only an answer of his from the last ten minutes, and a reopened one nothing settled before that. What was asked before `QUESTIONS_SINCE` is never told.
- **The clock** (`factory thread rhythm`, `factory.thread_rhythms`, `domains/threads/rhythm.ts`): 10 minutes to 7 days, an end date at most 30 days ahead, optional hours, one a chat; one that would never look (times are counted from when it is set) is refused. A look whose message has no answer yet, or that is more than 5 minutes late, is skipped. After the end date one message says so and the row goes. A chat's read carries `rhythm`. An answer to a look that begins "Nothing new" raises no dot (`read/chats.ts`).

**Model** (`domains/threads/model.ts`). A chat holds a tier (`haiku`, `sonnet`, `opus`) and an effort (`low`, `medium`, `high`), or none: the role row `thread`. He, the Console and the chat's agent set it (`PUT /v1/threads/:thread/seat`, `thread seat`; `thread new --tier --effort`; a lead only on a probe chat, `probe-seat`). The reads give `seat` with `now`, `next` (`default` marks the factory's own) and `switch`; `GET /v1/threads/tiers` gives the choices and why one cannot be served. It holds from his next message: an agent on another seat that rests at its prompt ends (`seat`) and the same Claude session is resumed with `--model` and `--effort`, so the talk goes on and no change of agent is shown; a running turn finishes first, and while work runs beside it the message goes to the old agent. With no transcript the next agent is fresh and reads the notes; a resume that fails to start is tried again, and the third start is a fresh one. `/model` and `/effort` are not typed into the box: they write the owner's user settings and would change every session's default. Fable is no tier: agw has no route for it.

**Stop** (`POST /v1/threads/:thread/stop`, `factory thread stop`). The open messages get `stopped_at` first; then the stop key is pressed once, into a turn that runs. A stopped message is `stopped`: it is pointed at by nothing and starts and ends no agent. Go on (the retry route) or his next message opens it again, and the take says that he stopped it. An interrupted turn says nothing by a hook the factory has, so the server writes the stop on the session itself, with what the terminal's status line counts as still running (helpers, background commands). `probe-stop` is the same in a probe chat, which a lead may call. A helper that ends after a Stop still wakes Claude Code: the hook reads off the transcript that a task's end started the turn and sends `wokenSince` (the last typed line), and with every open message stopped after that line, the turn's closing text is not stored.

A message gets three starts. After the third it waits as `stuck: <reason>` until a new message, an answer or `factory thread retry <n>` (`POST /v1/threads/:thread/retry`). A read of a chat gives `renewals`: each end that another session followed, with its time, reason and account.

## API, client, CLI

- **The landing figures** (`GET /v1/landing`, `factory read landing`, `read/landing-figures.ts`): per repo, for a window of UTC days, each day of it and the days before: changes landed (Issues closed done or healed), CI minutes a change, the green pull request runs of the CI workflow (median and p90), minutes the default branch was red (a push run's red ends with any later green run, a full run's with a green full run), red runs that were not the change's own (the same commit passed too, or each failed test also failed on another branch within a day), releases (release and deploy workflow runs that released something, plus this server's deploys: the CI ledger marks a `release` run with no GitHub release published while it ran, and a `deploy` run that skipped its deploy steps, and neither counts), check minutes on the mini, and changes per hour a lead session ran. A `make deploy` of another repo is a release here only where its timer made it. Where a rule breaks (`read/landing-rules.ts`): merges with no finished full run 2 hours later, minutes a red full run had no named change, changes a red batch named (the quick check let them through), releases beyond one a cadence, minutes a passed commit waits to be live, and processor hours on the mini that could have moved.

- **Elysia** with zod through Standard Schema and `@elysiajs/openapi`. Who may call a route is the one table in `api/policy.ts`; a route without a row fails
  the tests. A body that does not parse is exit 9.
- **The CLI is generated** from the OpenAPI document (`apps/cli/scripts/generate.ts`) and keeps agw's contract (`docs/operations.md` "The CLI"). Hook, slot,
  lock, land, follow, retro, role and issue schema verbs are hand-written. Retired commands answer with the way to the same thing (`apps/cli/src/retired.ts`).
- **`factory --help` is the caller's index**, from the environment alone (it works with the server down): the agent of a conversation (`FACTORY_THREAD`, which also
  resolves no token of its own) reads the `thread` index, a team member (`FACTORY_CALLER=member`, set on its terminal) the `member` index, another agent (`FACTORY_SESSION`) its verbs by task, each as an example call;
  `FACTORY_CALLER` names another class of the policy table, else the owner, by noun; a class with no entries reads the owner's. The entries are `packages/contract/src/verb-docs-*.ts`;
  `--help --all` lists every verb and `factory schema --index` one JSON line per verb. A lead's brief prints the same agent index under `# Verbs`
  (`app/leads-start.ts`): nothing is typed there, so a verb a lead should see gets `index: ['agent']` in its entry, and its policy row must let `agent` call it.
- **A stop cuts no work** (`basalt-server/lifecycle` owns the signals, the drain and its deadline; its steps are in `main.ts` and `shutdown.ts`; `kernel/pass-stop.ts`): the drain signal reaches every pass and none starts after it. A pass that is ended throws
  `PassStopped`, which is neither a failure nor a recorded pass, so the next boot runs it. Requests in flight get 5 s; passes keep a 10 s grace inside the 30 s deadline.
- **A restart is waited out** (`packages/client` `sendPatient`, `apps/cli/src/restart-wait.ts`): a closed port is retried for up to 90 s
  (`FACTORY_RESTART_WAIT_MS`), 10 minutes while `data/deploy.lock` names a live pid. A reset or timeout is retried only for a read or a repeatable write
  (`apps/cli/src/ask-again.ts`); a read gets 30 s to answer and is asked again once after a timeout. `health get` and the hook never wait.
- `scripts/deploy.sh` restarts nothing when the commit is live and healthy, unless the settings file changed since it started (`FACTORY_DEPLOY_FORCE=1` forces), builds the newer commit when master moved
  (`DEPLOY_ROUNDS`) and dry-runs the migrations in a rolled-back transaction (`apps/server/src/migrate-check.ts`) before stopping the old process.
  No gapless handover: `docs/decisions.md` NL31.
- **Callers and tokens.** The bearer token alone decides the caller (rights: `docs/guide/running.md` "Callers"): `owner` (required), `orchestrator`, `hermes` (Hermes with most of the owner's verbs), `iris` (the Iris server, one route), `agent` (a lead), `member` (a team member, token derived from the owner's), `machine` (the door), `signal`
  (Hermes), `read`, a team member and `thread`; a caller whose token is unset does not exist. A lead's own token (`leadToken`, `<key>.<hex>` derived from the owner's over its
  terminal key, the one its terminal gets as `FACTORY_TOKEN`) is `agent` too, also with `FACTORY_AGENT_TOKEN` unset: it forbids and allows
  nothing more, and the request span names the lead as `factory.lead`. A server from before it answers such a token with 401. The orchestrator has every owner row except five
  (an artifact's annotations with edit and delete, a collection's read mark, the visit mark). On the owner's word it records a verdict, a read mark
  and an Approve as his, relayed by it. `ownerTouch` (`read/kpis.ts`) counts the owner alone, a relayed verdict among his.
- **Hermes' writes and his words** (`api/word-hook.ts` behind `api/thread-acts.ts`, `app/words.ts`, `domains/words/`): a write of
  Hermes (its own token, or the signal token it files under) may name the owner's spoken memo (`FACTORY_MEMO`) and its
  sentences (`--sentences 3` or `3-5`, default all). The factory reads the memo from Iris and cuts the words itself;
  handlers read them with `wordCallOf`, and `x-factory-word` says what was taken or why none. A memo counts when it was spoken on a device of `FACTORY_IRIS_DEVICES`, is no post and no call and is
  under 24 hours old. Every 2xx write of Hermes is one row of `factory.hermes_writes`, with his words or with none
  (`factory word list`, `factory word show <memo>`). A record, never a gate: only a range outside the memo is refused (422).
  `thread tell` is the one write that stores the words: with a memo the message is his sentences (`author: owner`), without one
  Hermes' own text as `host`; `via` on the message keeps which it was, and the outbox answers the memo it names.
- **Reads** (`/v1/*`, `read/`): the Console's data and the change stream (`read/stream.ts`, resumes from an opaque cursor; it waits only for transactions that could still write a change, so another program on the shared cluster holds nothing back, and a `beat` every 5 s says how late it is; a client gets only what it asked for, since an older page reads everything again at a frame it cannot read: `?beat=1` for the beat and the kinds `queue`, `plan`, `place` and `agent`, else a comment holds the line open (`KIND_ASKED_BY`, `FRAME_ASKED_BY`; `at-work` and `now` count as `beat`, `factory follow` sends it); while it is late or silent the Console polls its stream-fed reads, on time it reads each again only every 5 minutes, the faults every minute). With `?at-work=1` it also carries the agents at work (`read/at-work-push.ts`): the whole `/v1/at-work` answer once, then the agents that moved, so a page shows a change of station without reading `/v1/now`, `/v1/at-work` or a chat again for it (the console puts them into its cache and onto a chat's cards, `lib/at-work-push.ts`). With `?now=1` it carries the counts of the last day the same way (`read/now-push.ts`, `lib/now-push.ts`): the whole `/v1/now` once, then the parts that moved. The other reads that fall due go out together as one `GET /v1/batch` (`api/batch.ts`, `createDueReads` in `lib/live.ts`): at once after a quiet spell, then requests 10 s apart, 7 s where a chat's words are due, only a read the page shows sets that pace, each no more often than its gap (`lib/policy.ts`: 10 s for `needs` and `yours`, a minute for the other lists, two for the history); the flow map alone keeps its own 1 s pace. A stream that reconnects from its cursor, or is late and on time again, replays what it missed, so nothing is read again for the gap; only a lost cursor is, and only for 11 s after the stream comes back from one. Each change outdates the kept answers it can move, and no other (`noteStreamed`, `movedBy` in `kernel/fresh-for.ts`; the table `KEPT_READS` in `packages/contract/src/change-moves.ts` serves the Console's rules too); what no change announces shows within a minute. `GET /v1/since` (`read/since.ts`) is what
  happened since the owner's last visit (the Console no longer shows it); no read moves the `console_visit` marker: only the owner's `POST /v1/since/visit` does (`app/visit.ts`), and `GET /v1/since?from=` reads a fixed window.
- **The subscription week** (`GET /v1/week-spend`, `read/week-spend.ts`, `factory read week-spend`): usage's `session_week_share` (percent of one Max week
  per session and day) joined to the Issues over the lead hooks' Claude sessions, per weekly window of each account: by product, by kind, by model family, expired
  unused, and per seat what a finished change took. What an account used and lost comes from the accounts' reset ledger
  (`packages/accounts` history); what the weights do not explain is `not known`, weights that say more than the account used are scaled down and say so.
- **One change on a clock** (`GET /v1/issues/:id/spans`, `read/issue-spans.ts`, not the read token's): each attempt's spans from the stored rows and, for an open
  change, the live merge line (asked outside the transaction, 2 s), then where it stands now. Spans overlap; `split` makes them exclusive per kind (`splitOf`) and
  `lost` marks the stretches that were for nothing, one cause each (`domains/improve/lost.ts`: a red its agent had not heard of yet (none where the change merged before the agent had to act), the same red again (on the same commit, the same step, workflow or window refusal, or a failed test in common; a confirming run on another host is none; a commit with uncommitted files names none), a green nobody
  read for lack of GitHub reads, a check in line beside a free step host) with the newest repair Issue. The host loop writes a `factory.way_time` row per closed
  Issue (50 a pass, 14 days back); the throughput loop files a cause with three ships or 30 minutes in seven days on software-factory. A kind with no
  source is listed under `unknown` (a running CI run or review is not stored). `usual` is the repo's median of those rows over seven days (`usualOf`, none
  under three changes). The Console draws it in the fold "How it was built" of a change's page (open on a closed change; `lib/way.ts`) and, without the cards,
  in the panel beside a list.
- **The flow map** (`GET /v1/flow-map?window=24h|7d`, `factory read flow-map`, `read/flow-map.ts`, kept 3 s, under the Console's pace of 4): inputs by
  source (`came` = `became` + `without` + `waiting`), the stations with their jam, the last 50 moves (state changes, slot
  steps and merge windows; a running review and a deploy are not recorded), what came back, and each member (from
  `team/<member>.md`: title, first sentence, `Acts on:` line) and judging loop (`JUDGING_LOOPS`, contract `loops.ts`). A work
  repo is in counts only. `/v1/flow-map/list/:of` is the list behind one count, by the count's own rows; `/v1/flow-map/standing/:id`
  a member's last shifts and charter.
- **Every agent at work** (`GET /v1/at-work`, `read/at-work.ts`, not the read token's): each Issue in state `working` with its station (`building`, `checking`,
  `reviewing`, `landing`, `going_live`, `unknown`), since when, the minutes since it last arrived there (`hereMinutes`) with those it worked and waited apart, how long a change usually stays at that station at its longest (the median, over the changes finished in seven days, of each one's longest visit there, from `factory.way_time.visits`: most visits are cut to seconds by a check or a review between them) and whether it is `long` (past the longest stay of nine in ten of them, and over ten minutes) and `stuck` (long, and nothing has moved for as long: no running check, merge wait, deploy or call, no background work its last turn left, and no turn or sentence of its agent; mid-turn a lead on another machine is silent only up to its last transcript copy, from that copy's last line, and a tool call without a result counts as a running one; a lead of another program whose lines nobody here reads is never stuck mid-turn). A jam in the flow map is three or more stuck changes at one station. The
  station rule is the spans read's (`stationOf`); the sources are read once for all of them and the host's merge line and deploy locks outside the transaction. A turn that
  ended by itself with nothing running is `landing` (CI or merge). No running review of a working change is stored, so its agent shows as `building`. Watches are `proving`,
  waits `aside`. Each agent has a `say` (`words`, at most 90 characters, and `at`): the first sentence of the last thing it wrote itself in this turn, else its running check, merge wait or open step in the station's words (`read/say.ts`). A work repo's change carries no words, its `say` the station's alone. Kept 10 s, the usual times 5 min. On the change stream it is read again on a change of an agent, session, Issue or queue, and once a merge or deploy lock is taken or dropped, which writes no change (`lockMarks`, asked at every poll).
- **The factory now** (`GET /v1/now?window=24h|7d|30d`, `read/now.ts`, not the read token's): the one read of the rail's state, the Overview and its rooms. Each word
  has its one definition in `packages/contract/src/now.ts`. The headline is the sum of the rows (the products and `other`, the work repos without a name), so they cannot disagree. Its buckets
  cover the window exactly: the first is cut at its start, the last ends now and is marked `running`. It is four readings (`work`, `queue`, `clock`, `lasts`), each with `readAt`: one that fails
  answers its last figures as `old`, or null as `failed`. `limit` is null until its loop exists. A poll may be served an answer kept 15 s.
- **How a product stands** (`GET /v1/products` and `/v1/products/:key`, `read/product-board.ts`, not the read token's). A product's name may change (its old ones go to `formerNames`, which every read by name and Find still answer to; an entry of the private overlay merges by key or any of them), and its one id is its `key` in `config/products.json`
  (an entry without one, and a repo in no product: its name's slug); `?product=` of the other reads takes it or the name. Both answer from one board of every product's page, built from the
  reads that own each figure (now, shipped, plan roadmap, faults, yours, library, chats, project index), so a product's figures are theirs. It is a stored reading (below) renewed after 30 s
  and served to every caller, so `at` says how old it is. A product of work repos alone is in neither; an unknown key is a 404 with the nearest.
- **Stored readings** (`kernel/stored-readings.ts`, files under `<data dir>/readings`). A Console poll of `/v1/week-spend` (4 weeks), `/v1/finders`, `/v1/fix-follow` (7 and 28 days), `/v1/insights`,
  `/v1/decision-results`, `/v1/way`, `/v1/plan-roadmap`, and the plan figures of `/v1/threads`, is answered from the last answer, as is every call of `/v1/products` and `/v1/products/:key`. A loop in the server renews each one that was asked for or stored as it falls due (1 to 5 min), one after another, and a restart starts from the files. An answer older than an hour is not served. So is a Console poll of `/v1/needs`, `/v1/yours` and `/v1/library` (no filter), what a page shows first: these three are never served once a person has written or a row of `factory.changes` that can ask something of him has come (`read/asked-stamp.ts`; sessions, agents and places are left out, bar an agent's shift, so a change a page names does not end them), and the loop renews them then, else after 30 s. Every other caller reads as before; after a person's write insights, decision results and the chats' plan figures read anew, and the roadmap answers once more from the kept one while it is renewed. A plan or a row just synced is on the roadmap at the next ask (`planStamp`, `read/plan-roadmap.ts`); everything else on it may be about two minutes old.
- **The Console's ask without the poll header** (`screenMode`, `api/read-models.ts`). `/v1/now`, `/v1/at-work` and `/v1/look-at` answer it from the
  last run (kept 15, 10 and 15 s; look-at is then served up to 60 s while a new run goes on behind it). The Console names the newest change it heard
  of on these asks, so a change that moves the read (`KEPT_READS`) or a person's write drops the answer; every other caller reads anew. In `/v1/now` the three slow parts, how long the work
  lasts, the states behind the clock's means and the week's plan rows, are kept 60 s for these asks, until a person's write. `/v1/flow-map` takes its agents and samples from the at-work read.
- **The read line** (`kernel/turns.ts` `readLine`, one per app). `GET /v1/planning/context`, `/v1/test-failures`, `/v1/projects/:name/plan` `/v1/issues/:id` and `/v1/issue-set` go through `sharedRun` with it:
  4 run at once, 32 wait, the next gets 503 `busy` with `retry-after`. A repeat (same parameters, same redaction) joins the run in flight, also across a write, so its answer may be as old as that run's start.
  A read whose callers have all closed their connection leaves the line, or stops before its next query (`stoppingSql` in `read/bounded.ts`, which also keeps these reads to 4 of the pool's 8 connections, so a loop finds one).
- **Health.** `GET /health` answers from memory: a background probe (`read/health-probe.ts`) holds the database facts, so a request never waits for
  Postgres. `ok` is false only for a stopped factory: no leads tick for 20 min (`TICK_DEAD_MS`), no first tick 5 min after a start on a host that is not
  starved, or a database erroring for 5 min, or the dead-man (`judgeIdle`): Issues are ready (the Pulse's own definition; a switch, a date, a chain, and a `window`, `doctor` or `boot` reason do not count) and for 3 h (`IDLE_DEAD_MS`) no lead has started, nothing has shipped and no lead was woken, unless a deploy holds its lock; the probe reads its facts (`read/health-idle.ts`), the queue view only when nothing moved in those 3 h. That is the third of three readings kept apart: a starved host (`starved: …`, ok, never a page), empty supply (nothing ready, no failure; a line in the daily text and to planning, the horizon's track) and the dead-man (ready work and nothing moves, not ok, the one page the owner keeps while away). Else `reason` is `starting`, `deploying`, `starved: …` or `failing: …`. The heartbeat carries `routeP95Ms` over
  the server's own routes (`api/route-timer.ts`; the first 120 s after a start are not timed). `/health` does not show a slow route: a route answer of 2 s or
  more (`SLOW_ANSWER_MS`) is logged as it ends (`slow answer: …` in the server's log only: in telemetry read the server spans of 2 s and more), and one still open after 30 s (`OPEN_ANSWER_MS`) is logged then too (`api.answer_open`, with the count of open answers), so look there first (the line ends with the caller class of the token, and the request span carries it as `factory.caller`; `GET /v1/issues` and the polled Console screens share concurrent runs and serve a poll's finished answer for 30 s, ended by a person's write; `GET /v1/finders` prices every finder in turn and reuses a finished answer for 2 min, `FINDERS_FRESH_MS`). The reader outside the server is the dev host's Uptime Kuma push monitor, and `GET /v1/machine`, polled by every open Console page, reads load and memory alone (`readMachine`). `GET /v1/machines` (`read/machines.ts`) lists every machine, the mini first: a step host's figures are its probe's, which the read itself asks again (`look`, waiting only when the answer is old), and one not heard from for 10 minutes is off.
- The hook socket is a plain `Bun.serve` unix listener beside the API. Its contract (mode 0600, empty stdout bar the compaction line) is the hook's.
- **What a lead says and does now.** Beside those hooks, the `--settings` of a Claude Code lead and of a chat's agent (`thread-<n>`) add `async` command hooks on `MessageDisplay`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PostCompact`, `SubagentStart`, `SubagentStop` and `Interrupt` (`adapters/programs/claude-code.ts`). Each appends the hook's input to `~/.local/share/factory/live/<FACTORY_SESSION>.jsonl` (the directory 0700, made before a spawn) with no `factory` or `bun` started: Claude Code waits for `MessageDisplay` anyway, so that one is a plain append; the others stage the input and append it in one write, or parallel calls run into each other (two of about 1 MB still can; the reader skips and counts such a line), with a line of the host's time behind it (`FactoryAt`), as no hook input has one. This is not the spool: nothing replays it as facts, none of it reaches a log or a trace, and Postgres gets only the story below. `GET /v1/sessions/:id/live` (owner, orchestrator, Console; a work repo's lead is 404, an ended session 404 `ended`) reads the last 1 MB into sentences and acts, never a tool's answer or a compaction's summary (`domains/leads/live.ts`). The leads' tick removes the file of a session that ended, once the story has the rest of it. Helpers' sentences are not sent by Claude Code; team members and OpenCode leads have no file.
- **The story of a session** (`factory.session_story`, `domains/leads/story.ts`, `app/session-events.ts`). The live files are folded into one row a sentence (at most 2,000 characters), one a finished stretch of work of one kind (`reading`, `changing`, `checking`, `reviewing`, `landing`, from the tool and the command) with its times, its number of calls and at most 40 files or commands, one a helper that ended and one a compaction: never one a call, never a tool's answer, every text through `kernel/scrub.ts`. A sentence, a compaction, another kind of work or ten minutes with no call running and nothing heard ends a stretch; under a minute of reading between two changes belongs to the changing. A file is read from the last byte on, at most once a second while somebody reads the story, else once a minute by the leads' tick; `session_story_cursors` keeps the position and what is open there (never the raw parts of a sentence) only as long as the file lives (the sweep removes the file inside the reader's turn: a file is known by its inode, which Linux gives to the next one at once), so a restart goes on in the middle, and every row's key comes from Claude Code's ids, so nothing is stored twice. `GET /v1/sessions/:id/story?after=<n>` (`factory lead story`, also for `thread-<n>`; the read token is refused) answers 500 entries, the present step with its since, the last sentence, the helpers at work and when it was last heard, and the entries also after the session ended. A lead's rows are kept 30 days after its Issue closed, a chat's 90 days. While an agent is at work its open page reads none of it again: `GET /v1/sessions/:id/story/stream?after=<n>` (server-sent events, the same callers) looks once a second and sends what is new (`read/story-follow.ts`, `apps/console/src/lib/story-follow.ts`); while that stream carries nothing, the page reads the story once a second as before. The Console shows a lead's on its change's page (`/issues/<n>`, where `/agents/lead-…` leads) and a chat agent's on `/agents/thread-<n>`; its terminal, one click deeper, is `GET /v1/sessions/:id/screen` (`factory lead screen`; owner, orchestrator, Console; the last 20,000 characters, scrubbed; a work repo's is 404, an ended session 404 `ended`).

## Perimeter

The API stays loopback. The door is published on the tailnet by dotfiles-private's `tailscale serve` row, the Console
by the mini's dev door on :443 (dotfiles' Caddyfile, NL26); the perimeter is the tailnet ACL by device tag (`tag:mac`,
`tag:phone` and `tag:tablet` to `tag:devhost` on tcp:443; NL25). There is no per-request identity: anything that reaches
the Console reads what the owner reads, plus the owner's write verbs (`matter later`, `queue next` and its undo, a places override and the lend switch among them) and no session start bar a chat's agent (a new chat or a message on the chat pages or a page's sentence, whose author is then `owner`, and Try again or Go on; on a message of his that agent may also pause one repo's queue and run it again, set a product's places and put any Issue first; an Issue it filed or whose plan it holds it puts first without one). A write that did
not come through that proxy from another device gets no token. The listener calls the API as itself (`console`, a token
made at each start, on the `/v1` reads, `GET /capacity` for a view and those verbs only), never with the owner's, and the record says who acted
(`docs/operations.md` "The Console listener"). The door holds only
its own token; the Console proxy never uses the orchestrator's. The Console listener forwards only the writes of
`WRITES` (`api/console.ts`), guarded against a cross-site page (JSON only bar a
delete, no cross-site fetch metadata, no foreign `origin`, 64 KiB). It starts no session bar a chat's agent: a new chat, a message, a page's sentence (all stored as `owner`) and `thread retry`,
whose waiting messages get new starts; Stop ends a turn and starts none. It cancels or reopens no
Issue; promote files one only from a signal already held, dismiss files nothing. `/marks` is the exception: the
listener passes it to the marks listener's handler, where a Send may file one Issue per batch or store one chat message. The artifact frame (`/frame.html`,
`/frame/*`) is served under its own CSP (scripts, no network, sandboxed); the page's `script-src` stays `'self'`.

A lead on another machine holds no token. The server opens one unix socket per attempt (`compose-remote-lead.ts`, mode
0600) to be forwarded to its host; the socket a call arrives on names the attempt and a presented token is dropped. It
serves the two hook routes for that lead's session and the routes of `REMOTE_LEAD` (`api/policy.ts`), each held to what is
its own (`api/remote-lead.ts`): its Issue, what its Issue owns, its project and chain, signals for projects that are no
work project, test slots and merge windows. No command or check of it reaches a shell on the mini, and its handlers see
the caller `agent`. It is opened with the lead ("Leads on a lead host").

Its test slots are a line of its attempt's host, never the mini's (`app/lead-slots.ts`; a step its container cannot run
goes to the mini, below): the fit of a step sent to that
host, counting the steps sent there, the leads' steps together within half of it (`LEAD_SHARE`). The answer reads as a
grant on the mini, so the CLI runs the command in the container. Its costs are stored on that host and size the step;
they answer no later call and prove nothing off the mini.

A declared `remote: true` step does not only wait there: it moves to another step host when the lead's host cannot run it
soon enough, meaning that host would make it wait, or its learned run there is over 1.2 times (`PREFER_TOLERANCE`) that
on another step host. Either way another step host must have room now; the answer then says `relay` and nothing is held.
The CLI sends the step through the request relay, described below, with `--off-mini`: the mini's placement picks the step
host, never the mini itself. A red there is the lead's answer only when a second step host confirms it or the step's reds
there are trusted (`--relayed`); else the lead runs the step itself. Only `make` of the step's own target with its declared `vars`, from the worktree's root, is
sent (the `FACTORY_SLOT_ACTIVE=1` a recipe types on its inner `make` aside, which is not sent either); any other command stays in the container. Where no step host runs it, or another step of the attempt is at the mini,
the call goes back to the line of the lead's host.

A lead's second off-host step does not wait for the step twin while the first runs, and that is intended. The mini runs
one step request per attempt at a time, and a relayed step (`remote: true`, sent off the lead's host) that finds one there is not
sent: it goes back to the line of the lead's host, granted once it fits there and within the leads' share (a host's
first lead step need only fit). Waiting would serialize the lead's parallel steps, each minutes long. A step the lead's container cannot run (dockerfile,
`remote: false`) waits for that one, by a lock in the worktree's git directory held from the push to the returned files,
so no two steps push the ref at once. Server traces, 26 December 2026 to 2 January 2027: 1,493 lead
requests accepted, 20 refused with 409 (all kinds and reasons), from 3 attempts. A second step twin awaits measured need
(Issue 14565).

Such a lead lands and deploys by request (`app/lead-requests.ts`). `factory land` there runs from the attempt's branch
alone (the mini lands no other, so `plan put` lands on the mini only), pushes it to the attempt's out repo
and asks the mini, which runs `factory land` with the same flags in the twin; `factory deploy-lock ... -- make deploy`
asks it to run the project's `make deploy` from its main checkout under the deploy lock. The server builds both command
lines, takes only land's own flags and gives the terminal the agent token, no lead's session (so no hand-over). One
request per attempt and kind runs at a time and a repeat attaches. Each runs in a herdr-core terminal, its record, output
and exit code in `lead-requests/` under the data directory, so a restart ends none. After a land, red or not, the mini writes
the branch and the default branch to the hub (`giveBack`); the CLI streams the output, ends with the same code, moves the
clone there and pushes it to the out repo itself.

Its container has no docker, so `factory slot run` there sends a declared step with a `dockerfile` (`steps.defaults.image`
too) or `remote: false` to the mini as a third kind of request (`apps/cli/src/lead-step.ts`): a snapshot of the worktree
with the step's `carry` and `returns`, pushed to `refs/factory/steps/<issue>-<attempt>` of the out repo, plus the step's
name and the values of its `vars`. The mini fetches that snapshot by its commit, never by the ref: steps asked for at
once push over it. The typed command stays behind, and a command that is no `make` call is a step only by
its `--name`. The mini takes the step and its variables from the default branch's `project.yaml`, puts the snapshot in a
second twin (`<branch>-steps`, installed from its lockfile) and runs `factory slot run` with `make <step.make>` there, so
the step is placed and charged as any other. A step waits for no land or deploy, one runs per attempt, and the files
`returns` names come back as a commit in the hub, which the CLI writes where the worktree did not change meanwhile.

The marks listener (loopback, port 7796) has no identity and no CORS: a page reaches it only through
a dev server's pass-through of `/marks`, or the Console listener's, and it holds no token (`docs/operations.md` "The marks listener").

## Data

One database, schema `factory`. Migrations in `apps/server/migrations/` apply under an advisory lock with a checksum.
Usage and cost are never copied: they join the `usage` schema at read (`read/usage.ts`), and an Issue's `insights` say
`partial` while a lead is alive. The gateway's records of an OpenCode lead carry no session until usage-tracker's hourly
repair links them; until then they are read by the spawn id (`recordsOfSessions`).

## The counting epoch and the three answers

`config/throughput.json` holds one ISO time (`FACTORY_THROUGHPUT_FILE` points elsewhere); a missing or bad file stops the start. Nothing before
it counts: throughput, the capacity loop, friction, the ranking and the lead costs start at `max(asked start, epoch)` and say so as `epoch.cut`
(`kernel/epoch.ts`). No row is deleted. A median waits three days after the epoch, the ranking files nothing from a window under a day
(`MIN_RANK_DAYS`), and an improvement filed before it reads `unmeasured`. `read/throughput-answers.ts` writes three answers (`host`, `queue`, `cost`)
`factory read throughput` carries beside its details. Each read has a test in `apps/server/test/read-models/` that restates its figures in plain SQL.

The reads: `GET /v1/kpis` (`read/kpis.ts`), `/v1/seats` (`read/seats.ts`), `/v1/capacity-loop` (`read/capacity-loop.ts`), `/v1/retro` (`read/retro.ts`; the read
token gets no transcript path and no words), `/v1/throughput` (`read/throughput.ts`), `/v1/sessions` and `/v1/projects` (`read/project-index.ts`).

- **Queue order** (`orderQueue`, `domains/planning/queue.ts`): the fix of a stopped line and a handed-over landing (built, waits only to land, and owed the repo's place meanwhile), then the Issues of
  `factory queue next` (`factory.queue_next`: what the owner or an agent put first, with what must close before them, oldest
  entry first; an entry ends when its Issue starts, closes or is held by a pause, or by `--undo`, and one spent on an attempt that ended in `moved_up` or `moved_host` counts again until the next starts; each is a machine change of
  kind `order`). The host loop puts one there by itself (`app/next-cure.ts`, rule in `domains/improve/next-cure.ts`): when a limit
  has stood for an hour, or was the limit of two of the last three judged hours, the oldest queued Issue that cures it and that
  only capacity holds gets an `auto` entry, one at a time and never again once undone. What cures what is `factory.limit_cures`
  (`issue new --cures`, `issue cures`) and, for a finding of the throughput loop, its figure; `GET /v1/limit` carries the cure, `none`
  when no repair is written. Then the owner's orders (`isHisOrder`: an Issue a chat's agent filed with the number of a message
  he wrote in that chat, or he filed through Hermes, that is no plan step), the higher `prio` first, then the older; places, edges, dates,
  a pause and the load hold them like any other, and what one waits for is not drawn forward. Then candidates by effective plan rank
  (`effectiveRanks`, `slate.ts`: the best of the plan's slate rank and of every open Issue that waits on it through `after`
  or `needs`; no ranked active plan is upkeep, after the second plan; a plan behind upkeep gives way to it for
  `YIELD_MS`, 3 h queued, then takes upkeep's rank, so age decides between them), `prio`, the project's priority (`factory queue
  prio`; owed leads never enter the order), then, for a candidate that is no fix, landing, `queue next` or order of his, a repo whose merge
  line is free before one with `CROWDED_LINE` (2) or more landings waiting (a lead more there adds little; the line is read
  once a pass outside the transaction and kept some seconds, an unread one orders nothing and is noted; `queue order` says it on a row
  that moved later), then by number. Inside one rank, project and `prio`, an Issue a loop's finding filed (`loop` on its `filed` event) stands behind
  for `LOOP_BEHIND_MS` unless it is a bug or incident, then by size, aged one size per `AGEING_STEP_MS`, then the lower Issue number. Then the places the steps of one plan hold in that group
  are exchanged among themselves (never a fix's or a landing's): the higher pull first, which is the steps of the plan that wait behind it, filed or not
  (`stepsBehind`, `plan.ts`, at most `BEHIND_MAX`), plus one per `AGEING_STEP_MS` waited. Pull is never compared across plans. Blockers and `prio` are
  never changed by a loop. `PUT /queue/prio` is owner only and not on the Console's `WRITES` list.
- **A kind of edge** is judged on the measure `readEdgeNeed` (`EDGE_STOP_MIN`, `EDGE_STOP_SHARE`, `kernel/edge-need.ts`); a shared
  file is a proxy for need. `factory.queue_edge_removals` keeps the edges the factory once took back. Edge changes append to
  `factory.edge_events` in the transaction that changes `factory.planning_edges`. The queue still reads the table. An edge has a kind: `after` is released by any close, `needs` only by a close that shipped (`done`, `healed`, cancelled shipped elsewhere) and otherwise breaks (`held_at`, a `broken` event with the outcome and the blocker's reason; the dependent stays queued with a `broken:` reason until a person mends it), `follows` and `supersedes` never hold, and `days` holds a release until that many days after the close. Edges stored before the kinds are `after` edges. An `after` edge released by a close that did not ship notes the blocker's outcome on the dependent (`noteUnshippedBlockers`); a lead whose wait ends with that release hears it with its wake, and one still waiting on something else holds the note, so an early wake does not lose it. The history reader refuses a mismatch, such as a write by a release that predates the ledger
  after rollback. `ready_since` is an admission measurement, not an edge event. By hand, `issue link|unlink|supersede` and
  `issue cancel --by` change edges of any kind (`app/planning-chain.ts`). Two more mend a chain whose blocker is gone,
  both the owner's: `issue refile` files a dropped or cancelled Issue again (facts, kind, seat, priority, open edges, plan
  row) and moves the `needs` edges to the new one (`app/issue-refile.ts`); `issue cancel --cascade` cancels everything that
  needs it, transitively, that no lead has started.
- **Plan tables** (`migrations/*_plan_tables.sql`, expand only): `factory.plans`, `plan_events` (append-only; a plan's rank and status are its fold, never
  columns; `plans.later` is the plan.md's `later:` block as parsed, null when it has none), `plan_rows` (one row per file, a broken file holds only its own `parse_error`; GIN on `paths`) and `planning_gates` (`default_answer` and `due`
  from the start), plus a nullable `plan` on `planning_filed_rows` and on `issues`, where it is the fold of the `filed` event's `plan`.
  The project sync lists each repo it could not read, or whose `docs/plan` is gone, and each failed fetch of a repo with an origin
  (kept by the git source until one works; the last fetched plan is still read) in its `errors`, which the planning pass reports.
  The project sync writes `plans` and `plan_rows` from `docs/plan/` of the default branch (`domains/planning/folder.ts`): the folder is listed each
  time and a file is read only when the blob stored for its path differs. A broken file keeps the last good copy under the new blob with a `parse_error`
  (`plans.parse_error` for a `plan.md`) and is read again at each sync, so a newer release can take it, a deleted open row file stays with `open` false (a deleted done one is removed), and a key that is also in `docs/plan.yaml` is the project's plan
  error. The planning pass, the plan views, `read chain` and `read project-index` read these rows beside `planning_projects.plan` as legacy rows (`servedFolderRows`, `packages/contract/src/plan-folder.ts`), and `planning_projects.plan` stays until the contract migration.
  The same sync keeps `factory.initiatives`, one row per `docs/roadmap/<slug>.md` of a project (`domains/planning/initiatives.ts`, id
  `<project>/<slug>`): a broken file keeps its last fields under a `parse_error`, a deleted one is removed. `read plan-roadmap` answers each as one group (`read/plan-group.ts`): its state and steps from its plans, and one closing card once over.
- **The slate** (`domains/planning/slate.ts`, `app/planning-slate.ts`): `factory plan rank|pause|resume|close <project>/<plan> --reason`
  (owner, orchestrator and the agent of a chat, which ends a pause on the owner's word only on a later message of his; `factory plan shelve` is no slate verb: it writes `plan.md`'s `later` block offline) appends to `plan_events` under the capacity lock, nothing when the plan stands so already; status and
  rank are the fold. A queued Issue of a paused or later plan is no candidate (reasons `plan_paused`, `plan_later`) and a
  held incident stops no line. `close` is final and cancels, as the factory, the plan's open Issues no lead has had. Later and
  closed plans have no rank number. Status `later` is no event: `kernel/plan-later.ts` derives it from `plans.later` on every look
  (loaded by `app/plan-later.ts` for the use cases and `read/plan-later.ts` for the reads), and the planning pass files no row of
  such a plan and ends its pause with one `resumed` event (`docs/plan.md` "A later plan"). An Issue's plan is the one it was filed into, else its filed row's folder.
- **The phase** (`kernel/plan-state.ts`, `planStateOf` and `groupStateOf`): derived on every read, nothing stored: later, building, proving, waiting or over (`docs/language.md` "Phase"). A plan paused on the owner's word reads later until it is resumed. A `later` block's `after` names the plans it starts after, and the line says so until they close.
- **Gates** (`domains/planning/gates.ts`, `app/planning-gates.ts`): a wait on something outside the chain, kinds `date`, `release`, `owner`, `pr` (closed list, no gate holds a command). The planning pass reads the open gates of open Issues, calls each kind's `GatePort` with no transaction open (a `date` every pass, any other kind every 15 minutes), then records `checked_at` and `passed_at` in a new transaction that reads the gates again, so a replay passes a gate once; a port that fails is an entry in `errors` and leaves the gate closed. All four kinds are wired; a kind with no port is never checked. An `owner` gate is a question on an Issue (`ref`), with an optional `default_answer` and its date (`due`): its port is the clock, so with a default and a past date the pass takes it once (`defaulted_at`, `answered_by` factory, a note for the lead), and without one it never passes by itself. `factory gate answer <gate-id>` (`answerGate`, owner and orchestrator, recorded under the caller's own actor) passes it; the owner may replace a default or the orchestrator's answer, the orchestrator a default only. `read needs` lists the open ones oldest first (kind `gate`, with what each holds) and the defaults taken on open Issues (`defaulted`); `issue show` lists an Issue's. A plan row's `gates` entry `owner` writes one on its Issue (`writeRowWaits`, `app/planning-rows.ts`); no verb does. A `release` gate is `<package>@<range>`: the npm registry's public metadata (`adapters/npm/registry.ts`, 10 s, one read per package per pass) must list a version in the range that is 7 days old, and 14 days from the first release of its major; the owner's own packages (`minimumReleaseAgeExcludes` of `bunfig.toml`) skip both, and a range that cannot be read never passes. An Issue with an open gate is no candidate: the queue reason `gate` names the kind, the reference and the next check. A lead's `issue defer --after <ids> --gate release:<pkg>@<range>|pr:<url>` writes its waits here and in the edges, in the defer's own transaction (`recordDeferral`, `app/planning-chain.ts`; the steward's claim defer too): an `after` edge per Issue (source `defer`) and a gate per subject; a released edge and a stored gate are opened again, an open edge somebody stated stays theirs. Once a wait ends without them, the pass takes its own open edges and gates back. The pass wakes the lead once every one of those edges is released (or removed by a person) and every gate has passed, with each outcome in the wake text (`planning_gates.outcome`).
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

`apps/console`, its screens, data and writes: [console-app.md](console-app.md).

## The throughput loop

The daily ranking of what cost the host's capacity, filed as signals: [throughput-loop.md](throughput-loop.md).

## Not built

- **The 30-minute forward** (NL5): an unsolved alert reaching the owner. The server reads none of the old core's `FACTORY_ALERT_*` settings.
- **Client work in other repos:** Argo's factory pages leaving for the Console; Iris rendering an artifact inside it.
