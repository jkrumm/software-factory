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
config/       roles.json (tier and effort per role), team.json (the team's wake cap, its weekly budgets and day allowances and the context bound of a member's session), infra.json (host to repo), throughput.json (the counting epoch), products.json (the products the board groups repos into)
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
    planning/      projects, plans, the chain, queue order; the steward's stall rules, settling, the edge sweep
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
  with a doubling delay. Boot gives back every claim still held on an effect, a watch, a Decision step or a page: one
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
- **The filer.** `filed`, `noted`, `amended` and `cancelled` may carry `filer` (`packages/contract/src/filer.ts`): the session and the working directory's base name, sent by the CLI in one header (`x-factory-filer`). It is kept for the owner's Issue verbs, his Replan filing and ask, and a Replan's cancels (not the factory's own edge notes); a missing header is no filer. A hand-written verb sends none. `issue show` prints it, never to the read token; `issue list --filer-session <id>` lists a session's Issues, closed ones included.
- **The owner's pause.** `factory issue pause <id> --reason "..." [--until <iso>]` records `paused`: a working Issue
  waits as `paused` and its lead hears it once; a stall or `timer` wait is replaced by it silently; a second pause
  updates in place; other waits, an unstarted Issue, a watch and a closed Issue refuse. It is no stall (the steward
  and the Judge never see it), a lead's `block`, `defer`, `ask`, `ship` and `close` are refused with the pause named,
  and the repo claim is free. It ends with `woken` from the owner or orchestrator (`factory issue note <id> "..."
  --wake`) or once `until` has passed (the planning pass); the steward's wake is refused.
- **A watch holds no place.** A repo's `leads: N` and a lane's cap count leads that build: the claim of an Issue in `watching`
  stays (memory, load, disk, account and lead-aim counts read it while its session runs) but admission skips it
  (`buildingClaims`, `app/capacity-admit.ts`). A failed watch or a note that gives the lead work counts it again at once; it
  resumes with no wait, and no new lead is admitted until the repo is back within its limit (NL93).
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
- **Incidents**: alerts on one host or dependency inside `FACTORY_INCIDENT_WINDOW_MIN` join one incident and one Issue while one is still down. A down that files its own Issue while another Issue of its repo is in its watch regresses that Issue (`regressWatched`); a held down or a join regresses nothing. A red check of the default branch (the `checks` source) is a watched Issue's only when the failing run's head is a commit that Issue's accepted ships name or landed (`landedShas`), on a repeat too: another land's red regresses nothing here. A down whose own `window.end` is at or before that Issue's ship regresses nothing either (`alertEndedBy`), as a repeat on the watched Issue too: it never saw the change. A down filed from the unrouted record keeps no payload, so no window, and still regresses.
- **Quiet** (`domains/intake/quiet.ts`, no model): an alert whose Issue closed without a ship keeps its subject quiet for 24 h from the
  close; firings in that time wait for the day's end, and an `up` ends the quiet. Three Issues with no ship in seven days make the next
  one `Fix or retune the alert: <subject>` in the project the last closing note names. No source sends a severity.
- **Evidence** (`domains/intake/evidence.ts`): a `down` Issue starts with `history` (the subject's last ten `down` and `up` events and its
  firings in 24 h and 7 d), `before` (its last three Issues: outcome, shipped, 300 characters of the closing reason) and, for a log
  alert, `look` (the `agw hdx query` commands and the window's error spans). All from the factory's own record; no outside service.
- **Amend or new.** A loop finding is matched by its key alone (`findingKeyOf`): an open Issue of that key takes it as a note; one closed
  within its repeat window (24 h, or `LoopFinding.repeatWindowMs`) counts a repeat; else it files anew. Other signals that clearly overlap an
  open Issue's title amend it. One that states its own `acceptance:` and matches an Issue whose lead has started
  (`attempt` above 0) files its own Issue `after` that one instead (source `signal`). Otherwise `factory-triage` sees the open and day-recent Issues and answers amend, "already settled", or
  neither. A `down` alert (checks, deploy, Kuma) is shown open Issues only: no closed Issue covers it, so it files anew, its `before` naming
  the subject's earlier Issues, unless an open Issue takes it or the quiet after a close without a change holds it. `POST /signals` waits for it at most `triageWaitMs` (8 s). A retro lead's finding (`--subject`) is a loop finding of loop `retro`: it passes the finder gate before intake and is matched by its key;
  `Drill: <case> failed` joins only an open Issue of its case. An agent's signal that names a CI run (`/actions/runs/<id>` or `run <id>`) an open
  checks Issue carries in an alert's `url` is a note on that Issue, acceptance or not (`coveringRun`), and the workflow is not asked.
- **Follows.** A lead's signal that files a new Issue writes a `follows` edge (source `signal`, actor `lead`) to the lead's Issue and
  takes its plan (`humanIn`); the repo stays the signal's own. One that joins an open Issue writes neither.
- **Grace**: a `down` waits out its door route's grace (10 min unless `factory door route-set --grace-ms`), or a project's heal rule,
  which runs `make restart` in its repo first (`adapters/intake/runbook.ts`). An `up` inside the grace files nothing. A repeat raises the
  subject's count; its lead gets a note at the first repeat, then at most one an hour. A `down` during a watch is a regression at once, unless its own window ended before the ship (Incidents, above).
- **Bot**: an issue by `github-actions[bot]` is trust `machine`; its subject is the repo and the title without dates and run numbers
  (`workflowSubject`), and while it is open each further one adds a note (`botIn`).
- **Quarantine**: an outside signal is held and reaches a lead only when the owner, his orchestrator or the Judge promotes it, fenced as
  data. A later one with a promoted signal's fingerprint notes the open Issue, else is held anew. Dismiss takes a reason of 1 to 500
  characters (`dismissed_by`: `owner`, `orchestrator`, `triage` for an ask the workflow found covered, `screen`, `probe`, or `judge` on rows stored before the two were told apart, which the screen's line lists as unknown). A **probe** (`probe: true`) files nothing and never reaches triage.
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

## Quality

- **Ship** (`app/quality-ship.ts`, `domains/quality/gate.ts`). The lead names the merged commits, or none and the factory finds what the Issue's
  branches landed (`Commits.landed`, by content, never the lead's word). Refusals: no such commits; an owner gate (`checkpoint: gate`) with no Spec;
  a ship while the default branch's CI is still red for the commit it lands at and no later commit has cleared it (`ciStillRed`, NL42); a repeat ship
  after an alert regression that names nothing new while an alert the Issue itself was filed or joined with is still down (`alertStillDown`; a monitor on another Issue holds neither this ship nor its Watch); under deploy mode `make`, a deploying change while
  `make version` names a commit without the landed one (`notDeployed`, NL49). `--repo <name>` reads another repo's landed commits, named with `--commit`
  (`docs/operations.md` "Merging").
- `landedRange` (`base..head` of what the change added to its base branch) is the join from a commit to the ship that brought it; a squash rewrites the
  branch's commits, so `commits` alone is not it.
- **Evidence, never a refusal.** Review is recorded when agw's ledger covers the range, or covers the reviewed range of a review
  `factory land` kept across generated files, migration renames or hand-resolved conflicts (`<issue>.accepted`, re-checked by the server); a commit agw routes to light owes none (NL12, NL23): left uncovered, the ship is `covered` if a standard or deep commit of the range is, else `not_required`.
  Acceptance: one `met:` or `not met:` line per acceptance line, cut at 500 characters; a `met:` line that names a workflow file the ship touched (`.github/workflows/<name>.yml`, by file or stem) and is no static check of it (actionlint, a grep, a pin, a file read, with no word that says it ran) is stored as `not met` with what the runs said (`unproven` lines, `domains/quality/workflows.ts`) unless GitHub lists a successful run of that file for the merged commit or the pull request's head, a line that says the workflow did not run (`no push run of x`, `starts no x job`, `x does not run`) is instead `not met` only when such a run of the named event, not skipped, is on those commits, and runs GitHub cannot list leave the line as stated (NL23); a ship that states none is friction (`unstated_acceptance`) and its answer says so; the same `--call` with lines then fills it in, and a repeat that states other lines than a filled one keeps the stored lines and its answer carries `acceptanceKept`. `--decided` and `--idea` lines are stored on the `shipped` event, which is never rewritten: a repeat of the call that states other ones keeps the stored ones and its answer carries `decidedKept`; `issue show` prints the accepted ship's stored lines (`decided:`, `idea:`; JSON: `shipping[].decided`, `.idea`).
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
  else 5 minutes (Kuma sends none). A new `down` that files its own incident while another Issue of the repo is watched also regresses that Issue, with the alert's text (`regressWatched`), unless the alert's window ended before its ship. The check is never `inherited`: a change that reaches nothing cannot bring a subject back.
- **Unreached reds** (deploy mode `make`): where every accepted ship deploys nothing and holds only inert paths, a still-red target or probe is stored
  `inherited`, not a regression: it reads the live system the change did not reach (`domains/quality/watch.ts`).
- **Inherited reds**: a `make` target that failed the same way before the ship, or in another Issue's regressed watch in the last day, counts green and
  is never retried (one red, one owner). A CI red whose merged commit's first parent was red on the same check is inherited the same way. The watch of a `--repo` ship takes and gives no verify baseline.
- **A cleared CI red** (`Ci.clearedBy`): a later commit containing a red commit that is green, with each failed check passing there, clears it
  (`clearingCommit`). Read first: the commits of the newest 3 successful runs, on the branch, of each workflow that ran a
  failed check (a nightly proves a red however far the branch has moved); then the oldest 20 and the newest 10 later commits.
- **CI of a pull-request repo** (`ship: via: pr`): Verify reads the default branch's CI for the exact merged commit (`mergedSha`). Running or not yet
  visible is looked at again after `FACTORY_VERIFY_RECHECK_MS`; running past an hour is red (queued for a runner only: past four hours); none after 10 min passes with that said. A pass whose CI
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

A lead's wait ends at a checkpoint: a Decision, an Errand (a person's hands), a Spec or Concept (a verdict), or a pull request's review by someone
else. The reasoning is in `docs/guide/where-you-come-in.md`. Paths are under `apps/server/src/` unless shown. The waits are in `domains/work/table.ts`
(`waitHint`); the verbs in `app/checkpoints.ts`, each sub-machine in its `app/checkpoints-*.ts` sibling.

**Decisions** (`domains/checkpoints/decision.ts`)

- A form that breaks a rule is refused with 422 `missing_field` and every violation named; nothing is stored (`readDecisionForm`).
- No model answers a Decision. An ask in `DECISION_CLASSES` (spend, direction, irreversible, people, security) is the owner's. One with no class,
  or a retired one (`own_surface`, `owner_fact`, `look`), is answered `{decision: null, yours: true, say}` and stores nothing (`yoursSay`). A wait over 1440 minutes is read as 1440.
- A lead's recommendation to keep waiting is refused (`refuseNoOpDefault`). With a default a revert undoes, a Decision is in Needs you at once and takes
  the default after its wait (`defaultStep`); with none it pages the owner (`ownerStep`). A lead that built on its default settles it with
  `factory decision take-default` (`takeDefault`).

**Errands** (`domains/errands/`, `app/checkpoints-errands.ts`)

- Need is `secret`, `hands`, `approval` or `place` (`domains/errands/need.ts`). Rules screen first, then `factory-errand`, then the owner: `screenByRule`,
  `screenByNeed` (`errand.ts`); `refuseOffMacbook`, `refuseKeyless`, `refuseBotCheck`, `verbFor` (`triage.ts`); `declinedMatch` (`DECLINE_HOLD_MS`, `app/checkpoints.ts`); `refuseHostClass`, `refuseUndialogable` (`errand.ts`); `refuseMacbookSelf` (`macbook-self.ts`: a MacBook command that
  needs no secret, no physical act and no yes of the owner's is run by the lead over ssh, alias `FACTORY_ASK_HUMAN_HOST`). A refusal stores one `errand_refusals` row. The same need joins the open Errand (`matchKey`). Under other keys and words, two Errands that name the same references (paths, `op://` refs, quoted checks; `sameNeed` in `match.ts`) are one need too: the new one joins the open Errand, or, when the owner marked one done in the last 48 hours (`RECENT_DONE_MS`), is refused as `recently_done` with when and by whom; a command of its own, another need class or two different keys make it a new need, and a raise that states a key is never turned back by the 48 hours. A keyed request waits `KEYED_SETTLE_MS` before the screen reads it, so a correction under the same key replaces it before it reaches the owner.
- `--check` closes the Errand (`runCheck`): exit 1..125 closes `not_needed`, only once the check has exited 0 (`check_needed_at`; the first run is
  right after the raise or request, `firstCheck`); until then that exit, like 127, is `broken` (`checkVerdict`). A check runs on the mini, except a MacBook
  report (`MACBOOK_REPORTS`, `adapters/shell/macbook-check-runner.ts`); an unreachable MacBook is `unrunnable`.
- The desk pass (`app/loops/desk.ts`) pushes MacBook dialogs for `secret` and `hands` only, through the dotfiles' ask-human script. A `place` waits on
  Needs you; an `approval` never goes to the MacBook. A push still pending (`PUSH_PENDING`) sets the Errand's `screen_wait` until the screen comes back
  (`screenBack`). A request of `ask-human` shows its own dialog, so the pass leaves it for 30 minutes (`ASKER_HOLD_MS`).
- A done is checked: a command's report or a delegate's done leaves an Errand open while its check still says needed; the owner's own done (no
  `--run`) closes it and notes the disagreement. A check that is a bare reachability probe (`isReachabilityProbe`) is read the other way: passing
  closes. A command that fails twice ends (`retireFailed`, `MAX_RUN_TRIES`).
  `approve` (`app/checkpoints-approve.ts`) is recorded consent, not a barrier.
- Turn back closes the Errand `turned_back`. The orchestrator's done needs `confirmedBy` and is never for an `approval`.
- A request (`domains/errands/request.ts`, `SCREENED_SOURCES`) expires 7 days after filing without a check; a new one with the same `request_key` supersedes it.
- Recheck (`recheckOpen`, `withdrawalReason`): an Errand or Decision in front of the owner past `FACTORY_CHECKPOINT_RECHECK_MS` (6 h) is looked at again.
  One its Issue moved past is withdrawn, an Errand still waited for goes to the screen with the newer events, a Decision stays with him.

**The team record** (`domains/team/record.ts`, `adapters/postgres/team-store.ts`)

- One append-only table, `factory.team_events`: what members, planning sessions and the owner did and said to each other. Its `key` is unique, so an event sent twice is one row.
- Every figure is a pure fold of the events (`foldTeam`): a member's last line, the referrals nobody answered (only the receiver closes one; past its by-date it stays open, flagged), the pause state, shifts and end states per host-local day, wakes today. Nothing derived is stored. Shifts are not Issue attempts, so they stay out of flow, cycle and the KPIs.
- **The wake queue** (`domains/team/wakes.ts`, `app/team-wakes.ts`, `config/team.json`): a wake is a key and a reason, one event per member and key (`wake_queued`, `wake_folded` while a shift runs, the owner typed within 60 s, or for a burst from midnight to 07:00 host time, `wake_capped` past `wakesPerDay` shifts begun in the host-local day). Every wake is pending until a shift takes it (`shift_started.wakes`), and a shift takes all that are pending, so folded and capped reasons arrive together in the next shift's packet. `next` is null while a shift runs (a lost shift must be closed with a `failed` line), past the cap, while only bursts are pending in those hours (a night of bursts is one shift, and any other wake takes them along), or while the member is paused; a paused or budget-parked member records no wake. No model call.
- **The budgets** (`domains/team/budget.ts`, `read/team-spend.ts`, `config/team.json` `weeklyBudgetUsd`, in list dollars): a member's spend is every usage record of its week (Monday 00:00 host time) whose lane is `team-<member>` or, for its subagents, whose role is `member-<member>`, Fable and API credit left out. At 80 percent one `budget_warned`, at 100 percent one `budget_parked`: a pause with the setter `budget` until the next Monday, so no wake is queued, a running shift is interrupted and the member's token is refused. `team resume` lifts it for the rest of that week. The check runs before each wake (a referral's and the team loop's too), as a shift is opened and in the shift pass (at most every 5 minutes). A member with a day allowance (`dailyBudgetUsd`) is also parked by one `day_parked` a day once the host-local day's spend reaches it, until 07:00 the next morning; the event waits while a shift runs, so none is cut. A release older than `day_parked` cannot read a record that holds one. A usage record that cannot be read parks nobody and `read team` says null.
- `resumed all` lifts the stop of the whole team and every member's own pause; `resumed <member>` lifts only that member's. The store is one port (`domains/team/ports.ts`) with a Postgres adapter; tests use `test/support/team-memory-store.ts`.
- The verbs (`api/team.ts`, `app/team.ts`) are `factory team log|refer|take|decline|note|pause|resume`: collab rows, a member writes and answers only as itself, `resume` and `pause --all` are the owner's and the orchestrator's. A referral also queues one wake (key: the referral, reason `referral`) for its receiver; a paused receiver gets none and the answer says `woke: null`. A referral to `planning` (no member, no session) queues none either: it shows in `next` of `read needs` (two lines, then a count) until the owner or a planning session takes or declines it with `--member planning`, and a second one about the same `about` answers the open one. Past its date it is in the letter's referral line like any other. While a member or the whole team is paused, `auth.ts` answers that member's token 403 `paused` on every route, naming the setter and reason; a record that cannot be read refuses (500), never admits. A planning session on the orchestrator token is written as `planner`.
- The read (`read/team.ts` for the facts, `app/team-read.ts` for the model, `GET /v1/team`, `factory read team`) gives per member its state, last line, shifts and wakes of the host-local day against the cap, list dollars of the day and week, the share of shifts of 7 days that ended `nothing`, open referrals, the acts of 24 hours someone else undid and the figure its charter names (stale waits; release lag and untagged waivers from `factory.basalt_drift`). An act is undone when a person, a lead or another member writes the same field of that Issue again; the factory's loops never undo one. Facts only, never a score.
- **A member's packet** (`GET /v1/packet/:member`, `factory read packet`; `compose-packet.ts`): the Markdown a shift reads, built in code. `read/packet.ts` applies the caps (tokens at 4 characters each; a section over its cap is cut at an entry boundary and says so), `read/packet-queue-manager.ts` holds the thirteen sections and each one's cap, `read/packet-basalt-maintainer.ts` the Basalt Maintainer's nine (6,000 tokens against 7,400: drift, libraries, library Issues, pins, from the drift job's stored runs, and the consumer asks closed and not released from a `git` read of the libraries' repos when the packet is built), `read/packet-team.ts` what both print, `app/team-packet.ts` the record's folds and `app/basalt-packet.ts` the drift job's. The Queue Manager's section 4 is one line per stale-wait group (project, kind, setter) ending in what releases it; section 7 (`read/packet-chain.ts`) the chain read reduced to cycles and one line per set of blockers behind which Issues stood 6 h or more; section 8 is the horizon: in all, the first product to run dry, days per product; section 13 (`read/packet-queued.ts`) the unstarted Issues a newer bump replaces (one a person noted or amended gets no cancel line), likely duplicates, a shelved plan's and those over 10 days old (a `later:` plan is not stored yet, row rm-phase). The Queue Manager's `issue cancel` is refused without `--by` a newer Issue (`app/issue-owner.ts`). A work repo gives ids and counts, no words and not its name; the read token gets 403, since the packet repeats the members' words. `--since` is an earlier shift or an instant, by default the start of the last closed shift.
- **Bump Issues:** the drift job files none for a step an open plan row of the consumer already takes (`domains/basalt/bumps.ts`: a bump verb, the library and a version at the target or past it). A library's own release signal (`agent:<the publishing project>`) cancels its older bump of that repo and package and moves the dependents, started or not (building, in the merge line, on a timer, a decision or an Errand). One stays whose change is merged (shipped, or a recorded merge window from its worktree ended 0), whose landing holds the merge window now (the `<project>.merge.lock` holder runs in its worktree; an unreadable answer also keeps it), that a person noted or amended, or that another source's signal joined (`app/bump-replace.ts`). A consumer takes at most one release bump of a package a day: one filed less than 24 hours after the last bump of that package shipped in the repo starts 24 hours after that ship (`notBefore`), so a newer one that replaces it keeps the start. It starts at once when it, or an open older bump, lists an ask of the consumer the release fixes, or another open Issue waits for an older one (`app/bump-hold.ts`); hand-filed and drift job bumps are not held. The drift job neither amends a bump that waits for the owner nor lets it hold the consumer: the next day's filing is a fresh one with the newest version.

**Specs and Concepts** (`domains/checkpoints/spec-path.ts`, `app/checkpoints-specs.ts`)

- `gate` is the one checkpoint: it owes a Spec only the owner's verdict ends, and `shipIssue` refuses the ship until one exists. `checkpoint: spec` still parses and is read as none (NL64).
- Where a Spec goes is rule alone (NL53, NL65): a lead's Spec is its plan, recorded as settled with no wait (`recordedAsPlan`), a revision
  after Changes included. An owner gate's goes to the owner; a Replan's is settled by the factory unless a row its block names under `plan` is a
  gate, and a block that does not parse is refused at submit (`routeSpecs`). No workflow reads a Spec.
- No verdict within `SPEC_WAIT_HOURS` (24 h, `packages/contract/src/lane.ts`): `recheckReviews` defaults it to `looks_good`, or to `no_longer_applies` when its Issue closed.
- The orchestrator's verdict on a Spec that is no gate is its own; on a gate, a Concept or a Report it relays the owner's (`relayedBy`, `relaysOwner`). His own verdict replaces either.
- A document filed with an Issue (`factory issue new --spec`) is a Report keyed `filed-spec:<issue>`; the brief names it and nothing waits.

**Reports and collections**: a Report never waits, and reaches Needs you only when it asks for comments (`--comments-within`, `artifacts.comments_by`, `read/comment-asks.ts`: counted in `yours`, holds nothing, named in the letter, ended by his read mark or a retire); a collection's page belongs to at most one collection (`409 refused`).

**Open for the owner** (`GET /v1/open-for-you`, `read/open-for-you.ts`, its own plugin `api/read-open-for-you.ts`): the Reports no Issue owns and the collections of them (`addressedToOwner` in the contract, never a lead's evidence), unread first, then those with his comments unanswered, then those changed since he looked; the read token gets a work project's words replaced.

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

**The case file** (`casedAgw`, `app/case-agw.ts`, `read/case-file.ts`). Every request of the five judges carries `case` (`JudgeCase`,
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
| `throughput` | 24 h | `factory-throughput` |
| `basalt-drift` | 1 h | none |
| `telemetry-review` | 24 h | `telemetry-review` |
| `team` | 45 s | none |
| `shifts` | 10 s | none |
| `letter` | 5 min | none |
| `asks` | 15 s | none |
| `pin` | 5 min | none |
| `mark-crops` | 30 s | none |

<!-- loops-table:end -->

The rules each loop applies (what it decides and files), dated work, edges, the finders' gate, the ledger and the judge ledger are in [docs/loops.md](loops.md).

## The team

A team member is a charter, a figure and a refusal list. The server runs the members `FACTORY_TEAM` names (none by default): the `team` loop wakes the Queue Manager, the `basalt-drift` loop the Basalt Maintainer, and the `shifts` loop runs their tabs (`docs/operations.md` "The Queue Manager", "The Basalt Maintainer"). The charter is `team/<member>.md`: the system prompt of the member's tab and the owner's lever, which he edits in planning. It has eight headings, in this order: Mandate, Figure, Wakes on, Shift, Verbs, Refuses, Character, Kill rule. The file's name is the member's name (`MEMBER_NAMES`).

- **A rule held only by the charter is lost at the first compaction.** `scripts/charters.ts` (a step of `make check-quick`, covered by `apps/server/test/team/charters.test.ts`) holds it to the code. It fails on a missing, extra or misplaced heading; on a verb of Verbs that is no command of the CLI or that the member's row in `apps/server/src/api/policy.ts` refuses; on a verb of Refuses that the row allows; and on the word steward naming a member.
- **A bullet names its verb first, in backticks:** `issue cancel`, two words. A refusal the server enforces inside a route the member may call is written with a qualifier (`issue note --wake`) and listed in `NARROWED` with the words of `policy.ts` that carry it. The team's own verbs wait in `NOT_BUILT` until the CLI has them; the entry fails once it has.
- **The charter holds what stays true across shifts.** What changed since the last one is the packet; the verb card is `factory --help`. A charter links to them and never copies them.
- **Steward is the loop's word.** A member is named for what it owns: Queue Manager, Basalt Maintainer.
- **A member's tab** (`app/team-shifts.ts`): one Claude Code session, key `team-<member>`, in the factory checkout's space, started on the member's first wake and never before. Its folder is `<data dir>/members/<member>`, emptied for each fresh session and part of no checkout (a folder with `.git` at or above it is no start), so what its shell writes there harms nothing; a write by absolute path is not blocked. The charter is read from the main checkout by absolute path. Its argv appends the charter to the system prompt (`--append-system-prompt-file`) and refuses `Edit`, `Write` and `NotebookEdit`; its `FACTORY_TOKEN` is the member's derived token, `USAGE_LANE` and `FACTORY_SESSION` its key, its seat the role row `member-<member>`, its account the one a new lead would get. A program without `members` or a missing charter is no start. A shift is `open` (all wakes due, number N) and one line typed: "Shift N. Wake: <reasons>. Packet: <path>." with the `team log` command that closes it, the packet put beside the tab (`hc put`); the core holds it while the owner types. `team log` without a shift closes the running one. The Queue Manager's tab stands; the Basalt Maintainer is a shift member (`SHIFT_MEMBERS`): its tab is closed once its turn has ended, no shift is due and it holds no typed text.
- **Keeping the tab alive** (`domains/team/keep.ts`, `app/team-shifts.ts`, `app/team-hooks.ts`). The member's hooks are `hooked` events of the team record, each start `tab_started`.
  - **Context.** `team log` stores what the session's last model call held (`shift_logged.contextTokens`, read from the transcript its hooks name). A shift that did not fail and left more than `clearAboveTokens` (`config/team.json`) is followed by `/clear` before any next shift (`cleared`), never during one. Never compaction.
  - **Gone or walled.** A terminal that is gone or a bare shell, or a `limit_stop` (its account is marked, and another one picked), starts a fresh session that is sent the running shift again, three times at most. A session is never resumed.
  - **Silent.** No hook event and no screen change for 20 minutes closes the shift `failed`. If its turn never ended it is interrupted and its session replaced; a screen that moves is never cut off.
  - **Paused.** The running shift is interrupted and closed `failed` on the next pass, and nothing is started: whoever runs the pass runs it at least every 30 seconds.

## API, client, CLI

- **Elysia** with zod through Standard Schema and `@elysiajs/openapi`. Who may call a route is the one table in `api/policy.ts`; a route without a row fails
  the tests. A body that does not parse is exit 9.
- **The CLI is generated** from the OpenAPI document (`apps/cli/scripts/generate.ts`) and keeps agw's contract (`docs/operations.md` "The CLI"). Hook, slot,
  lock, land, follow, retro, role and issue schema verbs are hand-written. Retired commands answer with the way to the same thing (`apps/cli/src/retired.ts`).
- **`factory --help` is the caller's index**, from the environment alone (it works with the server down): an agent (`FACTORY_SESSION`) reads its verbs by task, each as an example call;
  `FACTORY_CALLER` names another class of the policy table, else the owner, by noun; a class with no entries reads the owner's. The entries are `packages/contract/src/verb-docs-*.ts`;
  `--help --all` lists every verb and `factory schema --index` one JSON line per verb. A lead's brief prints the same agent index under `# Verbs`
  (`app/leads-start.ts`): nothing is typed there, so a verb a lead should see gets `index: ['agent']` in its entry, and its policy row must let `agent` call it.
- **A stop cuts no work** (`basalt-server/lifecycle` owns the signals, the drain and its deadline; its steps are in `main.ts` and `shutdown.ts`; `kernel/pass-stop.ts`): the drain signal reaches every pass and none starts after it. A pass that is ended throws
  `PassStopped`, which is neither a failure nor a recorded pass, so the next boot runs it. Requests in flight get 5 s; passes keep a 10 s grace inside the 30 s deadline.
- **A restart is waited out** (`packages/client` `sendPatient`, `apps/cli/src/restart-wait.ts`): a closed port is retried for up to 90 s
  (`FACTORY_RESTART_WAIT_MS`), 10 minutes while `data/deploy.lock` names a live pid. A reset or timeout is retried only for a read or a repeatable write
  (`apps/cli/src/ask-again.ts`). `health get` and the hook never wait.
- `scripts/deploy.sh` restarts nothing when the commit is live and healthy, unless the settings file changed since it started (`FACTORY_DEPLOY_FORCE=1` forces), builds the newer commit when master moved
  (`DEPLOY_ROUNDS`) and dry-runs the migrations in a rolled-back transaction (`apps/server/src/migrate-check.ts`) before stopping the old process.
  No gapless handover: `docs/decisions.md` NL31.
- **Callers and tokens.** The bearer token alone decides the caller: `owner` (required), `orchestrator`, `agent` (a lead), `machine` (the door), `signal`
  (Hermes) and `read`; a caller whose token is unset does not exist. The orchestrator has every owner row except five
  (an artifact's annotations with edit and delete, a collection's read mark, the visit mark). On the owner's word it records a verdict, a read mark
  and an Approve as his, relayed by it. `ownerTouch` (`read/kpis.ts`) counts the owner alone, a relayed verdict among his.
- **Reads** (`/v1/*`, `read/`): the Console's data and the change stream (`read/stream.ts`, resumes from an opaque cursor). `GET /v1/since` (`read/since.ts`) is what
  happened since the owner's last visit (the Console no longer shows it); no read moves the `console_visit` marker: only the owner's `POST /v1/since/visit` does (`app/visit.ts`), and `GET /v1/since?from=` reads a fixed window.
- **Health.** `GET /health` answers from memory: a background probe (`read/health-probe.ts`) holds the database facts, so a request never waits for
  Postgres. `ok` is false only for a stopped factory: no leads tick for 20 min (`TICK_DEAD_MS`), no first tick 5 min after a start on a host that is not
  starved, or a database erroring for 5 min, or the dead-man (`judgeIdle`): Issues are ready (the Pulse's own definition; a switch, a date, a chain, and a `window`, `doctor` or `boot` reason do not count) and for 3 h (`IDLE_DEAD_MS`) no lead has started, nothing has shipped and no lead was woken, unless a deploy holds its lock; the probe reads its facts (`read/health-idle.ts`). That is the third of three readings kept apart: a starved host (`starved: …`, ok, never a page), empty supply (nothing ready, no failure; a line in the daily text and to planning, the horizon's track) and the dead-man (ready work and nothing moves, not ok, the one page the owner keeps while away). Else `reason` is `starting`, `deploying`, `starved: …` or `failing: …`. The heartbeat carries `routeP95Ms` over
  the server's own routes (`api/route-timer.ts`; the first 120 s after a start are not timed). `/health` does not show a slow route: a route answer of 2 s or
  more (`SLOW_ANSWER_MS`) is logged as it ends (`slow answer: …` in the server's log, `api.slow_answer` in telemetry), so look there first (the line ends with the caller class of the token, and the request span carries it as `factory.caller`; `GET /v1/issues` and the polled Console screens share concurrent runs and serve a poll's finished answer for 30 s, ended by a person's write; `GET /v1/finders` prices every finder in turn and reuses a finished answer for 2 min, `FINDERS_FRESH_MS`). The reader outside the server is the dev host's Uptime Kuma push monitor, and `GET /v1/machine`, polled by every open Console page, reads load and memory alone (`readMachine`). `GET /v1/machines` (`read/machines.ts`) lists every machine, the mini first: a step host's figures are its probe's, which the read itself asks again (`look`, waiting only when the answer is old), and one not heard from for 10 minutes is off.
- The hook socket is a plain `Bun.serve` unix listener beside the API. Its contract (mode 0600, empty stdout bar the compaction line) is the hook's.

## Perimeter

The API stays loopback. The door is published on the tailnet by dotfiles-private's `tailscale serve` row, the Console
by the mini's dev door on :443 (dotfiles' Caddyfile, NL26); the perimeter is the tailnet ACL by device tag (`tag:mac`,
`tag:phone` and `tag:tablet` to `tag:devhost` on tcp:443; NL25). There is no per-request identity: anything that reaches
the Console reads what the owner reads, plus the owner's seventeen write verbs and never a session start. A write that did
not come through that proxy from another device gets no owner token, so the record says who acted
(`docs/operations.md` "The Console listener"). The door holds only
its own token; the Console proxy never uses the orchestrator's. The Console listener forwards exactly ten answers
(Decisions, artifact verdicts and annotations, Errands done or approved, quarantined signals promoted or dismissed), a
collection's pin and unpin and an account's mode set and clear, guarded against a cross-site page (JSON only bar a
delete, no cross-site fetch metadata, no foreign `origin`, 64 KiB). It starts no session and cancels or reopens no
Issue; promote files one only from a signal already held, dismiss files nothing. `/marks` is the exception: the
listener passes it to the marks listener's handler, where a Send may file one Issue per batch. The artifact frame (`/frame.html`,
`/frame/*`) is served under its own CSP (scripts, no network, sandboxed); the page's `script-src` stays `'self'`.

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
the Capacity page shows beside their details. Each read has a test in `apps/server/test/read-models/` that restates its figures in plain SQL.

The reads: `GET /v1/kpis` (`read/kpis.ts`), `/v1/seats` (`read/seats.ts`), `/v1/capacity-loop` (`read/capacity-loop.ts`), `/v1/retro` (`read/retro.ts`; the read
token gets no transcript path and no words), `/v1/throughput` (`read/throughput.ts`), `/v1/sessions` and `/v1/projects` (`read/project-index.ts`).

- **Queue order** (`orderQueue`, `domains/planning/queue.ts`): the fix of a stopped line and a handed-over landing (built, waits only to land, and owed the repo's place meanwhile), then candidates by effective plan rank
  (`effectiveRanks`, `slate.ts`: the best of the plan's slate rank and of every open Issue that waits on it through `after`
  or `needs`; no ranked active plan is upkeep, after the second plan; a plan behind upkeep gives way to it for
  `YIELD_MS`, 3 h queued, then takes upkeep's rank, so age decides between them), `prio`, the project's priority (`factory queue
  prio`; owed leads never enter the order), then by number. Inside one rank, project and `prio`, an Issue a loop's finding filed (`loop` on its `filed` event) stands behind
  for `LOOP_BEHIND_MS` unless it is a bug or incident, then by size, aged one size per `AGEING_STEP_MS`, then the lower Issue number. Blockers and `prio` are
  never changed by a loop. `PUT /queue/prio` is owner only and not on the Console's `WRITES` list.
- **Edges come back out** when both Issues shipped with no shared path, or the blocker waited on the owner past `OWNER_WAIT_MS`
  (`domains/planning/edge-need.ts`), swept by the planning pass (`sweepInferredEdges`, `app/planning-pass.ts`); an edge stored with `inferred_by` `queue: …` is swept the same way. A kind of edge stops on the measure `readEdgeNeed` (`EDGE_STOP_MIN`, `EDGE_STOP_SHARE`, `kernel/edge-need.ts`); a shared
  file is a proxy for need. Each sweep removal is kept in `factory.queue_edge_removals`. Edge changes also append to
  `factory.edge_events` in the transaction that changes `factory.planning_edges`. The queue still reads the table. An edge has a kind: `after` is released by any close, `needs` only by a close that shipped (`done`, `healed`, cancelled shipped elsewhere) and otherwise breaks (`held_at`, a `broken` event with the outcome and the blocker's reason; the dependent stays queued with a `broken:` reason until a person mends it), `follows` and `supersedes` never hold, and `days` holds a release until that many days after the close. Edges stored before the kinds are `after` edges. An `after` edge released by a close that did not ship notes the blocker's outcome on the dependent (`noteUnshippedBlockers`); a lead whose wait ends with that release hears it with its wake, and one still waiting on something else holds the note, so an early wake does not lose it. The history reader refuses a mismatch, such as a write by a release that predates the ledger
  after rollback. `ready_since` is an admission measurement, not an edge event. By hand, `issue link|unlink|supersede` and
  `issue cancel --by` change edges of any kind (`app/planning-chain.ts`). Two more mend a chain whose blocker is gone,
  both the owner's: `issue refile` files a dropped or cancelled Issue again (facts, kind, seat, priority, open edges, plan
  row) and moves the `needs` edges to the new one (`app/issue-refile.ts`); `issue cancel --cascade` cancels everything that
  needs it, transitively, that no lead has started.
- **Plan tables** (`migrations/*_plan_tables.sql`, expand only): `factory.plans`, `plan_events` (append-only; a plan's rank and status are its fold, never
  columns; `plans.later` is the plan.md's `later:` block as parsed, null when it has none), `plan_rows` (one row per file, a broken file holds only its own `parse_error`; GIN on `paths`) and `planning_gates` (`default_answer` and `due`
  from the start), plus a nullable `plan` on `planning_filed_rows` and on `issues`, where it is the fold of the `filed` event's `plan`.
  The project sync writes `plans` and `plan_rows` from `docs/plan/` of the default branch (`domains/planning/folder.ts`): the folder is listed each
  time and a file is read only when the blob stored for its path differs. A broken file keeps the last good copy under the new blob with a `parse_error`
  (`plans.parse_error` for a `plan.md`) and is read again at each sync, so a newer release can take it, a deleted open row file stays with `open` false (a deleted done one is removed), and a key that is also in `docs/plan.yaml` is the project's plan
  error. The planning pass, the plan views, `read chain` and `read project-index` read these rows beside `planning_projects.plan` as legacy rows (`servedFolderRows`, `packages/contract/src/plan-folder.ts`), and `planning_projects.plan` stays until the contract migration.
  The same sync keeps `factory.initiatives`, one row per `docs/roadmap/<slug>.md` of a project (`domains/planning/initiatives.ts`, id
  `<project>/<slug>`): a broken file keeps its last fields under a `parse_error`, a deleted one is removed. Nothing reads it yet.
- **The slate** (`domains/planning/slate.ts`, `app/planning-slate.ts`): `factory plan rank|pause|resume|close <project>/<plan> --reason`
  (owner and orchestrator; `factory plan shelve` is no slate verb: it writes `plan.md`'s `later` block offline) appends to `plan_events` under the capacity lock, nothing when the plan stands so already; status and
  rank are the fold. A queued Issue of a paused, shelved or later plan is no candidate (reasons `plan_paused`, `plan_shelved`, `plan_later`) and a
  held incident stops no line. `close` is final and cancels, as the factory, the plan's open Issues no lead has had. Later, shelved and
  closed plans have no rank number. Status `later` is no event: `kernel/plan-later.ts` derives it from `plans.later` on every look
  (loaded by `app/plan-later.ts` for the use cases and `read/plan-later.ts` for the reads), and the planning pass files no row of
  such a plan and ends its pause with one `resumed` event (`docs/plan.md` "A later plan"). An Issue's plan is the one it was filed into, else its filed row's folder.
- **Gates** (`domains/planning/gates.ts`, `app/planning-gates.ts`): a wait on something outside the chain, kinds `date`, `release`, `owner`, `pr` (closed list, no gate holds a command). The planning pass reads the open gates of open Issues, calls each kind's `GatePort` with no transaction open (a `date` every pass, any other kind every 15 minutes), then records `checked_at` and `passed_at` in a new transaction that reads the gates again, so a replay passes a gate once; a port that fails is an entry in `errors` and leaves the gate closed. All four kinds are wired; a kind with no port is never checked. An `owner` gate is a question on an Issue (`ref`), with an optional `default_answer` and its date (`due`): its port is the clock, so with a default and a past date the pass takes it once (`defaulted_at`, `answered_by` factory, a note for the lead), and without one it never passes by itself. `factory gate answer <gate-id>` (`answerGate`, owner and orchestrator, recorded under the caller's own actor) passes it; the owner may replace a default or the orchestrator's answer, the orchestrator a default only. `read needs` lists the open ones oldest first (kind `gate`, with what each holds) and the defaults taken on open Issues (`defaulted`); `issue show` lists an Issue's. No verb or plan row writes one yet. A `release` gate is `<package>@<range>`: the npm registry's public metadata (`adapters/npm/registry.ts`, 10 s, one read per package per pass) must list a version in the range that is 7 days old, and 14 days from the first release of its major; the owner's own packages (`minimumReleaseAgeExcludes` of `bunfig.toml`) skip both, and a range that cannot be read never passes. An Issue with an open gate is no candidate: the queue reason `gate` names the kind, the reference and the next check. A lead's `issue defer --after <ids> --gate release:<pkg>@<range>|pr:<url>` writes its waits here and in the edges, in the defer's own transaction (`recordDeferral`, `app/planning-chain.ts`; the steward's claim defer too): an `after` edge per Issue (source `defer`) and a gate per subject; a released edge and a stored gate are opened again, an open edge somebody stated stays theirs. Once a wait ends without them, the pass takes its own open edges and gates back. The pass wakes the lead once every one of those edges is released (or removed by a person) and every gate has passed, with each outcome in the wake text (`planning_gates.outcome`).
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
the mini's dev door (`docs/operations.md` "The Console listener"). It is read-only apart from the seventeen
verbs and the toolbar's `/marks` (Perimeter) and can never spawn a session. The screens are those of `apps/console/src/lib/screens.ts` plus the
pages an Issue, a project, an artifact and a collection each have; `/checkpoints/<id>`, the link of the owner's pages,
lands on its item. `apps/console/README.md` describes each screen and `apps/console/DESIGN.md` is the design bar.

The flow trend (`GET /v1/flow/trend`, `read/flow-trend.ts`) counts running, not started, in work (running and the waits),
waiting (the waits alone), with a lead (running and checking: the Pulse's Running) and checking per bucket, with the peak and the time-weighted average, from the applied events' `to_state` intervals, never
from samples: 24 hours by the hour, 7 days by the hour (default), 30 days by the day, on UTC buckets.

The Pulse (`GET /v1/pulse`, `read/pulse.ts`) answers in one read whether work flows, what runs and waits, what limits it and how long the queued work lasts. Its `headline` is the factory in one sentence ("133 shipped in 24 h, 11 of them planned · 3 things wait on you · 35 Issues held behind your 4 items · work for 14 h, then idle · nothing queued for Iris"), built only in `read/headline.ts` (the ship split of 24 hours, `countYours`, the runway's held-behind counts and hours in all, and the horizon's products with a plan, no supply and no drain) so the CLI, the screen and the daily letter cannot disagree. Every open Issue is in exactly one of four states: running (a lead has it, the watch included), waiting (a lead has it, on a timer, another Issue, someone outside or a reviewer), ready (not started, only capacity keeps it) or held (not started on purpose: a drain, a date, a gate, a chain, a paused or shelved plan). The likely limit is the queue reason that holds the most ready Issues, with its figures and the resources that are not the limit; a held Issue is never a limit. A hold names its setter, since when and what ends it, and is no exception however old: the exceptions are stalled leads and projects red in production. The read is stale after 5 minutes without a host reading, or when the queue reasons were not read.

The roadmap (`GET /v1/roadmap`, `read/roadmap.ts`, its own plugin `api/read-roadmap.ts`) is one row per product, the products of `config/products.json` (and the private overlay `~/.config/factory/products.json`, read after it) or a lone project, in the owner's Herdr groups. A plan row counts under the product its plan builds (the first stored `about` project that is no work repo, else the plan's own project), `read horizon`, `plan list` and `plan stats` group plans the same way, and pruned rows and the home project stay with the plan's project. Each plan row is counted once in a strip: done (shipped, pruned rows added in the plan's label), in work, ready, waiting on the factory or a clock, on you (its Issue waits on a person), or held (a hold on purpose, or a row held by `after_needs`); a row whose Issue closed without shipping is in none. The horizon is `read/horizon.ts`'s (below) and the health is `healthOf`. Each product names its root (`read/roadmap-roots.ts`): of the chain's heads and the owner's drain, the one the most of its rows and open Issues wait behind, with who ends it (`rootKindOf` over `REASONS`) and one line of words built in code; rows behind a root that ends with the owner count as on you. Its next row is the first ready Issue of a plan row in queue order, else the first row due to be filed. `toPlan` lists, each with the figure that says why and a line to run: `runsDry` and `noPlan` (no open row) with the planning line (`PLAN_COMMAND` and the first open repo of the product, since `/plan` takes a project); `later` (no open row but a later plan, its own unfiled rows aside, so neither `noPlan` nor `runsDry`; the earliest window, else the first name) with `factory plan promote`; and `window`, one per later plan whose window month began at most 7 days ago, in place of the `later` entry of that plan. Needs you takes no `later` entry and at most two `window` lines as planning lines, fewer where they would leave no room for an act of his; the Queue Manager packet names a later plan instead of "no plan". A product with no open row is folded into one entry per group. The plans come through `app/roadmap-plans.ts`, the one seam the plan-storage change re-points; a work repo is never on the answer.

The ship split over a chosen window (`GET /v1/ship-split?days=1..31`, default 7, `readShipSplit` of `read/ship-split.ts`) answers `ShipSplitModel`: per project that is no work repo, the planned and upkeep-by-class ships and each UTC day of the window. It is a view read (`read.ship-split` in `VIEW_READS`), so a view can ask for 14 days where the roadmap row holds a fixed 7.

`GET /v1/plan-roadmap` (`factory read plan-roadmap`, `read/plan-roadmap.ts`) says what each plan builds, which product it belongs to and which phase it is in, counting build rows only. Each plan with an open row, including one only waiting on dates but no later plan, gets an entry (later plans are in `later`, and `initiatives` lists each initiative's plans with their phase; an entry and a later plan name their `initiative`) with `name`, `outcome` from `plan.md`, `about` (the projects it builds, else its own; work projects excluded) and `unknownAbout` (names no project has). The first `about` project in `config/products.json` sets the product. Read rows (naming `measures` or from the `read` template) stay out of `built` / `buildTotal`; open ones appear in `measures` with figure and date. The first fitting `phase` wins: `paused` (plan paused or shelved, or every project it builds, or the whole queue, drained), `proving` (no open build row; `proofDate` is the latest `measures` date), else `building`. `folded` remains in the response, empty.

The horizon (`read/horizon.ts`; `GET /v1/horizon`, `factory read horizon`; also in the Pulse, the roadmap and its fleet figure, and section 8 of the Queue Manager's packet) is the days of planned supply per product and in all: the plans' ready and work-blocked Issues (root class `work` of `read ready`) over every Issue the product shipped a day in the last 7 days (one in the window when none), floored by the longest remaining chain, each Issue at the median working time of its seat tier (`horizonOf`). A date wait adds nothing to the chain, and an Issue behind a day wait (`after_days`) is no supply (`readStanding`). It promises no date. `factory plan list [--product]` (`GET /v1/plans`) is the slate as a table: one line per plan in rank order with its status, days, ready, blocked by root class, held and the lead dollars of its Issues over `appetite.usd`, reported only; a project's `docs/plan.yaml` counts as the plan `<project>/plan.yaml`. A work repo is on neither. A later plan is listed with status `later` and no rank. `factory plan context <repo>` lists the repo's later plans (its own and those whose `about` names it) with the initiatives that name them; their rows are listed as rows and give no duplicate-chain hint.

The runway (`read/runway.ts`; `GET /v1/runway`, `factory read runway`) is how long the filed work lasts, per project and in all. It counts every open Issue that is running, ready or behind other work alone (planned or not), each at the median working minutes of its seat tier over 7 days (the project's own Issues, else all projects'), over the minutes Issues stood in `working` a day in the last 7 and the last 14 days: a range, with the UTC weekday each pace runs dry on. Date waits, waits on the owner and his own pauses (`switch`) are counted nowhere and listed under `later` with their dates and the root that holds each (`by`; `behindYou` counts the owner's); unfiled rows are no work either, and one whose day wait has not started has no date to list. Beside it: leads running, Issues ready and blocked, and Issues shipped per UTC day over 14 days. A work repo is not on it, but for what shipped in all (`all.shipped`, `shipped24h`), which counts as the headline does. The Console's Pulse draws it out of `GET /v1/pulse`'s `runway`, the same answer whose headline says its figure in all: a poll may be served a kept pulse, and two reads would disagree on one screen.

`factory plan stats <plan | product> [--days n]` (`read/plan-stats.ts`; `GET /v1/plans/:name/stats`) is one plan's or product's figures from tables, never files: a row is a stored plan row or one the factory filed (`planning_filed_rows`), each in one class, so a filed row pruned from its file still counts.

What was done in a fixed window (`GET /v1/done?from=&to=`, `read/done.ts`, its own plugin `api/read-done.ts`) begins at 07:00 yesterday on the host's clock unless the caller names it, ends at now unless it names that, and echoes both. It reads and moves no visit marker, so a tablet, the CLI and a letter get the same answer. Shipped is the ship split's one rule (`shipClassOf`): each Issue closed done or healed counts once, as a plan row's line (product, project, row key, title, Issue, time) or in one upkeep class; dropped and failed are counted apart. The read token gets a work repo's lines without titles.

A view opens through `GET /v1/artifacts/:id/view` (`read.artifact-view`; `read/view-resolve.ts`, its own plugin `api/read-views.ts`): the latest revision of an artifact of the format view is checked as a `ViewSpec`, and each binding runs through the app's own handler of its read, with the caller's own bearer token, so the policy row and the read token's redaction of that read stay. The path is taken from the answer and each binding answers `ok`, `no_such_path` or `read_failed`; a block with a binding that is not `ok` degrades to a plain table of what resolved, never to a figure nobody read. A read that several bindings share runs once, and the same artifact revision for the same caller is served from one reading for 60 seconds. The artifact is as visible to the read token as `GET /v1/artifacts/:id` makes it. The factory's own views are the files of `config/views`, one artifact each: `make verify` files a missing one and revises the same artifact when its file changed (`scripts/file-views.ts`).

## The throughput loop

The loop (`app/loops/throughput.ts`, `domains/improve/throughput.ts`, `read/throughput-loop.ts`) ranks once a day, with no model, what cost the host's
capacity most over the last 7 days, in minutes, and files the largest cost per project as a signal. It files nothing against the owner's settings
(`leads:`, a lane's cap, the switch, a priority; NL57). The candidates:

- `failed_run_minutes`: slot-minutes of failed `factory slot run` steps. `slot_minutes_per_issue`: slot-minutes per `done` Issue, 25 % above the median of the 14 days before; a figure that prints as the median files nothing.
  A step counts only once its repo recorded that step name on 3 days of the baseline; a repo that records `check-fast` (a whole fast check in one slot,
  what `budgets.fast` measures) takes its median over only the days that recorded one. The ledger's after counts what its before counted.
- `step_peak_mib`: a step tier whose p90 peak is over the project's `budgets.peak` (2 GiB when unset); runs on a maintenance branch (neither `master`/`main` nor a `factory/` branch) are left out; a step other than a `fast` or `full` check counts only once its runs (by name) come from two sessions (a lead's `factory/<issue>-<attempt>` branch is its Issue's one session). The `budgets.peak` breach counts the same steps (two sessions within 7 days) and names the peaking run's step, host, branch, commit and time; `read throughput`'s `slot.peakStep` names the one behind `slot.peakMib`, which counts every step.
- `process_growth_mib`: a process whose footprint grew 1 GiB or more between its first and last notable minute (`isKernelTask`, `isFileEventsDaemon`, `isTransientScanner` and
  `SHARED_MEMORY_PROGRAMS` are left out, so `fseventsd` is no finding; so are the owner's own apps, class `owner`).
- `queued_minutes`: the minutes queued Issues waited, for the binding reasons `memory` and `account` (`WAIT_SUBJECTS`). A `claim` or `lane` wait is a cap the
  owner set and is not ranked; a wait behind an `after` edge, a stopped line, a Spec, a drain, the boot grace or the load is not ranked either.
- `tenant_class_mib` and `tenant_growth_mib`: launchd jobs and VMs from `host_class_hours`, filed on `DEFAULT_TENANT_PROJECT` against
  `DEFAULT_TENANT_BUDGET_MIB`, and a tenant 1 GiB above its own 14-day median. A VM with a median above 0 is never a growth finding (`isVmTenant`).

- `kept_home_minutes`: the minutes mini runs queued (`step_costs.wait_ms`) for a stored reason that can be removed (`not_recognised`, `held_after_red`,
  `not_admitted` of `miniCause`; a step that needs the mini is none). `REMOVALS` names who removes each reason and its entry in `docs/ci-patterns.md`:
  a repo's are filed on its project, those only the factory's code can remove, of every project, on the factory.

`failed_run_minutes`, `step_peak_mib` and `kept_home_minutes` count single runs. After a fix shipped (`lastFixes`; for a step peak also the Issue of a
`budgets.peak` breach) only the runs since then count, in the ranking and in every list of the review's packet, and a step tier needs 3
(`countedSince`). A cost under 30 minutes is not a finding, nor one the newest 3 days already left behind; at most 5 a pass (`kernel/signal-budget.ts`);
a project holds one open improvement. The signal carries the measured before, a target (half a time figure; the median for the per-Issue ratio; the
peak budget for a step), and the query that reads it again.

**The ledger.** A filing is `open`, then `shipped` or `dropped`. `READ_AFTER_DAYS.throughput` (3) days after the ship the loop reads the figure again (`figureOf`): `moved` when it fell by
10 % of the before, else `flat` or `worse`, `unmeasured` when the window is empty. A moved finding leaves the ranking until the window has left the days
before its ship; one that did not is ranked again at once, naming the earlier attempt (`reopens`).

**The Throughput Engineer's review** (`throughputReview`, `domains/improve/throughput-review.ts`). After each nightly pass, and once after a start that follows a
deploy which changed the lead brief, a program or a hook (`ROLLOUT_PATHS`; the paths come from the git history of the factory's checkout up to `FACTORY_VERSION`),
the loop builds a packet in code (the ranking, the failed runs, the step peaks over their budget, the improvements the ledger read lately and the deploys since the last
answer) and asks `agw factory-throughput` (`WORKFLOWS.throughputReview`) for at most five items. A call is claimed in `loop_calls` (loop `throughput-review`, subject
`nightly:<day>` or `rollout:<commit>`), so a replay asks nothing twice, and at most 12 a day. Each item goes through the finder gate and intake like the pass's own improvements and
is written to the ledger with its figure and direction (a figure is one of the packet, so the ledger can read it again 3 days after the ship). A `file` or `next-lever` item
waits while its subject has a finding open; a `revert-ask` or `mute-finder` files an Issue to the repo it names and nothing is reverted or muted. An `owner-report` is not filed.
The cost cap of one call cannot be sent: the CLI reads the packet from stdin only, and agw's `maxCostUsd` is a top-level property of a run's input.

**A binding cap** (NL57; `read/retro-settings.ts`): the weekly retro lists every cap below the default that held an Issue queued. Its lead
writes them under "Owner's settings" in the Report and files no signal that changes `leads:`, a lane's cap, the switch or a priority.

**The merge window** (`read/merge-windows.ts`): a repo lands one pull request at a time through `factory merge-lock`. The project page's Setup tab shows what the
last 7 days measured: windows, merges, the median hold, and the median and p90 wait. No rate of what a repo could merge is derived from them (NL59).

`budgets:` in `project.yaml` (`budgetsOf`) make a breach a signal the day it happens, through `selfwatch`; `peak` is also the ranking's step target.

## Not built

- **The 30-minute forward** (NL5): an unsolved alert reaching the owner. The server reads none of the old core's `FACTORY_ALERT_*` settings.
- **A per-request identity on the Console listener:** accepted (NL25). The tailnet ACL is the perimeter; see Perimeter.
- **Client work in other repos:** Argo's factory pages leaving for the Console; Iris rendering an artifact inside it.
- **A lead on another agent program** (examined 2026-11-22; the owner deferred it, and OpenCode has since landed as a second profile, reached by a filed seat on an open row, and, for an open project's Issue with no filed seat (and a filed `strong` seat), on the open row of its rung (`open-light` by the light rule, `open-lead`, `open-strong`) while the metered key's 30-day spend is under 400 dollars, fewer than two OpenCode leads run, that rung's open seat is not shown worse than its Claude row and, under `FACTORY_OPEN_WHEN=claude-short`, every Claude account is closed on its weekly window). The figures below are the examination's. The three subscriptions did about 9,270
  dollars of work at API prices in 7 days (leads 7,020). The free metered budget is about 300 dollars a month, which buys under 100 lead-row Issues at
  Sonnet prices, or an estimated 400 to 600 on the cheaper GPT tiers (third-party ratios, not measured on leads). The gateway serves those GPT tiers on
  its OpenAI side only, and the Claude credit pools refuse Claude-Code-shaped requests, so either source needs another program. The server's start,
  resume, account environment and screen reader sit behind one profile each (`apps/server/src/adapters/programs/claude-code.ts`, `opencode.ts`); Claude Code is still
  assumed by the hook events (`apps/cli/src/hook.ts`, which the OpenCode plugin feeds with the same payloads), the transcript parsers and `packages/accounts`; outside this repo, the guard hooks (one of seven shell guards runs under OpenCode)
  and `rd`. It would reopen with a metered budget several times larger, or a need to run without the one vendor.
