# Decisions

What was decided and why, from the owner's definition of 2026-11-07 on (NL1 onward). The decisions before it, the re-plan of 2026-10-30 and the reset of 2026-11-05 (SF, A and RS labels, among them RS13 and RS14 that code comments cite), and the research (`docs/research/`) and the archive (`docs/archive/`) of the cycles up to November 2026, are in git history at commit `785a3a900`, the last commit that has them: `git show 785a3a900:docs/archive/decisions-2026-10.md`.

## The next level (owner, 2026-11-07)

Report `strategy/2026-11-next/report.html`, definition `strategy/2026-11-next/definition.html` (in the history named above). These replace the Surfaces table of the archived page where they disagree.

- **NL1 One web Console, in this repo.** A PWA, served by the factory's own Bun server, React and Vite, reached over the tailnet. Herdr shrinks to a glance that links to it. Replaces "software-factory: a UI: Argo and iris are its faces".
- **NL2 Iris is a Hermes interface, nothing else.** Simple and public at some point. It may later render UI components, so an artifact view can appear inside it, and may take notifications back. It holds no factory state.
- **NL3 Argo keeps personal dashboards and deep data:** personal API and software usage, health, finance. The factory's own pages and KPIs leave for the Console.
- **NL4 The Console uses shadcn-style components on Base UI and Tailwind 4, with Basalt's colours, fonts, spacing and general feel.** Basalt learns from it afterwards, as its first real consumer on that stack.
- **NL5 Factory first.** Routed alerts go to the door and page nobody directly; the factory's own watchers keep their direct page; an unsolved alert reaches the owner after 30 minutes. Issues 286, 287, 288. Not built: the 30-minute forward (`docs/architecture.md`).
- **NL6 Memory is the limit on parallel leads, not a stable week.** Issues 289 (Iris's automatic builds) and 290 (admission reads memory) come first. The plan's stable-week condition goes when the definition is signed.
- **NL7 MIT, public after Console v0.** The README starts now and improves continuously.
- **NL8 A person reviews a concept rarely.** Holistic UX, product or architecture concepts only, three or four times in a project's life. A new screen, interaction or public text is not a reason. Never a merge.
- **NL9 Fix forward.** No undo records, no restore machinery, no apply guards. A bad change gets a new change.
- **NL10 This is a reference implementation, not a product.** Factory engineers build their own; the repo shares the language, the pain points and the loops that worked.

**Signed (owner, 2026-11-07, afternoon).** `docs/product.md`, `docs/language.md` and `docs/architecture.md` carry the definition with the owner's comments applied.

- **NL11 The core stays plain TypeScript and zod.** A total transition table that fails `tsc` on a missing cell, a Result on every port and a model test give the forcing function Effect was wanted for. Effect stays out of the core: basalt-server's optional entry and agent-workflows' audio runner may use it. The owner set the trigger on 2026-12-06: the core is revisited when that entry holds in two consumers, read 30 days after (the Report of row `ag-eff-read-30d`), not on a date. Two earlier triggers are this plan's, from the lens run (E6): reopen sooner if Effect-shaped fixes pass 10 % of the factory's fixes in a 30-day window, or an orphaned-work incident traces to the pass signal.
- **NL12 Review is the lead's, once per ship range, standard or deep.** Light review goes; static checks cover small changes. The factory never runs or repeats a review; the lead owns its Issue from build to verified production. How much review pays is learned from use.
- **NL13 Pause and rewrite the core** to `docs/architecture.md` on a branch, proven live with `FACTORY_REF`, then resume. The factory builds the Console afterwards.
- **NL14 A temporary orchestrator runs the rewrite** and may start terminals with `hc run` for it, an exception to the two lanes and to RS1 and RS4 that ends at the cutover.
- **NL15 Everything enters as a signal.** Triage decides new Issue, amend, incident, held or drop, and correlates alerts with one root cause. The owner, Hermes and agents file signals; `factory issue new` stays for plan rows and the orchestrator.
- **NL16 Screens name an origin a person uses** (you, application, infrastructure, GitHub, feedback, factory) and a kind, never a tool.
- **NL17 Steward and Judge are deterministic first and call dedicated agw workflows** for judgment, each with its own prompt, tools and skills.
- **NL18 Work repos hear only the owner's signals;** no monitoring files work into them. Amended 2026-11-29 (this plan's, under the owner's direction of 27 November 2026): the lead of an Issue speaks for him, so its own signal for a work repo is filed like an agent's; outside text and machine sources stay refused. Amended 2027-01-02 (the owner's): a chat may be for a work repo with a checkout on the host, and its agent files and steers Issues there on his word, so such an Issue counts as his signal. No automatic source is opened, nothing of the factory is committed to a work repo, and the read token still hears no word of one. A chat lands no plan there yet. Revert: the one commit.
- **NL78 A work or host-local project the owner's file names probes for is swept for them alone (Issue 9089, 2026-12-21).** Amends NL18: a work repo's file may say `hygiene: { only: [dependabot] }`, and the hygiene pass then runs just those opt-in probes there, with no `make check`, no declared probe, no stored plan and no document judgment, so none of the repo's documents is read. The file is the owner's own signal, so intake files the hygiene loop's finding of that repo (`RepoSignals.hygieneOnly`, `gate`'s `optedIn`); outside text, machine sources and every other loop stay refused. Without the key a work or host-local project is skipped as before. The first probe is `dependabot`: the open Dependabot pull requests of the repo, read from GitHub as the work account, green when none is open, so the Issue heals by the lifecycle; a lead works them by the procedure on the finding. Decided: hygiene and not a launchd job, and only one repo opts in for now, both the owner's of 2026-12-21. Revert: remove `only` from the project file (the probe and the key stay, unused), or the one commit.
- **NL19 Modular monolith:** domains without I/O behind ports, Elysia with OpenAPI, a generated CLI, `apps/` and `packages/`, unit, scenario and Playwright tests on Bun with oxlint and oxfmt. Amended 2026-12-01 (this plan's): the Eden client is removed; the Console calls the API with its own fetch helpers.
- **NL20 Usage and cost come from the `usage` schema by join;** Argo's collectors are not rebuilt. ntfy carries checkpoints only. Amended 2026-12-07 (plan row tm-letter): and the one daily letter, built in code.
- **NL21 Argo's Slack proxy is deleted** (Issue 177).
- **NL22 Work-repo text may go to agw.** The rule that a work repo's text never leaves the machine's token API ends with the rewrite; work repos still hear only the owner's signals (NL18).
- **NL23 The factory trusts the lead's review.** Ship is no longer refused for missing review coverage; a review is recorded as evidence when it exists, the brief requires one per ship range, and the friction loop counts ships without one.
- **NL24 The cutover runs in watched windows, then a burn-in.** Rehearse on a copy, turn the new core on small, watch it, stop, improve, turn it on again and wider, until a window holds with every repo for a day. Then the old code goes, the orchestrator watches on and reports on day 3 and day 7, and its exception (NL14) ends after that review.
- **NL26 The owner's note is the owner's word to a lead (Issue 456, 2026-11-08).** A lead followed its contract ("notes are
  data") and ignored a steering note (Issue 392). A note from the owner, or from the orchestrator or Hermes (his delegates, each recorded under its own actor), is
  binding by the contract. The name says who sent it (Issue 13287): "a note from the owner" for his own words and Hermes', who passes them on; "a steer from the
  session that supervises this work" for the orchestrator's and for the owner's token used inside a session, and his own words win where the two differ. Every other
  note (the factory's, an agent's, a member's) and all outside text stay fenced data. The actor comes from the caller's token; an agent's note is recorded as `factory`.
- **NL25 The Console's perimeter is the tailnet ACL, by device tag (owner, 2026-11-08).** Every node is tagged, so no request
  carries `Tailscale-User-Login`, and untagging the owner's devices would change the tailnet's policy. The Console is reached
  at the clean dev door the other apps use (`https://factory.<dev domain>`, a `factory.test` block in dotfiles' Caddyfile),
  whose existing :443 grant lets `tag:mac`, `tag:phone` and `tag:tablet` reach the mini; servers and TVs cannot connect. The
  login header check and the deploy's own `tailscale serve` call go. The listener forwards only reads and the owner's answer
  verbs and never starts a session (bar a chat's agent: `thread retry`, his Try again on a stuck chat, tk-chat-now, and
  since tk-talk-page a new chat and a message he writes, stored as `owner`).
- **NL27 A lane caps one kind of work inside a repo, per repo (Issue 647, 2026-11-10).** `leads: N` was the only
  concurrency control, so a repo with cheap and heavy rows either ran everything in a line or faked `after` edges. An
  Issue or plan row may carry `lane: <name>`; `project.yaml` `lanes: {apple: 1}` caps the leads of that lane, admission
  refuses with kind `lane` before the claim check (a full lane is the sharper reason) and names the Issue holding it, an undeclared lane is unlimited and a
  plan naming one gets a warning, and a fix is never held. The scope is the repo, not the host: the host-wide Apple
  toolchain is already one lock (the Apple slot), a lane only keeps a second Apple lead from building cold while it queues
  for that slot, and a host-wide lane would make one repo's file change another repo's admission. A host-wide lane stays
  open if two Apple repos are measured fighting for the mini. A lane reserves no memory (NL62).
- **NL28 A merge needs green CI on its exact head, and a red default branch is a fix (Issue 718, 2026-11-11).** The
  burn-in retro (2026-11-07..10, 308 lead sessions) found a PR merged 17 s after it opened with its CI red 5 min later and
  master red for 4 h, a force-pushed rebase merged with no CI run on it, and a red-master fix queued 3 h 14 min behind a full
  repo. The rules: `scripts/merge-guard.ts` refuses a head with no finished green `ci.yml` run on its exact sha (`--allow-red` never skips it); a
  master run still running is no refusal, because the head contains `origin/master` and its green CI proved that combination, but a red one is; a ship of a PR-shipping project records the PR head's CI as `ci`
  evidence (a push-shipping project records none) and counts red or missing as friction (`unproven_ci`), never refusing (NL23); the Watch does not pass while the
  default branch's run for the landed commit runs or is red; a failing default-branch check is filed as an `incident`
  (the fix's place beyond `leads`, lane-exempt, the line stops) and the leads with an open PR in the repo are noted once.
  No account has a lead cap that could hold an urgent fix (NL61). **The rebase rule (the second Issue folded in):** a lead runs the repo's fast gate (`checks.fast`) before its first
  review and after its last fix, and a rebase that only brings in master's commits is not re-run locally: CI on the
  rebased head is the same full check and the one the merge needs anyway, so the lead waits once instead of
  once locally (27-70 min under test-slot contention) and again on CI (12-16 min). Rejected: a path-overlap or docs-only
  rule (a second rule to get wrong, and CI proves it anyway) and a merge queue (a service to build for a problem the
  exact-head rule already closes). Baseline for the measurement the Issue asks for, over the burn-in: `make check` median 3
  runs per Issue (p90 8, max 28), 32 h in 1021 foreground runs across all projects; software-factory Issues closed `done`
  (121): median working time 25 min, median elapsed 96 min. The after is counted from Issues that finish on this rule.
- **NL29 One merge window per repo (Issue 747, 2026-11-11).** NL28's exact-head rule livelocked once five leads ran: CI took
  14-17 min, master took a merge every 5-15 min, and PRs of Issues 664, 714 and 698 were rebased and re-pushed four to five
  times each, every time green on a head that no longer contained master. NL28 had rejected a merge queue; the measurement
  reverses that, but the answer is no service: `factory merge-lock --project <repo> -- <cmd>` is the deploy lock's host-local
  pid symlink under `<project>.merge.lock` (waits 90 min, closed). `factory land` takes it and does the rebase, review check, push, CI wait, guard and merge itself (`docs/operations.md`
  "Merging"); a lead runs none of them by hand. A head no workflow runs on lands with `--no-ci` after the local full check.
  NL66, NL83, NL86, NL88 and NL89 amend what happens in the window. A lead outside the window (a human, a repo without the CLI)
  can still race; the guard refuses it as before. Counted after: rebases per merged PR.

- **NL30 A turn that ends on an API error is answered by class, from the fields (Issue 992, 2026-11-13).** Between 09:47 and
  10:20 UTC Claude Code printed "Please run /login · API Error: 403 Attention Required! | Cloudflare" on all three accounts (typed
  `authentication_failed`, `apiErrorStatus` 403); six leads sat blocked for an hour, because the turn ended with `StopFailure`
  and no `Stop`, the factory's notes waited for a turn end that never came, and herdr-core read the line as a login dialog and
  refused every send. The factory now stores the error (`api_error`), reads it as the turn's end, tells transient from auth by
  `error`, `apiErrorStatus` and the text (a 403 `authentication_failed` is the edge, a 401 is a login), resumes a transient
  one with `continue` after 1, 3, 10, 10 and 10 minutes (staggered across an edge incident), and for a login marks the account
  and raises one Errand. Rejected: a model to triage it (the fields settle it), moving a lead to another account on a 401
  (the lead's session and credentials are the account's; nothing is moved automatically), and `hc send --force` on every blocked
  terminal (a real dialog would take the typed text as its answer: the screen must show the error above an empty prompt). The owner's
  plan sessions are counted in the edge incident's row, never resumed by the edge's own errors; only a lost line (Issue 7807, 2026-12-17) has a `continue` typed into them, twice at most, never over a draft of his. Counted after: `api_blocked_minutes_per_day`, `api_transient` rows.

- **NL31 A deploy's restart is waited out, measured and coalesced; a gapless handover is not built (Issue 1112, 2026-11-14).**
  The owner found the factory "often down": `deploys.log` held 19, 17 and 13 deploys on 11-12, -13 and -14, each a full stop and
  start of the one process (p50 30 s, p90 214 s, three failed with rollbacks of 10 minutes), and every client failed at once
  (`server unreachable`) for the length of it. Four changes, none a second process: the CLI waits a restart out (a refused
  connection is retried for every verb, because nothing reached the server; a reset or a timeout only for a read, because Bun
  reports a socket closed after connect as `ECONNRESET` whether or not the request was read; 90 s, 10 minutes while the host's
  deploy lock is held by a live pid; one stderr line; `health get`, the hook and `slot run` keep failing at once), the Console
  shows "restarting" and reloads when the stream greets again, `scripts/deploy.sh` writes `unreachable_s=N` (old process told to
  stop to `/health` at the new sha) on its `end` line and `read throughput` sums it per day (`deploys.days`), and the number of
  restarts falls: a deploy that finds its commit live restarts nothing, one whose master moved while it built builds the newer
  commit (3 releases at most), and the migrations are dry-run in a rolled-back transaction before anything is stopped (a refused
  migration is one way to a failed start and a rollback of minutes). Polling the unload and the health every 0.2 s
  instead of every second takes about a second off the window.
  **Gapless handover: not built, and when it would be.** The idea: the new process binds the port (`SO_REUSEPORT`) and takes
  the single-process lock and the loops over from the old one before it exits, so no request meets a closed port. It costs
  what the factory's own rules forbid cheaply: the process lock (`acquireProcessLock`) exists so that nothing runs beside
  another server on the database, the loops (leads tick, outbox, hook socket, SSE streams) would need a hand-over protocol
  with a fence, and a migration that is not backward-compatible with the old code cannot run while both are up. After 1 to 4
  the window is the process start plus the migrations plus a `/health` poll, which `unreachable_s` now measures per deploy, and
  a client that waits it out sees no error. Build it only if the measured figure says so: the median `unreachable_s` of a
  restart above 20 s, or more than 5 minutes unreachable on a day, counted from `factory read throughput`. Before the change
  only the whole deploy (build included) was recorded, so there is no earlier figure to compare; the first measured window is
  the `end` line of the deploy that ships this. Rejected: a proxy in front that holds requests (a second process to keep up,
  and the thing it hides is the thing the clients now wait out), and skipping the restart for commits that touch no runtime path
  (all 50 master commits of two days did).
- **NL32 A repo's `leads:` is an exception, not the default (Issue 1372, 2026-11-15).** The owner's rule is that only host
  resources and real dependency chains hold work back. Measured 2026-11-14 18:08Z to 2026-11-15 07:30Z (`read capacity-loop`):
  the repo claim was the largest reason seats idled with work queued, 168.8 of 308.5 idle seat-hours over 57 Issues; seat caps
  and account windows cost 0.4 h and 1.6 h. A repo that states no `leads` now takes `DEFAULT_LEADS` = 64, the bound, so
  memory fit, load and the accounts decide. What a cap protected, and what lifting it costs: the repo's merge window
  (one merge at a time, about 10 an hour here; a lead waits up to 90 min for it), rebase conflicts on shared files (98 of 401
  sessions rebased twice or more; budget-ratchet files and migration numbers most), and test-slot contention (a separate
  Issue). A stated `leads: N` stays in force and is a line with its reason beside it. This repo states none (NL48). Not changed: the load gate and `lanes:` (the cap of a truly scarce resource); the account
  caps left with NL61, the memory fit with NL62.
- **NL33 Seat by size: mechanical Issues start on a light lead, a struggling one is moved up (Issue 1791, 2026-11-17).**
  Of the 500 Issues closed 2026-11-12 to 2026-11-17, 461 ran on the role table's `lead` row (sonnet, high); a third of the
  done ones took a lead 5 minutes or less. modelpick's table of 2026-11-16: haiku at high effort scores 29.9 at 0.16 a task,
  sonnet medium 30.8 at 0.78, sonnet high 41.5 at 1.64. So the cheap seat is level with the reviewer's at a fifth of the
  cost and 12 points under the lead's: right for mechanical work a check proves, not as the default lead. The role table
  gains `light` (haiku, high). An Issue with no filed seat starts light when `lightRule` (`domains/leads/light.ts`) names
  it: a hygiene finding of a mechanical class (links, retired, context, deps, project, readme, agentsmd, stale), kind docs,
  a monitor filed home for want of a route. The filer's seat always wins. Triage's size is now kept on the Issue
  (`settled.size`); triage's `small` with no design choice joins the rule only once light's first verification pass rate
  is within 3 points of lead's over a week (a switch, off; NL38 replaced it with a measured gate). A light lead that stalls twice, has its ship refused twice, says it is out of its depth
  (`issue block --out-of-depth`) or regresses on its first watch is `moved_up`: the attempt ends, the Issue queues again,
  and the next lead starts on the `lead` row with why and the light lead's last words in its brief. Never twice. Not
  built: a class of alert whose fix is one config line (none is named by a stored fact today), and triage asking for the
  seat itself (agent-workflows' unused `factory.classify` stays unused: the rule is deterministic first).
- **NL35 Hygiene, second generation: one catalogue, findings that clear themselves, a daily pass for the cheap probes (Issue 1788, 2026-11-17).**
  Measured 2026-11-17: nine built-in probes ran weekly; nothing cleared a finding whose probe went green; a still-red probe was
  filed again a week after its Issue closed (the intake fingerprint window is 24 hours). So: (1) the catalogue (`packages/contract/src/hygiene-catalogue.ts`) is the one list of probes, with default,
  cost, cadence, seat and how to silence each; `docs/hygiene.md`, the Console's Health tab, `factory read project-hygiene`,
  the `hygiene.skip` keys and the light rule's classes are all read from it. (2) A finding is its key and the Issues that key
  filed (`loop_findings`); its state is derived, never stored. A probe that ran with a verdict and does not raise a key closes
  the key's Issue as healed while no lead has started (the machine allows `healed` only then: an Issue queued again after a lead had it keeps a note), and tells a lead at work once;
  a red key whose newest Issue closed done within 29 days reopens that Issue with the evidence (at most twice, then it is left
  to a person and said so), instead of filing a second one; an open Issue holds its finding, so a daily pass adds no note a
  day to a lead at work. The document judgment is never healed: it reads a few documents and absence proves nothing.
  (3) Cheap file probes run in a daily pass, `check`, the tool probes, the project's own probes and the judgment weekly; a
  daily pass becomes a full one when 30 commits landed since the last full pass and it is two days old. Rejected: a new
  table for findings (the Issues already are the state), healing a lead's open Issue (it would race the lead's own ship),
  coverage as a built-in probe (a repo asks for it with a declared probe), `cargo audit` and `pip-audit` beside
  `osv-scanner` (one tool reads every lockfile of ours).
- **NL36 A base test slot keeps no headroom (Issue 1883, 2026-11-17).** `slot_line`'s `base_empty` fired for 8 minutes with
  1 of 2 base slots held and 13 callers waiting, at pressure level 1, swap 3.6 % and no swapouts: 5.9 GiB free, 2.3 GiB of
  growth reserved for the one holder, a 2.6 GiB headroom, so a step needing 2.0 GiB was refused for 1.0 GiB of room. Earlier
  the same symptom came from a frozen head (#1809). The headroom keeps memory for the host itself against the slots
  *beyond* the base; the base is the concurrency the host is sized for, and swap growing, the step's own fit (its learned
  peak plus what the holders still grow by within the free memory) and the lead admission's own headroom still hold.
  Now a step below the base needs `peak + growth <= free`; one beyond it keeps `headroom`. Cost: with two steps running
  the host may sit under 8 % free memory until they end; the next grant waits on swap growing and the fit. Revert by
  using `fit.headroomMib` for every grant in `decide` (`domains/capacity/slots.ts`) if `minutesUnderPressure` or
  `swapoutMib` of `factory read capacity-loop` rises over the three days after.
- **NL37 A regression is friction by rate, not by count (Issue 1990, 2026-11-17).** The `regression` pattern was a bare
  count of 1, so any week with one regressed watch filed an Issue, forever. The week 2026-11-10 to 11-17 had 66 (0.05 per
  Issue closed), read from `quality_watches`: before #1305 (2026-11-15 02:48) 52 of 656 watches regressed (7.9 %), after it 18
  of 590 (3.1 %). The flood was host-wide `make verify` reds charged to the change that happened to be watched
  (dotfiles: 33 of 66, 12 of them on one Issue, a pending macOS update); a replay of the stored checks shows that
  #1305's open-regression baseline already covers the later Issues of such an episode. What is left is mostly the watch
  doing its job: the default branch's CI red on a landed commit (7 of the 18), a `make deploy` that did not run (2, one of
  them a light lead's), a monitor or a bulb that flapped (about 6). The regressed Issue goes back to its own lead, so a
  signal on top of it adds nothing for one. The rule is now 3 in the window and 0.05 per Issue closed (one in twenty,
  the level the week before the fix ran at), judged from `MIN_CLOSED`. Cost: a single regression files nothing; a rise of the
  steady 2 to 3 % to 5 % does. Not changed: `stall:regressed` (a stall twice in a week still files; 1 since the fix) and the
  light seat's move-up on a first-watch regression. Two cases are worth a look if the rate climbs: a light lead that
  forgets `make deploy`, and an environmental red (a bulb, a monitor in PENDING) that moves a light lead up to a Sonnet one.
- **NL38 The light seat widens on what it delivers: finished passes, move-ups priced, a gate that reads (Issue 2026, 2026-11-17; the gate rule is replaced by NL45).**
  NL33's tripwire read light's first-pass rate with every moved-up Issue counted as a failed first pass: 37 of 47 (78.7 %)
  against the lead's 95.6 %, so it could never open. By the seat an attempt ran on, the cheap tier at high effort passed
  37 of 39 (94.9 %): the whole gap was the Issues that moved up, and moving up is the designed valve, not a bad result.
  Now four figures describe what the owner pays for, light beside lead, on the Improve page (Targets since 2026-12-04) and in `factory read kpis`
  (`seats.delivery`, each with a one-line definition): (a) the first pass of what finished on the seat, (b) the move-up
  share with the dollars and minutes the light attempt spent before it moved, (c) regressions per Issue, (d) cost per
  Issue with the moved-up attempts counted. The gate (`judgeLightGate`, `seats.tripwire`) is met when, over the last 3
  days, (a) is within 3 points of lead's, (c) is not higher than lead's, and (b) is under the cost bound; with fewer than
  10 finished first watches on light, or a figure unmeasured, it is closed. It is read, not switched: `compose-leads.ts`
  reads it at most every 10 minutes and a window that breaks a condition closes it again. When met, triage's `small` with
  no `checkpoint: spec` starts light, except an Issue whose filing words name a migration, security or a public surface
  (`outOfScope`; triage's checkpoint covers design, a data model, a dependency and an unseen screen, not security).
  The bound is where a light route costs what a lead start costs: every Issue runs a light attempt (`l`), the moved-up
  share `m` then runs a lead attempt (`f`), the lead route costs one lead attempt (`s`): `l + m·f = s`, so
  `m* = (s − l) / f`, from the per-attempt dollars of the window (`f` is the lead attempts after a move-up when there are
  three, else `s`). At the first reading `l` is about 0.15 and `s` 2.7, so `m*` is about 94 %: cost alone allows almost any
  share, and (a) and (c) carry the gate. Cost: a first-watch regression on light still counts in (a) and (c) and moves the
  Issue up; the figures are over three days, so a quiet stretch of rule-class Issues leaves the gate closed.
- **NL39 The reviewer runs on the cheap tier for a share of real reviews (Issue 2027, 2026-11-17).** *Retired 2026-12-18
  (Issue 8134): agw's `SEATS` table alone sets a review's seat (standard on haiku); the factory assigns no reviewer row,
  keeps no tripwire and shows no reviewer card, and records each review's seat from agw's own `routed` answer. Events
  of 2026-11-17 to 2026-12-18 keep their optional `reviewer` fields. Revert: restore `domains/leads/reviewer.ts` and the
  brief section from git.*
- **NL40 Every hygiene finding starts light (Issue 2052, 2026-11-17).**
  The owner said many hygiene runs can use the cheap tier at high effort. Until now only the catalogue's `light` classes did;
  the rest (unused exports, security advisories, the root AGENTS.md byte limit, browser rules) reached the lead row when triage
  sized them medium or left the size empty. A hygiene finding is a probe's, and the same probe turning green proves the fix, so
  `lightRule` seats every Issue with a `loop_findings` hygiene row light whatever its size; the catalogue's `seat` column is gone.
  The move-up path is unchanged. The rule that put a class that keeps moving up on the lead row is gone. Not changed:
  friction, selfwatch and owner-filed Issues keep NL38's rule.
- **NL41 A block and a full window are friction by rate, not by count (Issue 2187, 2026-11-18).** `stall:blocked` (48) and
  `stall:wall` (21) filed every day on a bare count of 2, one week after `issue_1818` traced the same pattern. Read from
  the wait census of that week (a read since retired): 48 blocks had a median of 129 s (p90 144 s), 33 ended by the steward and 15 by the factory
  (a timer); 21 full windows had a median of 126 s, 20 ended by the steward moving the lead to an open account; no person ended
  either. 24 of the 48 blocks were re-blocks of 5 Issues that the steward holds on a timer or the owner paused (`issue_867` 8,
  `issue_1067` 6, `issue_1285` 4, `issue_1400` 3, `issue_1300` 3): the designed valve, each wake a new count. The other 24
  were 22 Issues with their own cause (a repo with no CI, an advisory with no fixed version, a light lead that found the work
  bigger, a dirty checkout), none shared by more than two. The 21 walls came in
  three bursts (00:45, 15:20 to 15:32, 21:24 to 21:34 on 2026-11-17), one account's window filling. The rule is now 3 in the
  window and 0.05 per Issue closed for these two keys (NL37's level): the week of the 47-stall loop was 0.07, this week 0.033
  and 0.015. Cost: a block loop under about 70 stalls a week on 1400 closed Issues no longer files by itself; `unreported` stays on the
  bare count (`regressed` did until NL52). Revert: set `STALL_BY_RATE` back to `{ min: 2, rate: null }`, or delete
  `stall:wall` and `stall:blocked` from `THRESHOLDS.friction.keys`, both in `packages/contract/src/thresholds.ts`. Not changed: the steward's 2 min before it moves a lead (`minStallMs`), which is the
  whole of a wall stall's cost, 6300 s a week.
- **NL42 A ship into a red CI that the last Watch regressed on is refused (Issue 2190, 2026-11-18).** `stall:regressed` filed at 5 in
  7 days. Three Issues were read: 1346 (a dependency bump) shipped the same commits three times into a SonarCloud failure of
  the landed commit and was escalated to a Decision after the third; 2055 re-shipped identical commits four times into a
  host alert that was still firing; 1177 shipped different commits each time (registry drift, real fix-forward). The CI
  case is mechanical: the default branch's CI is a function of the commit, so a ship that lands at the same red re-reads it
  and spends one of the three regressions. A ship is now refused while the default branch's CI of the commit it lands at is
  red, when the Issue's newest Watch regressed on its `ci` check (`watch.ts` `regressedOnCi`, `ciStillRed`); the refusal names
  the red and the exits (a later green commit that contains it, from a fix or a revert; a re-run of a flake. A Decision was
  named here until Issue 3729: the gate reads none and a commit's red is permanent, so `Ci.clearedBy` lifts it). Green,
  running, missing or unreadable CI never refuses (NL23's rule for evidence stays), and a regression of another check does
  not hold the ship: a missed `make deploy` is cured by an identical re-ship (7 of 10 regressed Issues of 1700 to 2189
  re-shipped the same commits, mostly that). Not changed: the alert case (2055: an incident open before and after the ship
  re-regresses each repeat), `stall:regressed`'s threshold (NL37 left it) and the lead's note. Count over the next week:
  Issues with two or more regressions on the same `ci` sha, and refused ships that name this red.
- **NL43 A repo's dependencies are one refresh, filed past a bar, slower when the repo is idle (Issue 2228, 2026-11-18).** Over the
  last 7 days hygiene filed 164 of 1439 Issues (11 %); the cost was seats, test slots, CI runs, merge windows and deploys, not
  tokens, and test slots bind. The dependency probes filed up to five Issues per repo (basalt-ui: npm, Docker, Actions,
  advisories in two days), each on the day its pass came. Now the `deps` and `advisories` probes hand their rows to one fold
  (`domains/hygiene/dependency-refresh.ts`): one finding `deps` per repo, a section and a plan per ecosystem, filed only when it
  clears a bar (`HYGIENE_DEFAULTS`): a high or critical advisory with a fixed version; a runtime major (non-dev npm, Cargo,
  Python, Swift, a Docker base image; dev tools and Actions do not file alone); a runtime minor whose latest is 30 days old; or 10
  rows behind in all. Rows inside their cooldown never count. Below the bar nothing is filed and the `deps` run's detail on the
  Health tab names what is behind. An advisory with no fixed version is never filed (osv too; bun already was, #474): it is in
  the `advisories` run's detail and read again each pass. Replayed over the 60 readings of 2026-11-08 to 11-18: 60 filings
  (43 `deps*`, 17 `advisories*`) become 22; the count is flat from 8 to 15 rows and from 14 to 60 days. An idle repo (no commit
  on the default branch for 30 days, read from its newest pass) is swept in full monthly (`deps` and the judgment run only
  then) and in a `steady` pass weekly (the rest); daily file probes and `advisories` keep their cadence, and a commit that
  lands before a steady pass makes it full. A project overrides `idleAfterDays` and `deps.{runtimeStaleDays,behindRows}` in
  `project.yaml` `hygiene:` with its `reason`. Not changed: the upgrade plan and procedure; the class gate. No repo is idle
  today (every one had a commit in the last two days, much of it the factory's own), so the cadence changes nothing yet.
  Known limits: "behind for N days" is the age of the latest version, because first-seen dates are not stored; open Issues
  under the old keys (`deps:docker`, `advisories:bun`) are healed or noted once by the lifecycle, as no pass raises them. Count over
  the next week: `deps` Issues filed against the 43 of the last 30 days, and any repo that went a month with a runtime major
  unfiled. Revert: the numbers are one catalogue edit; the fold is one call in `adapters/hygiene/index.ts`.
- **NL44 A hygiene finding with a mechanical fix is fixed by script, a lead only when the script fails (Issue 2229, 2026-11-18).**
  Hygiene filed 164 of 1439 Issues in 7 days (11 %) at $89 and 20 lead-hours; the cost that mattered was not tokens but the
  seat, test slot, CI run, merge window and deploy each Issue takes, and the test slots were what held 31 of 51 queued Issues
  on 2026-11-17. The probe that finds a thing already proves its fix, so the pass now runs the catalogue's optional `fix`
  (`domains/hygiene/hygiene-fixes.ts`, scripts in `adapters/hygiene/fixes/`) before it files: the script runs in the sweep's
  throwaway checkout, then the same probe runs again and what it no longer raises files nothing (an unstarted Issue of that
  key is closed as healed by the lifecycle that was there). Two scripts: `stale` deletes the branches the probe calls merged
  and removes merged idle or prunable worktrees (never `--force`; untouched-only branches and worktrees stay a finding);
  `deps` (`bun` only; it runs on the one `deps` finding NL43's bar lets through, and the probe is run again with the advisories) sets each patch or minor past the 7-day cooldown of the root `package.json` with `bun add`, runs
  `make check-fast` (else `check`) under `factory slot run`, and pushes the commit to the default branch of a repo that
  ships by push. A failed fix files the finding with the script's name and output first in its plan, so the light lead starts
  from the failure; no test slot in time is `deferred` (nothing is filed this pass, the next asks again); a version with no
  release date, a major, a held version, a workspace package, a tilde or tagged range and every other ecosystem are a lead's.
  (Since Issue 3771, 2026-11-30, workspace packages are the script's too, and an `elysia` or `@elysia/*` version an installed
  `basalt-server` names in `versions.json` is taken exactly, a major included, after the same 7 days.) (Since Issue 6142,
  2026-12-09, the script takes patches only: a minor, a major, a `basalt-server` version and every runtime pin are a lead's,
  who reads the release notes first and, for a deployed service, ends the ship in deploy and verify.)
  Every attempt is on the pass (`hygiene_passes.fixes`) and the Health tab. The field standard, Renovate with grouped
  patch and minor updates and `automergeType: branch`, was not taken: it runs its check as CI on GitHub's side, never in a
  test slot, needs an app and a config per repo and does nothing for branches or worktrees. Not done: repos that ship by pull
  request (6 of them, this one too) keep their Issue until the factory can hold a PR across passes and a merge window itself;
  a pushed bump is not deployed or watched (the repo's next ship carries it); a push refused because master moved is a failed
  fix, not a retry. No switch: remove the probe's `fix` in `packages/contract/src/hygiene-catalogue.ts`. Count over the next week: stale-branch and deps Issues filed against
  `fixes` rows of outcome `fixed`, and how many `failed` ones a lead then closed done.
- **NL46 The bun `deps` fix lands a pull request where a repo ships by pull request (Issue 2264, 2026-11-18).** NL44 left the 6
  `via: pr` repos with their `deps` Issue because a pass could not hold a PR across passes or the merge window. It does not
  have to: the pass already waits on a test slot for up to 100 minutes, so the landing runs inside one pass and keeps no state.
  After the check is green the pass takes the repo's merge window (`factory merge-lock`, the lock a lead's merge takes, held by
  a child that prints "held" and waits on its stdin, so it is let go when the pass closes the pipe or dies), rebases the commit
  onto the default branch's tip (a conflict is `deferred`: the next pass bumps from a fresh master), pushes
  `factory/hygiene-deps`, opens the PR, waits for its CI (30 s polls, 3 min for a first check, 45 min of run time at most, and up to 60 min more with its checks only queued for a runner, Issue 9833), runs the repo's
  `make merge-guard` (else: contains master, master's last finished run not red) and merges by the first method the repo allows
  (squash, rebase, merge; `gh repo view`). Anything that stops it after the PR exists closes the PR and deletes the branch, so a
  lead who gets the finding starts clean; a branch left by a pass that was cut short is closed by the next one. A red CI, no CI
  check, a refused push or merge is `failed` with the check names on the finding; a window not free in 30 minutes, a conflict
  and a guard refusal are `deferred`. `gh` that cannot read the repo (not signed in, not GitHub, no merge method) skips before
  any work. Rule for deploy: none. A merged bump rides the repo's next ship exactly as a pushed one does (NL44); the pass never
  runs `make deploy`, least of all for this repo, whose deploy restarts the server that runs the pass. Field standard: Renovate
  with grouped updates and platform automerge; not taken for the reasons NL44 gives, and it would not run the check in a
  test slot. Not done: Cargo, Python, Swift, Docker and Actions pins. Squash- and rebase-merged branches are no longer left out:
  `stale:branches` calls a branch merged when its pull request merged at the branch's tip (`gh pr list --state merged`, `headRefOid`). Review-gated repos are
  not reached (work repos have no hygiene pass); a repo that requires a human review fails at the merge and goes to a lead.
  Count over the next week: `fixes` rows of `deps` by outcome for the pull-request repos, the
  merge windows the passes held (`merge_windows` has them only where the CLI had a token) and `deps` Issues filed for them.

- **NL45 The light gate decides on evidence, not on a gap between two small samples (Issue 2226, 2026-11-18).** NL38's gate
  compared point estimates: light's pass rate more than 3 points under lead's, or any regression rate above lead's. The
  reading of 2026-11-18 (3 days: light 71 of 75 finished first watches, lead 515 of 527; regressions 4 of 117 and 12 of 619
  Issues) was 94.7 against 97.7, a gap of 3.06 points, about two Issues, and the gate stayed closed: nearly all default-seat
  work ran on the lead row at about 2.79 dollars an Issue, against 0.30 on light. Over the longer window in `seats.delivery`
  light was within one point and regressed less. The owner's steer: optimise for throughput, extra regressions are
  acceptable, open on numbers like these. Now: (a) the pass-rate condition is broken only when the one-sided 95 % lower
  bound of (lead rate minus light rate) is above `TRIPWIRE_POINTS` (3): Newcombe's hybrid score interval, a Wilson interval
  per rate combined by square-and-add (`passGap`). A small count widens the interval and reads as "not shown worse". Today:
  -0.15 points, open; light 80 of 100: +11.8, closed; 90 of 100: +3.6, closed; 92 of 100: +2.0, open; 8 of 10: +4.5, closed.
  (b) Regressions per Issue are no longer a condition. A regressed first watch of a light lead moves the Issue up and the
  next lead goes forward from the light branch (`brief.ts`, "Moved up from the light seat"), so it is already in the pass
  rate and its follow-up attempt's dollars are already in the cost per Issue and the move-up bound; a third test counted the
  same event again, on counts of 4 and 12. They stay on the Improve page and in `seats.tripwire.regressionGap` (the gap
  and its lower bound), and a limit on them needs a measured line, so none is set. A first design priced a regression at the
  lead row's cost per Issue; it double-counted those dollars and was dropped on the owner's note. (c) The move-up bound's formula is
  unchanged: it is the money condition. (d) The window is the last 3 days, reaching back up to 14 until light has 100
  finished first watches (`tripwireFrom`; a Wilson half-width of about 4 points, the resolution at which the 3-point line
  can be seen); `seats.tripwire` carries `days`, `from`, `confidence`, `targetWatches`, `passGap` and `regressionGap`.
  Unchanged: the out-of-scope words, the 10-watch floor (below it the gate is unmeasured and closed), the 10-minute cache
  and the closing: a window that breaks a condition closes the gate at the next read. Replaces the gate rule
  of NL38 (its bound formula and figures stand). The confidence (`TRIPWIRE_Z`), the 100-watch target and the 14-day ceiling
  are choices of this Issue, not measurements; 90 % would also open on today's figures and close at 90 of 100. Count over
  the next week: the share of `small` Issues that start light, and their first pass rate and regressions per Issue in
  `seats.tripwire`.
- **NL47 Open-loop estimates are calibrated by the pressure they predict, or they only ever hold work back (Issue 2271, 2026-11-18).**
  At 11:48 UTC 24 Issues were queued for `memory` with 22 of 40 seats idle and load 4.3 of 36. Admission summed 7.5 GiB "free"
  (the factory's own count of anonymous pageable memory plus wired plus compressed), less 4.8 GiB for two young leads, less
  2.6 GiB headroom, against a shutterflow lead of 4.3 GiB: nothing fit. The same minute the kernel read 57 % free, pressure level
  normal, swap 3.5 % and steady, and 0 of 360 minutes at warning or critical in six hours. Over the three days before
  (`read capacity-loop`), `memory_fit` held 364 Issues for 274 queued hours with 357 idle seat-hours, while real swap-out
  pressure cost 1.1. Every margin in that sum was conservative and none was ever checked against what the host felt, so the sum
  could only refuse; it was never wrong in the direction that shows up as a cost. Two controllers also governed one resource:
  the test slots by AIMD on the pressure level, the leads by the open-loop sum. Now one verdict of the host (pressure level, swap
  growth, swapouts, the load tripwire) moves both counts, and the sum is a guard. The lead half of this is replaced: the lead aim by NL56, NL67 and NL70, the learned-peak fit by NL62. The slot half is
  amended by NL68, NL69 and NL77. **The free memory** is the kernel's `kern.memorystatus_level` when the sample has it: on this host the factory's sum reads
  about 83 % used where the kernel says 69 % free, because the sum counts every anonymous page as in use and the kernel counts
  what the compressor and swap can absorb; the earlier note in `domains/capacity/host.ts` that the free share "lies" (65 % free
  with swap nearly full) is answered by the swap growth, swapout and swap-ceiling signals, which stay. Not taken: a lead's
  footprint as the unit of a single combined budget of leads and slots (a MiB window): the two counts are separate because the
  steps' peaks are learned per step and the leads' per repo, and a combined unit would need both on one scale before it could be
  tuned; revisit if the two counts disagree in `slot_shadow`. Cost: a lead's first minutes burst above its learned figure, so
  the first signs of a wrong call are a pressure level 2 minute or a swap-growth halving in `slot_shadow.reason`; the aim adds
  one lead per two minutes, so 22 idle seats fill in about 45 minutes, not at once. Count after a day: `read capacity-loop`
  `memory_fit` idle seat-hours down and `minutesUnderPressure` near zero. Shutterflow: of its 4.4 GiB lead figure the largest
  process is a `rustc` the lead runs directly (peak 4991 MiB, 84 % of the repo's rustc CPU outside slots); filed to shutterflow
  as signal_01a1ee86, Issue 2272.
- **NL48 A static cap is a claim about a resource, and it is re-checked against measurements (Issue 2269, 2026-11-18).** Part (1),
  the cap finding, is replaced by NL57. The owner's rule
  (NL32) is that only host resources and real chains hold work back, and a `leads:` was meant as the exception with its reason
  beside it. On 2026-11-18 11:46, 6 Issues ran, 29 were queued and 22 of 40 seats sat idle (host load 4.3 of 36, no test step
  waiting): 25 of the 29 queued waited on `claim`, the per-repo caps (shutterflow 2 with 18 queued, argo 1, free-planning-poker
  1). Each cap had outlived its premise: argo's comment said "no reason was recorded"; shutterflow's said each worktree has its own
  `target/` of tens of GiB, but targets are APFS clones of the target seed and the largest of 17 worktrees measured 2.1 GiB with
  130 GiB free; free-planning-poker's was the merge window, which `factory merge-lock` serialises. `read throughput` had said
  so a day earlier (54.2 h of queue for a claim over 62 Issues) and nothing acted on it, because no loop turned a binding cap into a
  challenge. Now: (2) **Disk is admitted by fit.** The host loop measures each running attempt's worktree with its build output
  (`du -sk`, at most every 10 minutes per worktree, 3 per pass; `worktree_sizes`, the largest size per worktree, kept 30 days;
  APFS clones are counted in full, so the figure errs towards refusing) and admission learns a repo's footprint as the p80 of the
  newest ten attempts (at least three, `learnedWorktreeMib`, a size is a plateau, not a burst, so the upper share, unlike the
  memory fit's median). A lead stays queued as `disk` when that figure does not fit the free disk of the home volume less the
  headroom (10 GiB or 10 % of the volume, raised from 5 % on 2026-11-21 so admission stops under the disk alert's 93 % of that day; 12 % for a repo whose learned worktree is over 2 GiB, so a short disk holds those first, Issue 11914) and what the leads started in the last 10 minutes will still take
  (`diskRefusal`, `youngDiskMib`); with no lead running, no learned figure or no reading it keeps nobody out. A disk reason
  needs no static cap. (3) **`factory project check`** warns on a `leads` below the default whose comment names a resource the factory models: the
  merge window (pointer to `factory merge-lock`), the deploy queue (`factory deploy-lock`), disk (this fit), and on a comment
  that records no reason (`capReasonOf`); a cap is for a resource the factory does not model. Those warnings are advisory: the
  hygiene `project` probe files nothing for them (a finder recommends, it does not change `leads`). This repo's own `leads: 12`, whose comment was the merge window, is removed for the same reason. Not
  done: the disk refusal is
  not a ranked queue wait (`WAIT_SUBJECTS`) until it shows in the data. Count after a week: `disk` queue minutes near zero, and `read capacity-loop` `claim` idle seat-hours down.
- **NL49 A ship before `make deploy` is refused at the ship, not failed by the Watch (Issue 2343, 2026-11-18).** 3 of the 10 sampled
  regressions (1896, 2139, 2239) had one cause: the lead shipped before `make deploy` ran and the Watch failed with `deployed
  <sha> does not hold <sha>, where the work landed` (in 1896 the ship was at 02:15 and the note at 03:07; 2239 needed a second
  attempt only to deploy). The ship gate now runs the Watch's own deployed-version comparison (`MakeAndProbes.run` with the
  version alone: the same checkout sync, `make version`, `deployedHolds` and `deploy.paths`) when the project's deploy mode
  is `make` and the shipped paths deploy, and refuses with the missing step. Only a readable version that lacks the commit
  refuses (`Check.lacks`); a missing `make version`, a timeout, a blocked checkout or a git that cannot compare is recorded
  by the Watch as before (NL23's rule for evidence). Cost: a ship waits for `make version` (30 s cap) and, as the Watch does,
  may fast-forward the checkout. Revert: delete the block after `ciStillRed` in `quality-ship.ts`. Count after a week:
  regressions with cause `not_deployed` (`read/kpis-flow.ts`) near zero, and ship refusals naming `does not hold`.
- **NL50 A block that moved a light lead up is the seat's cost, not a stall to count (Issue 2471, 2026-11-19).** `stall:blocked` filed
  at 85 in 7 days (0.054 per Issue closed, over NL41's 0.05). Read from the Issues' timelines: 47 of the 85 were a light lead's own
  `issue block --out-of-depth` (or second stall), each followed in the same transaction by `moved_up` (median 0 s, ended by the
  factory; 47 of 268 light starts of the week, 17 %), across 47 Issues of 14 repos, none more than once. The other 38 (0.024) are
  the steward's holds and one-off causes NL41 already calls weather. The light seat's tripwire (NL38, NL45) judges that
  cost per class with its own bound, so the friction count read it a second time and, since NL40 seats every hygiene finding
  light, grew with it. `readFriction` now leaves out a stall whose next event is an applied `moved_up`; the move-ups stay in
  `read seats`, `read kpis` (seats) and the Issue's timeline. `stall:unreported` (2, both 2026-11-14, before the
  send-back fix of 2026-11-15, `34927f43`) is left alone: none since, and it leaves the window on 2026-11-21. Revert: delete the
  `NOT EXISTS` in `read/friction.ts`. Count after a week: `stall:blocked` under 0.05 per Issue closed with the move-up share
  of light starts unchanged in `read seats`.
- **NL51 An Issue with stated edges is still sized: the light seat's rule can reach it (Issue 2601, 2026-11-20).** The owner saw Issue 2595
  (three config and doc edits, filed `--alone`) planned on sonnet high. `settleRule` settled any Issue whose filer stated its edges
  (`--after`, `--alone`) with no triage call, and the planning pass settled every plan row in the transaction that filed it, so
  neither ever got a size and `triage:small` could not name them. Measured on 2026-11-20 over the first lead starts of the last
  14 days on the lead row (1,739), by how each was filed: plan row 446, stated edges (`--after`/`--alone`) 206, alert or incident
  160, other 927; of the 927, 725 had a triage call and no size (they predate the size, kept since 2026-11-17 02:30 UTC), 178 had
  one and 24 had no call. Since the size exists (2026-11-17, 472 lead-row first starts): plan row 127, stated edges 50, alert or incident 49,
  other 246 (178 sized, 64 asked with no size in the answer, 4 not asked). So 177 of 472 (37.5 %) were never candidates for the
  light seat, and 652 of 1,739 over the 14 days (37.5 %); a further 82 plan rows and stated Issues since 2026-11-17 had a filed seat
  and were never candidates either (by design). The hand-filed Issues had a second hole: `issue new` and a plan row file their words as a first
  note, not as a signal, so triage and the light rule's out-of-scope words read the title alone. Decision: (1) `settleRule`
  returns `size` for stated edges: `factory-triage` is asked with no candidates (it can name no edge; any it names is ignored,
  the stated edges stay final) and only its kind and size are taken, not its Spec flag (the filer decided that); a size-only
  call, not a new workflow mode, because the call is the same and agw's guard already refuses an edge with no candidates;
  incidents and alert Issues are still settled by rule, and a failed or late answer is settled by the steward with no size as
  before. (2) A plan row is filed with `edges: stated` and left `settling`, so the same pass sizes it; calls took 4 s on
  average (p90 5 s, 341 in 3 days), 20 per pass, so a plan of 40 rows is queued within a minute or so, not instantly. (3) The
  words triage and the light rule read now include the first note. (4) The planned seat (`readLeadSeats`) runs `lightRule` on
  the Issue as it stands (kind, size, spec flag, moved up, hygiene, signals and first note) and shows the `light` row with the
  rule's name, or the `lead` row with `sizeKnown: false` while it is settling with no size. (5) `factory issue schema` and
  `docs/plan.md` say how the seat is chosen when none is filed. Not changed: the light gate (NL38, NL45), the move-up path,
  `config/roles.json`. A filed seat, a Spec checkpoint and a move-up still keep an Issue off the light seat; such a stated-edge Issue is sized too (one rule is simpler than a second skip, and the size is read elsewhere). Revert: return
  `'now'` for `statedEdges` in `settleRule` and restore the plan pass's `settled` event. Count after a week: the share of
  lead-row starts with no size (above: 37.5 %) near zero outside alerts, and the light share of starts above the 15 % of 2026-11-20.

- **NL52 The stall of a regressed Watch is judged by the regression rule (Issue 2664, 2026-11-20).** `stall:regressed` filed at 3 in the
  week to 2026-11-20 (1310 closed, 0.002) on the bare count of 2 that NL37, NL41 and NL42 each left alone, while `regression`, the
  same Watch outcomes, stayed quiet under its rate of 0.05 from 3. One Watch regressing is one event the friction counts twice
  (`regression` from `quality_watches`, `stall:regressed` from the wait it puts the Issue in), so the rule is now one object
  (`REGRESSION_RULE` in the contract's thresholds) for both: a regression is a signal only when one closed Issue in twenty ends in
  one. The causes that were findings (a repeat ship into a red CI, NL42; a Watch charged with a red the change did not cause,
  Issue 2473; a ship before `make deploy`, NL49) each have their own fix; a bare count of 2 on top of them filed the same
  weather again. Cost: two regressions in a week file nothing; a rise to one in twenty files both patterns. Revert: set
  `'stall:regressed'` in `THRESHOLDS.friction.keys` to `{ min: 2, rate: null, why: ... }` or delete the key (the group rule is the bare count of 2).
  Count over the next week: `stall:regressed` against `regression` in `factory read friction`; they should be equal.

- **NL53 A lead's Spec is its plan and never waits; what is the owner's is a Decision (Issue 2732, 2026-11-21).** Settled with the
  owner in the planning session of 2026-11-21 ("Unnecessary Specs to be reviewed that could have been decided on their own"). The
  one who knows most decides: the planner, then the lead, who has read the code; the owner is asked a question, never handed a
  document. Decision: (1) `artifact submit --kind spec` records a lead's Spec as its plan: no `submitted`, no page, the Issue keeps
  working, the answer's `next` says so, and the ship counts it as the Spec a checkpoint owes. The owner's comment (an annotation)
  and his verdict on it reach the lead as notes. (2) Which Specs still wait for his verdict: NL65. (3) `factory-spec-screen` and its code are gone. (4) Orders 2 and 3 of the brief say
  who decides what (the plan row's words, less four parentheticals the verb help carries, so a typical brief stays under
  its 12,000 bytes), and `issue ask`, `artifact submit` and the checkpoint help say the same. Evidence, 2026-11-14 to 2026-11-21
  07:20 UTC (`factory artifact list --kind spec`, `artifact show` per Spec): 113 Specs handed over, 88 reached the owner, 25 were
  settled before him; who made them owed: the filer's checkpoint 83, triage 21, a Replan 5, the lead's own judgment 4. The screen
  judged 98 first revisions and passed 76. His first verdict on the 88: Looks good 49, With notes 28, Changes 7, other 4; 27 had
  no note and no comment, and he set the needed-me mark on 6. The Issues waited 215 hours in sum for his verdicts (median 1.3 h,
  p90 8 h). Decisions in the week to 2026-11-20: 58 raised, 5 answered by him. Cost: a Spec he would have changed is built
  first and changed after, by his comment or a Changes that makes the revision wait. Revert: make `specPathOf` return `owner`
  instead of `plan` and restore the screen's workflow call. Count after a week: Specs in Needs you (above: 88 of 113) down to
  the gates, filed Specs, revisions after Changes and plan-changing Replans; the hours Issues waited for his verdicts (215).

- **NL54 A default is no ruling on a question that comes back (Issue 2955, 2026-11-22).** basalt-ui's expression cycles filed
  their own successor for ten rounds (about 1,180 dollars in cycle runs and 880 in their fix rows, ten days). Cycle 10 asked
  whether a cycle with no referenced case may converge on its other clauses; the Decision closed on its default (keep the
  protocol), the owner has not ruled, and each later cycle logged the open question and filed the next. A default only ends the
  asking Issue's wait. Decision: order 2 of the lead brief says where the work files its next round, ask again with no default (the spend clause left order 2 on 2026-11-28, for the byte cap), so when what lets
  its rounds end rests on a default or on silence, the lead asks again before the next round, with no default, the cost of the
  last rounds and what stopping leaves undone; the notes of a default taken (the wait running out, `take-default`) say the same.
  No detector: the factory cannot tell a recurring question from a new one by words, and a count of same-named Issues would file
  weather. Cost: about 130 bytes of every brief, and one more owner question where a loop runs on a default. Revert: delete the
  sentence in order 2 and the two note lines. Count after two weeks: Decisions asked with no default by a lead whose row files
  its successor, and any repo whose same-named Issues pass five in ten days with no owner answer between them.
- **NL55 A lead-row seat can ask to move up to a stronger lead with a handover, and a seat above the lead row says why (Issue 2952, 2026-11-22).**
  Of the newest 500 Issues, 62 were filed opus at high effort: 59 started, 1,462 dollars, 24.78 an Issue, median 119 working
  minutes, against 3.81 and 40 minutes for the 276 on the default lead row and 0.52 for the 93 on the light row; their triage
  sizes were 23 large, 12 medium, 1 small and 26 unsized. Opus took 967 of 2,974 attributed five-hour window points and 278 of 864
  weekly points over 7 days, and `read seats` hid it in one `filed` row (216 Issues at 16.95) that mixed sonnet at about 1.2 with
  opus at about 25. A filed seat was moved up only from the light row, so a planner who doubted the lead row filed opus, and nothing
  showed him the price. The light step is measured and works: 41 moved-up Issues of the 500 (33 on the light lead's own
  `--out-of-depth` block, median 1.4 minutes after its start, 3 after a second refused ship, 3 after a first-watch regression, 2
  after a second stall), 36 of them done; Issues that start light cost 0.89 with the moved ones counted, against 4.02 on the lead row.
  Decided: (1) A filed seat on the lead row with `moveUp: true` is moved up by the same four signs and the same `moved_up` event to
  the new `strong` row (opus, high), with a handover the leaving lead writes: an out-of-depth block's `--reason` is it; for the
  other three signs the factory asks the lead once (a note planned with the event, the finalize waiting for the lead's answer, at
  most ten minutes from the ask, and not at all for a lead that is gone), and a lead that does not answer leaves its last words
  as the light step does. The move is a new lead reading a handover, never the same session compacted and continued under
  another model: both hold a summary, the new lead is the path 41 moves already took, and the other needs three things nothing
  here has done (typing a compaction, changing the model of a running session, resuming under another tier); the cache is per
  model and is lost either way. The light step is unchanged and takes no second step. (2) Opt-in: about 970 Issues a week run on
  the lead row and how many meet the four signs there is not measured, so the filer asks for it and `read seats` counts it first.
  (3) `seat.why`, one sentence of at most 300 characters, says why a seat
  is above the lead row; without one it is stored as the lead row with `moveUp` (NL60). (4) The filing answer carries
  `seatCost`, the 7-day cost per Issue and median working minutes of Issues on that tier beside the lead row's, and never
  blocks. (5) `read seats` splits the `filed` row by tier and effort and counts each step's moves by sign and outcome. No cap on
  opus and no rule that lowers a filed seat: the filer's seat still wins (the owner: opus is "probably also reasonable for many of
  them"). Fable is left out of every figure; the owner counts it as free. Cost: a moved-up Issue pays its first attempt and a
  handover turn before the strong lead starts. Revert: remove `moveUp` from the seats that ask for it (nothing moves up), and the
  `strong` row from `config/roles.json`. Count after two weeks: `read seats`, steps, lead to strong: the share moved, the first
  pass of what finished, the cost per Issue with the moved attempts counted, against the same Issues filed opus at the start.
- **NL56 The lead aim reads what binds the host, the test line and the load, not memory pressure (Issue 3654, 2026-11-29).** It
  replaces NL47's shared verdict for the lead count. From 19 to 26 November the aim held 430 Issues for 323 hours, and pressure
  was normal in 2,346 of its 2,560 binding minutes; on 29 November it closed admission five times in eleven hours, 40 to 60
  minutes each: a few minutes at level 2 halved it to between 1 and 7 while 24 to 30 leads ran, and it climbed back one step per
  two quiet minutes, with 39 to 49 % of memory free by the kernel's figure. Steps per hour stop rising at 9 to 11 leads, so the
  test line is what more leads would lengthen. Now `leadAimStep` reads the line `lineRefusal` judges and the load tripwire:
  when either turns bad the count is one less than the leads running, once until both are clear again; one lead is added after
  two clear minutes while it binds and holds an Issue; with neither read nothing is admitted beyond what runs. While a signal is
  read, a fix passes the count, as it passes the line. Its hold is the
  queue reason `aim`, no longer `memory`; intervals already stored keep their kind. Memory keeps its own guard (the swapout
  and swap ceilings), and the load tripwire stays a refusal of its own. The test slots' aim still reads
  pressure. Not taken: a wait subject of its own for the throughput loop (like the line and the load, it is no cost a lead
  cuts). Revert: the one commit. Count after a day: the hours of `aim` and `memory` in
  `factory read throughput`, `answers.queue.byReason`, and the minutes at pressure level 2 beside them.
- **NL57 A finder recommends on the owner's settings, it does not change them (Issue 3692, 2026-11-30).** It replaces part (1)
  of NL48. From 17 to 22 November six Issues of the throughput loop removed or raised `leads:` in project files: the cap
  signal ended in "remove the cap or raise it", and a `queued_minutes` claim or lane signal named `leads:` as the cost to
  cut, which left its lead one way to move the figure. Now the throughput loop files neither (the cap finder is deleted),
  the weekly retro reads the same facts (`settings`: per cap the minutes it bound, the Issues it held, the seats free
  beside it) and its lead writes them under "Owner's settings" in the Report, and files no signal that changes `leads:`, a
  lane's cap, the switch or a priority. Nothing inspects a diff for `leads:`: no refusal stands in front of a lead. The retro's
  read counts a lane wait on the lane its Issue was filed in (`read/retro-settings.ts`); the loop reads waits per repo. Open Issues of the two finders run to their end. Revert: the one
  commit. Count after a week: no new Issue from a loop that changes any of the four.
- **NL58 No stall raises a Decision (Issue 3739, 2026-11-30).** The steward raised 146 of 226 Decisions from 1 to 26
  November, and with the Judge leaving each would land on the owner's list. Its answers are now wake, requeue, backoff,
  drop, errand and none. A drop needs no person: its note says why and one signal keeps the work. An Issue filed from such
  a signal files no second one when dropped, so dropped work cannot go round for ever. Revert: the one commit.
- **NL59 The project page shows the merge window's wait and derives no clearing rate (Issue 4002, 2026-12-01).** The page and the
  cap finder (gone with NL57) read a rate of what a repo could merge: the day divided by the longer of the median hold of every
  window and one CI run. The renovation's lenses found it 1.7 to 2.2 times too high, because the median counts the refusals that
  held the window for seconds: it gave basalt-ui 192 merges a day where the record never showed more than 4 in an hour. The rate,
  the share of the day the window was held and the `saturated` verdict are gone, and the page keeps what was measured: windows,
  merges, the median hold, and the median and p90 wait. The wait is what says a repo is full. Revert: the one commit.
- **NL60 Only a stated reason starts an Issue on the strong row (Issue 4004, 2026-12-01).** It replaces part (3) of NL55.
  Issues filed on the strong tier took 56 % of lead dollars on 11 % of Issues from 19 to 26 November, and lead-row starts with a
  move-up finished 23 of 25 Issues at 11.89 dollars an Issue against 26.73. The hand verbs refused a tier above the lead row
  without `seat.why`; a plan row filed it anyway under a warning. Now `resolveSeat` holds one rule for every filer: with a
  `why` the seat is kept, without one it is stored as the lead row with `moveUp`. No filing is refused and no field is
  required; `issue new` and `issue seat` answer with `seat` and one line, `seatNotice`, and `factory plan check` warns.
  Any filer's reason counts. An Issue moved up already gets the lead row without `moveUp` (the machine takes none), and a
  `moveUp` beside a reasoned seat above the lead row is dropped, which was a 422 before. A seat stored on a filed Issue does
  not change. Revert: the one commit.
- **NL61 No account has a cap of leads; its window and the host's aim decide (Issue 4001, 2026-12-01).** Each account had a
  hand-set cap, raised by a bonus while the host idled. The caps held 63
  Issues for 43 hours in the week to 26 November. Both sides are measured: the picker closes an account at its window
  (admission then answers `window`), and what the host takes is the lead aim's count (NL56). The pick is the package's order
  among the open accounts, with the count of leads per account as the tie-break, and one new lead per quota sample on a hot
  5-hour window stays. Admission no longer answers `cap`; stored intervals keep the kind. The settings left in an env file
  are ignored. `host_samples.seats` is no longer written or read; the column stays, so a rollback finds it. Revert: the
  one commit.
- **NL62 A lane caps leads and reserves no memory (Issue 4020, 2026-12-01).** It replaces the last part of NL27. A lane's
  `memory` had been counted only while its repo had no learned lead cost, so it stood for no repo that declared it, and
  once the lead fit left admission nothing counted the learned cost either. Counting it always would have been a new hold:
  3 GiB per `browser` lead on a 32 GiB host is 9.4 points of the 75 % swap ceiling for every repo's candidates, beside
  282 queued hours already refused as `memory` in the week to 1 December. The reason it was added (a heavy step shows in
  the reading only after it started) is held where the step is: a test slot fits the step's learned peak against free
  memory first. So the lane `memory` is retired in `project.yaml` (accepted and dropped), and the lead-cost learner,
  `factory capacity relearn` and its route leave. `factory.lead_relearn` stayed one release, so a rollback found it, and
  migration 1094 drops it. Revert: the one commit; the table's drop is not reverted.
- **NL63 A heavy check is a step, whoever starts it; a repo gets no lead cap for it (Issue 4507, 2026-12-03).** 14 of 17
  running leads were in one repo whose `check-fast` slots its unit step alone: typecheck, lint, budget and pack-test runs
  of several leads ran side by side (a typecheck at 2.4 cores each), load reached 296 on 12 cores and a host job timed out.
  The slots already pack steps by learned cores, hold the line at one under the load tripwire, and a long line lowers the
  lead aim, so the fix is that those commands are steps: the brief says so for what a lead types, and a repo's
  `checks.fast` slots its own heavy parts. Rejected: a cap on a repo's leads by the cost of its checks (NL32; a lead that
  thinks costs little and the cap would hold it too), and wrapping `checks.fast` whole from the brief (a nested `slot run`
  takes no step name or step host of its own). Revert: the one commit.
- **NL64 A Spec is owed only at an owner gate; `checkpoint: spec` is read as none (Issue 4609, 2026-12-03).** The plan's
  decision (row `ren-spec-only-at-gate`). From 22 to 26 November 51 Specs were submitted, none drew a verdict or a comment,
  and the median one came two minutes after its lead started; among Issues of ten or more files, those with a Spec drew a
  fix at 26.9 % against 21.8 %. So `spec` puts no Checkpoint section in the brief, refuses no ship and bars nothing from
  the light seat, and triage's flag is parsed and not applied. The word stays valid in a plan file, in `issue new` and in
  stored events, so nothing old breaks; `factory plan check` warns. The boot's issue-rows repair clears the checkpoint a
  triage flag left on a row. A lead may still submit a Spec of its own will. `gate` is unchanged. Judged by the 72-hour
  figure of `factory read fix-follow` (8.4 % on 19 to 23 November). Revert: the one commit.
- **NL65 Only an owner gate's Spec waits for the owner (Issue 4619, 2026-12-03).** The plan's decision (row
  `ren-spec-waits-leave`), changing NL53's four kinds: none of the other three waited from 21 to 26 November. A document
  filed with `issue new --spec` is a Report the brief names: no queue hold, no verdict, no default. A revision after Changes
  is the lead's plan. A Replan's Spec is settled by rule unless a row its block names under `plan` is a gate; its cancels
  need no verdict (a reopen undoes one within 30 days), and `artifact submit` refuses a block that does not parse. The queue
  reason `spec` stays a word for stored history only. Revert: the one commit.
- **NL66 A rebase that brought in only disjoint files merges without a second CI run (Issue 4612, 2026-12-03).** It narrows
  NL28's exact-head rule inside NL29's window. Measured over the 14 days to 3 December, software-factory: 691 windows held,
  355 CI runs started inside one on a rebased head.

  | Rebase inside the window | CI runs | red | master red after the merge |
  |-|-|-|-|
  | all | 355 | 35 (9.9 %) | 1 |
  | clean, no file in common | 147 | 5 (3.4 %) | 0 |
  | and neither side touched a shared file | 31 | 1 (3.2 %), its head already red before the rebase | 0 |
  | and the head before it was green: the rule | 20 | 0 | 0 |

  The last row is what the rule skips, and it is under the 1 % it was filed with. Files in common alone are not enough: two of
  the 5 reds had a green head before them (one was two migrations taking one number), and the shared files stop both. The rule: `factory land` asks `make merge-disjoint` (`scripts/merge-guard.ts --disjoint`) after the window's
  rebase and push. It clears when the head contains the default branch, the rebase brought in no file the change touches,
  neither side touched a shared file (lockfile, `package.json`, build, test, format and lint config, Makefile,
  `project.yaml`, `.github/`, `.basalt/`, any `scripts/` and allow list, anything in a test directory that is not a test file, a migration, `packages/contract`), the change's files are those of the head proven green, and master's run of the new base
  is green or running. The window report then says `ci: skipped-disjoint`; anything else waits as before. Master's own run
  is the backstop (a red one is an incident that stops the line), so a master run is no longer cancelled by the next merge.
  Only a repo with that Makefile target skips: which files bind everything is the repo's knowledge. Rejected: a
  `project.yaml` key (the shared files would be the land verb's guess), and counting `packages/contract` as an ordinary
  package (91 of the file-disjoint rebases touched it, but no measure says a changed contract is safe). Not shown: 0 of 20
  bounds the red share only under about 14 %. The rule reaches 20 of 355 such runs, and the window's median hold sat at the
  edge between windows with a CI wait (7.5 min) and without (0.2 min), so the median may move far on few windows. Revert:
  the one commit (migration 1110's column stays).

- **NL67 The lead aim also reads a sustained sign of memory trouble (Issue 4649, 2026-12-03).** It amends NL56, which took memory out of
  the lead aim because a few minutes at level 2 had halved the count to 1 to 7 while the kernel showed 39 to 49 % free. On 3 December
  from 20:04Z the slot aim sat at 1 (level 2, then swap growing, 3.6 of 5 GiB in use) while load was 9 to 35 and up to 9 steps
  waited, p50 362 s and p90 832 s over the hour; the lead aim read only the line and the load and admitted 21 leads. The hour's
  own samples (`scripts/host-cpu-split.ts`, 22 leads) put the lead sessions at 4.2 GiB by `ps` (the supervisor's footprint reading
  was 8.3 GiB for the Claude processes), and a Claude lead's CPU at 0.03 cores, so the 21 leads cost memory long before they cost CPU. Now
  `leadAimStep` counts level 4, swap still growing and the swapouts of 300 s over their ceiling as trouble, with the line and the
  tripwire: the count is one less than the leads running, once per episode, and one lead is added after two clear minutes. A lone
  level 2 stays no input, so NL56's blips do not hold admission, and the swap ceiling of 75 % of RAM stays the admission's own guard
  (24 GiB; the swap file stood at 5). Decided: the lead aim reads these three, not the level alone. Revert: the one commit.
  Count after a day: the `aim` hours and the step wait of `factory read capacity-loop` beside the minutes at level 2.

- **NL68 A level 2 with swap steady takes one test slot off instead of halving (Issue 4866, 2026-12-04).** It narrows the slot
  aim's rule of NL47 and Issue 3608's once-per-episode halving. On 4 December from 13:00 to 15:47Z every halving of level 2
  came with swap flat and no swapouts, the aim stood at 2.2 to 2.7 under 12 to 13 leads, and a mini step waited 219 to 228
  minutes an hour. Measured over those hours (`host_class_samples`, medians of the minutes): the owner's apps held 12 GiB, the
  tenants 6.3 and the system 5.7, flat; level-2 minutes differed by the steps (3.7 live with learned peaks of 4.8 GiB, against
  2.3 with 3.1 at level 1) and by about 0.4 GiB of lead sessions. From 29 November, 162 of 265 level-2 episodes lasted one
  minute and 234 at most three, and the share of minutes with swap growing showed no rise with the running steps (5 % at one
  holder, 1 to 2 % at four, five and seven). So a level 2 alone takes one slot off, once per episode; growing swap and swapouts
  over the ceiling still halve every minute, level 4 still drops to one. Rejected: the lead aim yielding a lead, because it only
  gates new leads and the sessions are not what moves in those minutes. Not shown: that more steps add no swap; the count after
  a day is where that shows. Revert: the one commit. Count after a day, at ten or more leads: mini wait minutes per hour under
  60 and no more swap-growth episodes than the day before.

- **NL69 The lead aim waits for the slot aim, and one swap jump halves once (Issue 4957, 2026-12-05).** The leads hold the memory
  and the slots paid for it: on 5 December 01:16Z swap rose once, 16.9 to 18.3 % of RAM, the slot aim went 10, 5, 2, 1, and the
  lead aim was back at 16 by 01:45Z while the slot aim stood at 3 with 4 steps waiting; on 4 December 22:34Z it took 41 minutes
  for the slot aim and the lead aim climbed past it. Read from `factory.slot_shadow` since 2 December: of 100 minutes with swap
  growing, 54 had no rise since the minute before (the five-sample window re-reads one jump), against 25 that still rose and 21
  that began an episode. Swap growth began at 5 to 21 running leads, 12 of 15 episodes at 13 or more, so no count of leads marks
  the onset. Now: the slot aim keeps the count it was lowered from until it is back (`depressedFrom`); while it is below it and
  steps wait, the lead aim adds none, and after memory trouble it does not get back to its own earlier count first, even with
  nobody waiting (`returnTo`; the slot aim only climbs with a waiter, so a harder hold could never end). While that earlier lead count is pending, a queued Issue waiting for the lead
  aim counts as a slot waiter, so the slot aim climbs with no step in line and a count of one lead never stays there. A halving is repeated
  only while swap in use rose since the last minute or that minute's swapout rate is over the ceiling (`sameMemoryEvent`);
  NL68's level-2 rule and level 4 are unchanged. Revert: the one commit (migration 1113's columns stay). Count after a day: mini
  wait minutes per hour under 60 in hours with 13 or more leads, and no more swap-growth episodes than on 4 to 5 December.

- **NL70 On memory trouble the lead aim steps down from the leads running (Issue 4971, 2026-12-05).** The filing's decision: the lead
  aim follows the leads that hold the memory, not its own last value. On 5 December the aim climbed 14 to 23, an episode the line or
  load had opened then held it at 22 while swap grew at 03:09Z with 10 leads running, so nothing held back new leads. Now memory
  trouble (swap growing, swapouts over the ceiling, level 4, and a level 2 on which the slot aim lost slots, which amends NL56 and
  NL67) takes the count to one less than runs when it opens, also inside an episode already open, to no more than runs on each
  further minute, and never up. A memory episode keeps the count it began at (`lead_episode_began`); the aim stays under it until
  30 minutes pass without trouble (`LEAD_MEMORY_QUIET_MS`), and trouble inside the stretch restarts it. 30 minutes, read from
  `factory.slot_shadow` 2 to 5 December: trouble came back 8, 11, 13, 16 and 29 minutes after it ended, then 33 and over an hour.
  Decided: the length is 30 minutes; trouble inside the stretch keeps the first count. NL69's hold and waiter rule are unchanged.
  Revert: the one commit (migration 1114's columns stay). Count after a day: no hour with the aim more than two above the leads
  running during memory trouble, and mini wait minutes per hour under 60 in hours with 13 or more leads.

- **NL71 A woken lead passes the lead aim, and lead starts are paced (Issue 5032, 2026-12-05).** The filing's decision: a woken lead
  is a lead the host has to carry, so it goes through the same admission, and starts are paced because a lead's memory peaks at its
  start. On 5 December the claim on resume looked at the repo's places only: at 10:01Z two woken leads took claims with 10 running
  under an aim of 9 (12 ran), and at 04:35Z 16 ran under 13. At 09:55Z eight new leads started inside 61 s. Now the claim on resume
  is refused while the lead aim or its pace holds it (asked again after a minute), a woken lead with its note undelivered counts as
  running and starting ahead of every new lead, and counts as a waiter for the lead aim's own climb. A fix and the drill pass, as
  they do when new, and a lead woken into its watch passes too, since the watch waits behind its note. The quiet-lead check leaves
  a lead that waits for its place alone. Decided: two starts in any two minutes (the first heavy step began 2 minutes after the start for a quarter of
  515 attempts and 5 for half; the host samples showed a batch's trouble 3 to 4 minutes after it). Decided: the aim and the pace
  bind a wake, not the instant load and memory readings or the account (the aim steps down on those, and the lead is pinned to its
  account). Decided: a note still held when its Issue waits again starts no dormant lead in that wait. The pace is the setting
  `FACTORY_LEAD_PACE` (0: off), which the scenario and seeded worlds set to 0. Revert: the one commit.
  Count after a day: no minute with the leads running above the lead aim plus one, and mini wait minutes per hour under 60 in hours
  with 10 or more leads.
  Changed by Issue 9649 (2026-12-22): a landing with a light session is outside the pace. From 17:00 to 17:16 CET that day all 13
  starts were such attempts and no new Issue started while places stood empty; over 4 days a later haiku attempt used 32 CPU
  seconds of steps on the mini in its first 10 minutes, a first attempt 130. Its start counts no more, and while queued it is not
  held by the pace; woken, it is held as any lead. Handed back or moved up it counts again. Revert: the one commit.

- **NL72 A slot beyond the base counts the steps whose load is not read yet (Issue 5610, 2026-12-08).** On 7 December the mini
  reached load 109 on 12 cores at 15:15Z and live services answered after more than two minutes. The cause was the test slots: the
  load tripwire had tripped at 15:08Z (after a first wave up to 81) and held the line, and as it cleared at 15:12Z with the load at
  8, six steps were granted within 3 s (`factory.slot_waits`) and seven ran at once (`slot_holds`: three of another repo's
  `bun test --parallel=4` checks, three full checks, builds). The load then read 36, 74, 109. The aim stood at 8, and the cores fit
  summed learned cores of about 1 a step, so neither refused; the tripwire needs five minutes over 36 to hold again. CPU was 0 %
  idle with about half of it system time, swapouts were 0, so it was the CPU and not memory (the collector's 0.55 was the user share
  alone). Over 29 November to 7 December each held step added 7.8 to the load (mean load 36 with 4 steps held, 61 with 7). Now a step
  beyond the base is granted only while the load now, plus 8 for each step granted in the last minute, is at or under the ceiling
  (36). The base slots and the first step are as before, and a refused step may still go to a step host. This amends the rule that
  one peak never holds a slot beyond the base: it now does. Read on the record: 2,654 of 14,341 grants of those 8 days would have
  waited, most of them until the next minute. Decided: no lower ceiling on the aim (it is memory's own, NL68) and no longer
  tripwire. Revert: the one commit. Count after a week: no run of two or more minutes over load 72 that began with three or more
  grants in one minute.
- **NL73 Places in a pull-request repo follow its merge window (Issue 5577, 2026-12-08).** No admission gate read a merge, so a
  repo took leads until its window made them wait: from 19 to 26 November, the hours above 4 to 7 leads were 21 % of three
  repos' hours and carried 83 % of their merge wait. The count starts at 2 and steps hourly on `factory.merge_windows`
  (docs/project.md "Places"). Decided: a wait is counted in mean holds, not median ones. A hold has two modes (0.2 minutes
  entered green, 8 with a moved head), so the median flips between them at a share entered green near one half (basalt-ui
  stood at 48 % on 8 December) and would then take a place off for a wait of half a minute. Revert: `percentile_cont(0.5)`
  for `avg(held)` in `mergeFigures`.
- **NL74 The orchestrator records the owner's acts on his word (Issue 5812, 2026-12-08).** The owner ruled the owner-only
  check a bug: one machine, one tailnet, so a second token guards nothing the host does not already hold. A verdict on an
  owner gate, a Concept or a Report, a read mark on an artifact and an Approve are the owner's, stored as relayed by the
  orchestrator; his own verdict replaces a relayed one. A lead and a member keep their limits. Decided: the mark stays (the
  record says who typed it); annotations, a collection's read mark and the visit mark stay his token's, none was asked for.
  Revert: the one commit (its migration only adds columns).
- **NL75 A light session lands what a heavier lead built (Issue 7224, 2026-12-14).** A lead's price is its calls times its
  context, and its last calls carry the most: from the first `factory land` on came 37 % of the lead row's tokens, and from the
  merge window on at least 21 % (`bun scripts/landing-tokens.ts`). Before `factory land` asks for the window, a lead above
  the light row is asked about (`issue hand-over`): the Issue gets `handed_over`, the lead writes a handover, and a session
  on the light row lands, deploys and ships in the same worktree and branch, admitted ahead of work still to build. Once per
  Issue: a session that cannot land gives it back (`issue block --hand-back`) to the seat that built it. Decided: the handover
  is at the first entry into the window and only above the light row (the plan's). The light session is never moved up, so a
  builder seated with `moveUp` loses that step while it is landing: a regression the session cannot fix goes back with
  `--hand-back`. Revert: the commit (the event kind stays
  in stored timelines, so keep its schema). Count after two weeks: the lead row's share of tokens after the window, and the
  hand-backs.
- **NL76 The memory gate reads a swapout rate over at least 60 s (Issue 8156, 2026-12-18).** The admission reader sampled every
  30 s and scaled that delta tenfold to the 300 s of its ceiling, so one lead starting (205 MiB in 30 s) read as 2048 and shut the
  gate for a pass, while the minute samples the heartbeat and the aim judge scale fivefold and never saw it. The `memory` waits of
  7 to 18 December were 407 intervals of 319 queued minutes, most of them one pass long; replayed against the stored minute samples
  (`host_samples`), about 142 of those minutes stay. Now the admission's `hostReader` takes the rate against the newest sample at least
  `MIN_RATE_WINDOW_MS` (60 s) old, and reads 0 until one exists (the host loop's reader keeps the last sample, so the stored minute samples stay disjoint deltas; `FACTORY_MEMORY_RATE_WINDOW_MS`, 0 in the scenarios, which read twice on the real clock); the 5-minute window (`sustainedSwapoutMb`), the swap ceiling and the
  lead aim's 30 quiet minutes are unchanged, so a real storm still holds the gate for its length. Decided: the window is the
  minute samples' grain, not a hold-down shortened (a quiet-tail release saved nothing on the same replay). Revert: the one commit.
  Count after three days: `memory` queued minutes per day in `factory read capacity-loop` (45.6 before, aim 22.8), and no more
  swap-growth episodes than the week before.
- **NL77 The slot aim forgets the count it fell from after 30 quiet minutes (Issue 8485, 2026-12-19).** The filing's decision; it
  amends NL69's "kept until it is back". The lead aim had not passed 15 since 16 December on a quiet host: on 19 December from
  20:45 to 21:30 (Berlin) every minute of `factory.slot_shadow` read pressure level 1, swap at 7 to 10 % of RAM with no swapouts,
  load mostly 6 to 15 against a ceiling of 36, 15 leads running and 22 queued Issues held only by the aim. The slot aim stood at
  112 and kept `depressed_from` 181, a count reached on 16 December, and the lead aim kept `lead_return_to` 16. The slot aim adds
  one per five quiet minutes and a level 2 blip takes one off, so from 112 to 181 is about six hours of unbroken quiet, which the
  host never gives: the daily maximum of `lead_aim` was 25, 23, 15, 10, 20, 20 and 30 from 10 to 16 December, then 15, 15 and 15.
  NL69 was decided when the slot aim stood near 10 and the way back took minutes. Now the slot aim drops `depressedFrom` 30
  minutes after its last lowering (`lowered_at`, the stretch `LEAD_MEMORY_QUIET_MS` of NL70), so both holds of `slotHold` end and
  the lead aim drops `returnTo`. The halving, the level 2 step, the five quiet minutes per slot, the lead aim's memory episode and
  the missing ceiling of the slot aim (NL68) are unchanged. Decided: the hold ends after 30 quiet minutes, not when the slot aim is
  back; a count stored before the column existed starts its stretch at the first minute read. Revert: the one commit (the
  `lowered_at` column stays). Count after a day: whether `lead_aim` passes 15 on a quiet host, and no more swap-growth episodes
  than the day before.
- **NL95 Leads run Sonnet at medium, implementers Sonnet at low (2026-12-21; first numbered NL78, which was taken).** Sonnet 5.6 and Opus 5.6 took over the
  `sonnet` and `opus` aliases at the 5.5 prices. On third-party benchmarks Sonnet 5.6 at medium is ahead of both the old lead seat
  (Sonnet 5.5 at high) and the old strong seat (Opus 5.5 at high) for less a task than either (modelpick `docs/decisions/claude-5-6.md`).
  So the `lead` row and `member-basalt-maintainer` go from high to medium, `member-queue-manager` (Opus) from high to medium, and
  `implementer` from haiku high to sonnet low. `strong` stays opus high, and `light` stays haiku high: it passed 98.8 % of
  its first watches over the 14 days before at $0.38 an Issue. Decided on a first-day benchmark, with no coding score yet. Revert:
  `config/roles.json` in this commit. Count after a week in `factory read seats`: the lead row's first-pass rate (98.5 % before),
  its regressions per Issue (2.0 %) and its cost per Issue ($1.66).
- **NL79 A level 2 blip holds the lead aim for 10 minutes, not 30 (2026-12-22).** It narrows NL70. The owner asked for more
  throughput while 133 Issues stood ready: at 01:19Z one minute at level 2, with 49 % of the kernel's memory free, had closed the
  aim at under 5 leads for half an hour. Read from `factory.slot_shadow`, 8 to 22 December: 176 minutes took a test slot at level 2
  with swap steady; 36 were followed within 30 minutes by real trouble (swap growing, swapouts, level 4), 17 of them within 4
  minutes and 25 within 9. Past 10 quiet minutes 7 % remain, against 6 % for any half hour. In the last 7 days such blips alone
  held 984 minutes, with 56 Issues queued on average. Swap growing, swapouts and level 4 keep 30 minutes, and a blip
  inside their stretch never shortens it. Decided: the kernel's free share is no input (the blips at 40 % and more were followed
  as often as those at 25 %). A blip is stored as trouble that ended earlier, so no column is added. Revert: the one commit. Count after
  a week: no more swap-growth episodes than the week before, and fewer `aim` queued hours (1,634 in the 7 days before).
- **NL80 The strong seat runs Opus at medium (owner, 2026-12-22).** It amends NL95, which left `strong` at high. On FrontierCode 2.0
  Opus 5.6 scores the same at low, medium and high, and high costs about a third more than medium. In the first night on 5.6 the
  row's planning sessions were the largest Claude cost of all. An Opus seat filed by hand names medium too. `lead` stays Sonnet at
  medium: 70 of its first 73 watches passed (395 of 405 on Sonnet 5.5 at high in the days before) for 17 % less an Issue. No row
  runs Sonnet at high: where medium is not enough, Opus at low is the better step, for the same to a third more a task. Revert: `config/roles.json` in
  this commit. Count after a week in `factory read seats`: the lead row's first-pass rate and what a move-up to `strong` costs.
- **NL81 A repo whose incident is green again takes new work at once (2026-12-22).** The line stayed stopped until the
  incident Issue closed: over 7 days 133 of 392 held Issue-hours (34 %) had every alert up again, and of 70 incidents that
  recovered while open 7 went down again. Decided: an incident a monitor filed, with every alerted subject up and no reopening
  since the last recovery, holds no other Issue (`recovered`, read from `factory.intake_subjects`); its rank as a fix, its
  lead and its Watch are unchanged, a down or a reopening stops the line again, and one the owner filed holds until it closes
  or waits. No quiet period, because a new red stops the line again. Revert: the one commit. Count after a week: the
  `line` hours in `factory.queue_intervals` and the incidents that went down again with another Issue's merge in between.
- **NL82 Steps parked on a lock hold the cores of one, not of all (2026-12-22).** From 21:57Z to 22:39Z the mini ran at load 5 to 20
  with 5 to 11 steps waiting: six of the seven slots were wrapped `make check` and `swift test` runs at 1 MiB, each waiting for the
  host's Apple lock, and their learned cores filled the 12. The step that held the lock waited for cores, so only a 30 minute
  lock timeout moved the line. Decided: a step a minute into its run that holds under 32 MiB is parked, and of the parked ones
  only the largest need in cores and in memory still to grow counts, because a lock wakes one at a time. The slot itself stays
  taken and counted, but the parked ones take one base slot together (added on 23 December): six of them filled the base of three, so
  the Apple lock's holder counted as a step beyond it and waited for the load, 34 minutes in an hour with 19 minutes of Apple runs. Not chosen: reading each step's CPU, which needs a new field from the CLI and a column. A step whose
  sleepers all wake at once can pass the cores fit for a minute; the load rule and the memory pressure still hold. Revert:
  the one commit. Count after a week: the `cores` share in `factory.slot_waits` while the load is under 20.
- **NL83 The next land in line is proven on top of the one ahead (Issue 9801, 2026-12-23).** NL29's window holds a whole CI run
  whenever the default branch moved during the wait, so a repo landed one change per run. In the 7 days to 23 December basalt-ui held
  its window 58.5 hours over 334 landings and its leads waited 87.6 hours in line, while 19 runs inside a window were red. Now a
  waiting land runs on top of the head the land ahead is testing, and in the window that run counts when the rebased head has
  exactly the tree it was green on (`docs/operations.md` "Merging"). NL28 holds for the tree instead of the sha; NL29 and NL66
  stand: one window per repo, no merge queue service. Decided: the proof is the tree, not the files touched, since a style or token
  change breaks other files' layout tests. The land ahead changing its sha but not its tree keeps the proof, or the second in line
  would lose it each time the first one lands. Two lands at most run ahead of the lock. A base that requires a status check on the merged
  sha is left as it was (free-planning-poker: `ci`, strict), because GitHub would refuse the merge. The work tree stands on a detached
  HEAD, so a land killed there never leaves another lead's commits on the branch. Cost: a default branch whose own run is spared by the
  pull request's green run (`scripts/ci-proven.ts`) runs in full after such a merge, as after NL66's. Revert: the land commits (the
  dropped check of `merge_windows.ci` stays dropped). Count after a day: held minutes and hours waited per repo against the figures above.
  Changed on 23 December (Issue 9886): the two runs that cost paid for proved nothing, with 15 to 59 jobs queued on GitHub's 20.
  A merge on a proof of the tree now cancels the unfinished runs of the head it pushed last, as a `skipped-disjoint` merge does,
  and `proven` stands on the green `pull_request` run of the commit with the same tree. Revert: that Issue's commit.
- **NL84 The load gates never hold an Apple step (2026-12-23).** An Apple build takes the host's one Apple lock first and asks for a
  slot second, so a refusal idles every build behind the lock. In the 24 hours to 05:30Z the steps named `-apple` ran 502 minutes and
  held the lock 411 more waiting for a slot, 393 of them for the load; basalt-native-lab, with 15 leads, landed one change in 87
  minutes. They take 0.7 cores on average. Now neither the tripwire nor the load of the instant refuses an exclusive step. Memory, swap,
  the cores fit and one at a time still do. Not chosen: asking for the slot first, which parks a slot for each waiting build
  (NL82), and a second lock, because the simulators and the keychain are the host's. Cost: one more step at a load over 36. Revert: the one
  commit. Count after a day: the `load` share of `-apple` steps in `factory.slot_waits` and landings an hour in basalt-native-lab.
- **NL85 A landing that holds the merge window goes first for a test slot (2026-12-23).** Its step holds the whole merge line of
  the repo while it waits. In the 24 hours to 06:30Z steps inside a held window waited 424 minutes for a slot (basalt-ui 222
  beside 205 minutes running). `factory slot run` under `FACTORY_LANDING=window` says so; the server believes it for one step
  per project whose window is held (any project's, when the lock cannot be read), puts it first and lifts the load gates as for
  an Apple step (NL84). Memory, swap, the cores fit and the slot count still hold it. Not chosen: the same for lands proving
  ahead in line, because up to two per repo run ahead and would take the host together. Cost: more steps at a load over 36, one
  per repo. Revert: the one commit (the column stays). Count after a day: held-window slot wait under 100 minutes.
- **NL86 A change already green gets in line without another run (Issue 9921, 2026-12-23).** In the 4 days to 09:05Z on 23 December
  39 % of the hosted job minutes of software-factory, basalt-ui and free-planning-poker repeated a run for a change that was green and
  whose own diff had not changed; 260 of those runs started before the land held the window, which tests the change again. The owner:
  CI shall not run several times without need. Now `land` asks for the window on the earlier green head where the rebase is that change
  replayed with no edit (`docs/operations.md` "Merging"). Every merge is still proven on its real tree. Risk taken: a clean rebase
  that breaks a change shows in the window instead of before it (13 of the 260, some of them flakes). Cost: a base that requires a
  status check on the merged head (free-planning-poker) proves nothing ahead, so its window holds that run, and
  `make merge-disjoint` judges a longer move, so it clears less often. Revert: the Issue's commit. Count over the first 20 landings:
  CI runs per landed pull request against 2.3.
- **NL87 A queued landing is held by neither the places count nor the lead aim (Issue 9927, 2026-12-23).** The places count and the
  lead aim stop new work piling up before a slow merge window; a landing takes work out of that line, and a light session mostly
  waits, so holding it gains nothing. In the 3 days to 09:32Z on 23 December 698 landings were handed over and waited 94 hours in
  all for their light session: 70 of them over 15 minutes (56 hours together), free-planning-poker 27 (1,271 min), basalt-ui 16
  (725 min), software-factory 11 (487 min). Then issue_9405 (basalt-ui) had waited 63 minutes and issue_9706 32 for a claim, and
  issue_9896 stood behind the lead aim. Now a queued landing takes its claim whatever the places count and the aim say. Until it has one, the aim counts it as
  running unless its plan, chain or date holds it, or admission's refusal of the landing alone is its project's drain, its red
  doctor, its repo's `leads:`, its lane or its accounts' windows: those leave the count to the rest. The host-wide refusals hold a new lead alike, so no
  new lead starts in its stead.
  The places count still counts it as owed, and its demand signal is unchanged: a landing the count refuses still marks it wanted.
  A woken lead's aim gate is unchanged, so a queued landing does not hold back the place of a woken lead. Cost: a landing the aim
  admits may take a place a woken lead was next for, once. Memory, disk, boot, a paused queue, the lane, the
  account and `leads:` hold it as before; the load and the test line are not changed (the rule does not name them). Not changed:
  how the places count and the aim are computed, and the merge line's order. Decided: the count and the aim guard new starts, and a
  landing is no new start. Revert: the one commit. Count after a day: landings that waited over 15 minutes for their session.
- **NL88 A head whose CI only queues is proven on the step hosts (Issue 9897, 2026-12-23).** With the account's 20 hosted jobs
  full (95 queued at 08:31 CET on 23 December, 47 of them this repo's) a head waited 10 to 25 minutes for a CI run of 5, and
  basalt-ui's median pull request run went from 7 to 30 minutes within a day, while the VPS and the MacBook stood idle. A project
  names its full gate as steps (`checks.offMini`); after 3 minutes of queueing `land` runs them on the step hosts over the exact
  pushed head, and whichever of them and CI is complete and green first is the proof (`ci: step-hosts`). The same commands on the
  exact tree on the factory's own hosts, for its own leads' branches only, so no GitHub event can start one and the rule against
  self-hosted runners for a public repo is untouched. Never on the mini, whose load is the other bound. The queued run is
  cancelled after the merge; the default branch's run stays full and is the backstop, as after NL66 and NL83.
  `make merge-disjoint` asks for green CI on the earlier head, which this proof has not, so a head moved in the window is proven
  again there (the steps then start at the first queued read). Risk taken: a step
  host's image is not the hosted runner's, so a red there alone refuses a landing (`FACTORY_LAND_OFF_MINI=0` waits for CI).
  Revert: remove `checks.offMini` from `project.yaml`. Count over the first 20 landings: how many merged on `step-hosts`, and
  the minutes from push to merge.
  Changed on 27 December (Issue 12344): the proof is counted per step, and it had never ended a wait: about 690
  software-factory merges from 21 to 27 December, none on `step-hosts`, while its steps cost 15 to 26 CPU hours a day. It was
  all or nothing (nine steps started on one queued job, the slowest decided) and one red step refused: of 12 red scenario
  steps at least 7 were on a head whose hosted scenario jobs were all green. Now an entry names its CI jobs, only the steps
  whose jobs queue start, and a step is proven by either side. Decided: a red on a step host alone never refuses a landing,
  because more than half were wrong; a red CI job refuses as before. The job names stand in `project.yaml`. Revert: the
  Issue's commit. Count after a day: merges with `step-hosts` in `factory.merge_windows.ci`, and steps stopped before a result.
- **NL89 Several waiting lands are tested with one run (Issue 9922, 2026-12-23).** It amends NL83, which stacked two lands on the
  one ahead and gave each a run of its own. In the 4 days to 09:05Z on 23 December, 301 runs (8,686 hosted job minutes, 21 % of
  the pull request CI of software-factory, basalt-ui and free-planning-poker) were started inside a window for a change already
  green whose diff had not changed, and 270 of 301 did not come back red. While hosted runners queue such a run takes 18 to 37
  minutes and holds the whole line. Now up to four lands stack and only the top runs (`docs/operations.md` "Merging"); a red run
  halves the batch. Decided: the lands do it themselves through the files beside the line, no merge queue service (as NL83); the
  trees between are not tested one by one, since each change was green alone and the final tree is green together. Risk taken: a
  member that leaves between two merges can leave an untested tree on the default branch until the next run, and a red run costs
  up to two more runs than testing each alone would have shown at once. A base that requires a status check on the merged sha is
  left as it was. Revert: the Issue's commit. Count: `batch-tree` in `factory.merge_windows.ci` is a run saved.
  Changed on 25 December (Issue 11380): the next batch's run no longer waits for the batch ahead to merge. On 25 December 103
  basalt-ui lands waited 13.2 minutes each in line. One batch runs ahead, not more, because hosted runners are at their 40 for
  part of most hours and a red first batch wastes the second's run (about 50 job minutes on basalt-ui). Revert: that Issue's
  commit. Count after a day: mean wait and held minutes per repo (before: basalt-ui 13.2 minutes, software-factory 4.8).
  Changed on 27 December (Issue 12319): a member below the top no longer runs the whole gate again on the default branch. Of 35
  full master runs that day about 24 were such members, 8 jobs each. `proven` stands it on the top's run when the member's
  exact tree is in the green head's history and master reached the top's tree, waiting up to 3 minutes for that. Only a tree
  counts, never files or titles; a red master still runs the full gate. Revert: that Issue's commit.
  Changed on 28 December (Issue 12382): a proof of a tree outlives a move of the default branch by plan-folder files alone. On
  27 December a plan-only push under the window threw away a green batch of four with 10 lands in line. Decided: paths and
  blobs decide, never titles or authors; the plan-only push stays outside the window, where it would wait in the line; on the
  default branch this narrows 12319's "only a tree counts" by those files. Revert: that Issue's commit.
- **NL90 A finished change does not wait for the host to be calm (2026-12-23).** In the 4 days to 21:00Z on 23 December 922 landings
  were handed to a light session and stood about 1,650 minutes a day between two sessions: the leaving lead's handover, then the
  queue. NL87 had freed them from the places count and the lead aim; the load, the disk fit and the test line still held them,
  about 500 minutes a day before and 123 in the 10 hours after. A landing starts no new work: its worktree is built, and its own
  steps still queue for a slot. Now those three do not hold a queued landing; memory, the boot grace, a drain, the lane, `leads:`
  and the accounts do. And the handover has a switch, `FACTORY_LANDING_HANDOVER` (`on` by default): it saves tokens (NL75) and
  costs the wait, so it is off while tokens are plentiful and the host is the bound. Decided: a switch and no rule on the quota,
  because the owner says when that is so. Third, a step-host proof (NL88) starts once any job of the head's CI has queued for
  3 minutes: it asked that no job ran, and with nine jobs on a full account one always does, so it had not proven one merge in its
  first day. Risk taken: a red of the step host refuses a head whose CI would pass. The CI wait's own clock is unchanged. Revert:
  the one commit. Count after a day: no `load`, `tests` or `disk` interval on a queued landing, closed Issues an hour, and
  `step-hosts` in `factory.merge_windows.ci`.
- **NL91 A held load trip lets one step a minute start (Issue 10143, 2026-12-23).** The trip clears after three calm minutes, and
  until then nothing beyond the base starts, and in the base one step in five minutes. In the 7 days to 21:10Z on 23 December the
  trip was held with a load of 27 or less and a step waiting in 273 minutes, with 5.7 steps waiting and 2.3 running; the CPU stood
  idle 17 to 38 % in such minutes. Now one step a minute starts while the load reads at the release line or under; leads and the
  lead aim still wait for the three minutes. Replayed, with its limits: after such a minute the load was over 36 again within five
  minutes in 56 % of the 154 with no new step and 65 % of the 119 with one, so most of that comes from what runs already.
  Not chosen: fewer calm minutes, which releases the whole line at once (54 of 148 early releases bounced within 3 minutes). Memory,
  swap and the cores fit hold a step as before. Revert: the one commit. Count after a day: held minutes at a load of 27 or less with
  a waiter, and the minutes over 36.
- **NL92 A step learned as short does not queue (Issue 10169, 2026-12-23).** In the 48 hours to 23:20 on 23 December steps whose
  name had a p90 of at most 30 CPU seconds waited 2,666 of 11,785 slot-wait minutes; a 2-second build of one name waited 266
  minutes over 98 runs. Now a name with 5 runs on the mini in 7 days, a p90 of at most 30 CPU seconds and no peak over 2 GiB is
  granted past the line, a full set of slots, the load gate and the cores fit, two such grants at once; memory and swap hold it
  as before, and its holder takes no slot from another step and restarts no pace of the load trip. Replayed (judging each run by the runs before it): 1,221 minutes
  freed in 48 hours over 450 runs that used 118 CPU minutes; 15 seconds frees 900, 60 frees 1,466 at half again the CPU.
  Learned, not declared: no repo adds a flag. Revert: the one commit (the column stays, unread). Count after a day: waiting
  minutes of such names, and the load trip minutes.
- **NL93 A lead in its watch holds no place of its repo (Issue 10306, 2026-12-24).** In the 48 hours to 24 December 07:30 shutterflow
  (leads: 2, deploy hold 45 minutes) had 22 ships and 16.8 watch hours against 37.1 lead hours, 83 queued hours waiting for a claim,
  and 43 of 43 watches in 7 days ended in a close. The repo's `leads: N` (and a lane's cap) now counts leads that build: the claim
  of a watching Issue stays, so memory, load, disk, account and lead-aim counts still see its running session, but admission
  skips it (`buildingClaims`). A watch that fails, or a note that gives the lead work, makes it count again at once: it resumes
  without a wait and no new lead is admitted until the repo is back within its limit. The limit and the watch length stay. This
  reading of `leads: N` is this Issue's, not the owner's words. Revert: the one commit (drop `buildingClaims`).
- **NL94 A step learned as short may take 60 CPU seconds (2026-12-24).** NL92 set the limit at 30. In its first 9 hours live the
  names just over it waited most: `basalt-ui build` (p90 49 CPU seconds over 7 days, usually a 12 second run) waited 405 minutes
  in 10 hours over 150 runs. Replayed over those 9 hours, each run judged by the runs before it: 45 seconds frees 78 waiting
  minutes, 60 frees 174 over 192 runs that used 39 CPU minutes, 90 frees 177. The two places, the 2 GiB, and the hold by memory and
  swap stay. Revert: the one constant (`SHORT_STEP_CPU_S`). Count after a day: waiting minutes of names with a p90 of 30 to 60 CPU
  seconds, and the load trip minutes.
- **NL96 A lead's Rust builds take a third of the cores (Issue 11572, 2026-12-26).** The mini is full most of the day (about 10
  of 12 cores busy, one-minute load p50 30, p90 57, max 169 over 24 hours against a ceiling of 36). The load gate holds new
  leads and steps beyond the three base slots; it stops nothing that runs, and each cargo build took all 12 cores. In the
  minutes over load 72 the compiler cache server and its `rustc` used 1.22 cores against 0.11 in minutes at or under 36, the
  largest rise of any group. A lead's terminal now sets `CARGO_BUILD_JOBS`, `RUST_TEST_THREADS` and `NEXTEST_TEST_THREADS` to
  4; a project's `env` still wins, and a step on a step host does not get them. Cost: a lone cold build on an idle mini is
  slower. Not taken: a lower load ceiling (the running work is what exceeds it). The largest single spike (289, 24 December
  21:00 to 00:00Z) was the owner's own sessions, which no admission rule holds. Revert: the one constant (`BUILD_FAN_OUT`).
  The stated ceiling for a day with a full queue: one-minute load at or under 72 (6 per core) in 99 % of its minutes (96 % in
  the 24 hours to 26 December 09:50Z). Count after a day: that share, and the slowest Rust checks.
- **NL97 The slot aim is lowered from the slots in use and climbs back to them in minutes (Issue 11890, 2026-12-26).** It
  narrows NL68, NL69 and NL77; what counts as trouble is unchanged. On 26 December the aim stood at 79 with 7 slots held when
  swap began to grow at 10:24Z: five halvings passed before it was under 7, after which it fell to 1, climbed one slot per five
  quiet minutes (2 at 11:50) and steps waited 304 minutes for a slot in an hour on a mini 64 % idle. Now the first lowering of an
  episode starts from the smaller of the count and the slots held on the mini, never under the base slots; below that count two
  quiet minutes add a slot (110 s, so a minute sample read early costs no third minute); above it five, as before, and never past
  held plus waiting plus 4. `depressed_from` now keeps the count the aim bound at, so the lead aim's slot hold ends once the slots
  in use before the trouble are back. Replayed over 10:20 to 11:50Z with the recorded signals: 6 at 10:21 (old 77), 3 at 10:24
  (old 38), 4 again at 11:50, seven minutes after the last swap minute (old 2). Decided: the floor at the base slots, so a level 2
  with no step running does not leave one slot. Known cost: a lone level 2 now binds (the old count sat far above the slots held),
  and above the count the episode began at the climb stays slow. Revert: the one commit. Count after a day: mini step wait for
  slots and minutes at pressure, before and after.
- **NL98 The slot aim comes back within minutes after a level 2 alone (Issue 11964, 2026-12-26).** It narrows NL97. Since NL97
  one minute at pressure level 2 with swap steady cuts the aim to the slots in use less one, however high it stood, and above
  that the climb is one slot per five quiet minutes. On 26 December the aim went from 18 to 5 at 16:20 local with 6 steps held
  and 7 waiting, and four more such minutes held it at 3 to 5; steps waited 187 minutes for a slot in the hour (10 the hour
  before) on a mini 30 to 52 % idle in several of them, with swap at 11 % throughout. Over seven days of
  `factory.slot_shadow`, 28 of 164 such minutes (17 %) were followed by swap growth or level 4 within 30 minutes, 12 within 5.
  The cut stays; after two quiet minutes the aim goes back in one step to the smaller of the count before it and the slots held
  and waiting plus 4, waiter or not, with the load tripwire clear. Decided: a level 2 after the count came back takes a slot off
  again even within five minutes, or the returned count would leave that minute unanswered. Growing swap, swapouts and level 4
  drop the stored count, halve from the slots in use and climb as before. Revert: the one commit (the two columns of
  `slot_aim` may stay). Count after a day: mini step wait for slots, and blips followed by swap growth within 5 minutes.
- **NL99 The slot aim climbs one slot a minute once memory has been quiet for five (Issue 12072, 2026-12-27).** It narrows NL97.
  On 27 December from 02:18 to 02:46 local the aim stood at 1 to 5 with 4 to 13 steps waiting and a load of 4 to 24 in most
  minutes; in the 24 hours to 02:46 at least two steps waited for 138 minutes with the load under 27 and every slot held, 15
  hours of step waiting. In `factory.slot_shadow` of 20 to 27 December (10,029 minutes), of 32 episodes of halving or level 4,
  counted from the fifth quiet minute, trouble came back within 10 minutes once and within 30 minutes 4 times (12 %); any 30
  minutes of that week hold such trouble in 11 %, so past five quiet minutes the caution buys nothing (after three, 9 of 37).
  The first five quiet minutes stay as before. From then on (`calm_since`, which a climb does not restart) each quiet minute
  adds a slot while a step waits, up to the slots held and waiting plus 4; level 2, swap growth and swapouts start the five
  again, and the load tripwire holds the climb. One a minute and not one step back to the old count, so each new step shows its
  memory before the next one starts. The halving, the level 2 cut, the load gate and the lead aim are unchanged. Revert: the one
  commit (the column may stay). Count after a day: mini step wait for slots, and fast climbs followed by swap growth within 5 minutes.
- **NL100 A pull-request repo's wait is judged against a turn (Issue 12428, 2026-12-28).** NL73 judged the median wait of the last five merges against the mean hold of every merged window. Since landings are proven in batches most windows are held for seconds, so software-factory's mean hold was 4.3 min against a turn of 9.2 min (the mean of the windows that waited for a run). A landing waiting for one batch run was then "over two holds": on 27 December the count went from 22 to 8 in a day, and a wait of up to 94 min took it further down. Now `mergeFigures` also returns `turnMinutes` (the mean hold of the windows held 2 minutes or longer in the seven days, null when there are none), and `placesStep` judges the wait against it, or against the mean hold where the turn is null. Over two turns: one less. Under one turn with an Issue that wants a place: one more. Under a quarter of a turn: two more, never above `leads:`. The step down stays one an hour with its rule of two units, the seven-day figures stay the base, and `slowPush` and `pushStart` keep the mean hold of all windows. Decided: two minutes separates the two kinds of hold (a window entered green takes seconds, one that waits for a run takes 4 minutes or more). Revert: the one commit; `placesStep` then judges the wait against `holdMinutes` alone, as NL73 did.

- **NL101 Layout work and the telemetry-lint probe start on the lead row (Issue 12501, 2026-12-28).** It narrows NL38 and NL40.
  Measured over 2,646 light first attempts of the 30 days to 2026-12-28, "blocked" being out of depth, a block, a stall or
  a refused ship: 258 (9.8 %). On triage's `small` and the checklist, 446 of 2,161 name layout and ended blocked at 16.4 %
  against 9.0 % for the rest; the telemetry-lint probe ended blocked 5 of 12 times. Without both, the same attempts read
  180 of 2,188 (8.2 %). Not added, as the sample does not bear them out: several behaviours in `change` or `acceptance`
  (7 % blocked against 12 % without), design words and investigation or telemetry words (no stable gap). The words were
  picked on the figures they are reported on, so expect a smaller gain ahead. Cost: about 17 % of light attempts move to the
  lead row, five in six of which light would have finished. Decided: layout is read from words (`layoutWork`, contract
  package), not from paths: a `.tsx` path predicts less (13 % against 10 %). Revert: the one commit.


- **NL102 A single jump holds the lead aim for 10 minutes, not 30 (Issue 12811, 2026-12-29).** It narrows NL70. The filing's
  decision: the 30 minutes are for memory that goes on. A jump is one minute of swapouts over the ceiling with swap not
  growing and no level 4, and it opens an episode only when no trouble came in the 30 minutes before it. Read from
  `factory.slot_shadow` and `factory.host_samples`, 15 to 29 December (20,097 minutes, the store's 14 days):

  | Replay, 15 to 29 December | Figure |
  |-|-|
  | Real memory episodes (swap growing, swapouts over 2,048 MB, level 4) | 70 |
  | Jump minutes | 11: 2 open an episode; 9 follow trouble within 30 minutes |
  | Returns after the 2 jumps that open an episode | after 122 and 1,195 minutes; none within 30 |
  | Returns of the 64 closed episodes that do not start with a jump | within 10 min 7, 11 to 30 min 12, after 30 min 45 |
  | Base rate: trouble within 30 min after any quiet minute | 8.9 % (7.9 % once quiet 30 min) |
  | Base rate: trouble within 10 min after any quiet minute | 3.2 % |
  | Still quiet after 30 min: trouble within the next 30 | 7 of 50 (14 %) |
  | Held minutes of the 30-minute hold, all 20,161 minutes | 2,000 |
  | Minutes a 10-minute hold on the 2 jumps frees | 40, none with trouble in them |

  The 30 minutes stay for trouble that goes on: 12 of the 64 returns came at 11 to 30 minutes, and 14 % of the episodes still
  quiet after 30 minutes returned within the next 30 (base 7.9 %). The jump's 10 minutes rest on two events, with no trouble
  within 30 minutes after either: a reversible default to count, not a proof. Decided: `episodeAt` holds a single jump (swapouts over the
  ceiling, swap not growing, no level 4, and no trouble in the 30 minutes before, a blip included) 10 minutes, as a blip is
  (`LEAD_SHORT_QUIET_MS`, NL79); swapouts within 30 minutes of trouble, swap growing and level 4 hold 30. The episode stores
  when its hold ends (`lead_episode_until`, migration 1259). Revert: the
  one commit (migration 1259's column stays). This does not cure `ramp`. The 29 December episode (07:09 to 07:12) was swap
  growing, so its 30 minutes are unchanged; the count there stayed under 21 until the episode ended at 07:51, which the replay
  test in `lead-aim.test.ts` shows. The recorded count went back to 21 at several minutes inside that episode (07:19 to 07:20,
  07:24 to 07:37, 07:40 to 07:44), which the hold does not explain: the aim's own waiting count is not stored, and the test
  takes the queue for it. Count after three days: hours a day named `ramp` in `factory read limits`, and swap-growth episodes
  a day against the three days before.

- **NL103 The 30-minute hold stays for a burst that has ended (Issue 12912, 2026-12-29).** It takes NL102's replay one step on and decides no change. The question: can a swap burst that is over (swapouts back to 0, swap in use flat or falling) free the lead aim before its 30 minutes? Read from `factory.slot_shadow`, 15 to 29 December (19,713 quiet minutes). Definitions: a burst is a memory episode that starts with swap growing (`swap_growing`, 53 of 55 episodes; the 30-minute merge of trouble minutes, as `episodeAt` holds them). Its end is the last minute of the first contiguous run of trouble. Ended for N: each of the N minutes after that end has no swapouts and swap in use no higher than at the end. Going on: one of them has swapouts or swap above the end's level. A return: in the minutes after N up to 30 after the end, level 4, swapouts over 2,048 MB, or swap above the end's level.

  | Replay, 15 to 29 December | Bursts | Returns after N, up to minute 30 | Freed quiet minutes: trouble within 30 min after | Held minutes: Issues waiting, count binding, tripwire clear |
  |-|-|-|-|-|
  | N 3, ended | 46 | 8 of 46 (17 %) | 1,195 at 18 % | 487 (99 with trouble) |
  | N 3, going on | 5 | 2 of 5 | 128 at 15 % | 29 (4) |
  | N 5, ended | 46 | 8 of 46 (17 %) | 1,103 at 18 % | 443 (94) |
  | N 5, going on | 5 | 2 of 5 | 120 at 14 % | 25 (4) |
  | N 10, ended | 42 | 6 of 42 (14 %) | 806 at 16 % | 308 (65) |
  | N 10, going on | 7 | 1 of 7 | 136 at 24 % | 15 (1) |
  | Base: trouble within 30 min after any quiet minute | | | 9.3 % of 19,713 | |

  Bursts missing a minute in their window are left out (2, 2 and 4). Sensitivity, every contiguous run of trouble as a burst (70 start with swap growing): the ended group returns 19 % at N 3 (11 of 59), 19 % at N 5 (11 of 58) and 18 % at N 10 (9 of 51). NL102's base read 8.9 % on its own window; the 30-minute merge here gives 55 episodes where its "70 real memory episodes" does not reproduce. "Issues waiting" is the slot aim's `waiters`: the queue of Issues is not stored per minute. Of the returns at N 5, the 8 came 7 to 30 minutes after the burst's end, spread over the window. Read: no N gives an ended burst a return rate near the base, and the ended group returns about twice as often as a quiet minute (an 8 of 46 range of 9 % to 31 %, so the base sits at its bottom edge). `ramp` is not cured by this. Decided: no code change; the 30 minutes hold for every swap-growth burst, ended or not. Revert: none (no code changed). Count after three days, as decided: hours a day named `ramp` in `factory read limits`, and bursts over the 2,048 MB ceiling a day against the 8 of the 24 h to 29 December 18:03Z.

- **NL104 No single factory cause leads the bursts over the swapout ceiling (Issue 12944, 2026-12-29).** It answers NL103's read before any change to admission: what grew in each burst of the stored minutes. Read from `factory.host_samples` (swapouts over 2,048 MB in 300 s), `factory.host_class_samples` (per minute: class, repo, step, Issue, tenant) and `factory.host_process_samples`, 15 December 23:40 to 29 December 19:25. A burst is a run of minutes over the ceiling with no gap longer than 5 minutes. That gives 61 bursts, and the eight of NL103's 24 h to 29 December 18:03Z are rows 51 to 58 (23:22 and 23:39 on 28 December stay apart). The base is the last minute with class samples up to 5 minutes before the burst's first minute; the peak is the minute with the largest summed footprint from there to the burst's last. Each key's rise is taken on that one peak minute, so the rises add up. A first version took each key's largest rise over the window: the keys then came from different minutes and summed to more than the 32 GiB of RAM, so it is not used.

Findings. The peak minute's rise is carried by owner or system processes in 26 of 61 bursts, by one factory step in 17, by several steps in 5, by leads in 6, by tenant or factory processes in 3, mixed in 3, and 1 has no base (burst 32). No cause explains half of the 61 (31), so the rule for a cause here or in another repo does not apply, and nothing changes in admission. The step causes spread over five repos (the top key's repo is basalt-native-lab in 10 bursts, shutterflow in 5, basalt-ui in 5, software-factory in 3, work-repo-1 in 1), and none repeats enough to count as one cause. At the peak, a burst starts a median of 2 steps and 1 lead against its base. The largest single rise of a named step is 15,406 MiB on 21 December at 11:11 (burst 11: basalt-native-lab, a dataset manifest).

Not named by the stored rows: on 26 December the system class rises from about 6,000 MiB to 20,000 to 25,000 MiB between 19:37 and 19:53 (bursts 37 to 41, from 19:35 to 22:50, each lift the total by 9,000 to 14,000 MiB). The process rows keep only the 15 largest per minute and the growth-flagged ones, and none of them names that rise. The owner class exceeds the 32 GiB of RAM on 15 December (a daily maximum of 111,648 MiB) and on other days peaks near 24,000 MiB, so its footprints double-count shared memory: they bound who holds memory, they do not measure it. Burst 1 (106,495 MiB) falls in the first samples and is not evidence. A rustc process of 3,852 MiB has no repo or step name from 16:51 on 29 December (bursts 57 to 61): the collector did not match it to a slot run, so the step key is empty. That is a labelling gap for a follow-up, not repaired here.

Gaps, named: no class sample at 17 December 12:56 (burst 6, one minute), at 24 December 21:47 (burst 29) and 22:09 (burst 30), and from 23:05 to 23:14 on 24 December (burst 32: no base, host memory unreadable at 23:11, so its rise is not measured).

Read: the bursts over the ceiling come from several causes. Owner and system processes carry the most bursts (26); the largest rise of a named step is 15,406 MiB (burst 11), and no single cause reaches half. `ramp` is not cured by this: no code changed. Decided: no code change; the count NL103 set stays the test (hours a day named `ramp` in `factory read limits`, and bursts over the ceiling a day: 61 in 15 days, about 4 a day, against the 8 of the 24 h to 29 December 18:03Z). Revert: none (no code changed).

  | Burst start (UTC) | Peak | Rise (MiB) | Carried by | Largest rise at the peak (MiB) | New steps / leads |
  |-|-|-|-|-|-|
  | 12-15 23:40 | 23:47 | 106495 | owner or system | owner 105127 | 1 / 3 |
  | 12-16 01:01 | 01:00 | 2451 | mixed | owner 897 | 3 / 0 |
  | 12-16 03:03 | 03:02 | -1741 | one step | step basalt-ui basalt-ui unit-fast 616 | 1 / 1 |
  | 12-16 23:00 | 23:00 | 7287 | owner or system | system 3536 | 1 / 1 |
  | 12-17 11:00 | 10:59 | 7375 | owner or system | system 4034 | 2 / 2 |
  | 12-17 12:57 | 12:54 | 1502 | one step | step work-repo-1 import-dashboard ui gates 2830 | 1 / 1 |
  | 12-17 13:03 | 13:02 | 7117 | owner or system | system 9033 | 0 / 0 |
  | 12-18 02:21 | 02:22 | 8979 | owner or system | system 10116 | 1 / 0 |
  | 12-19 02:27 | 02:25 | 477 | tenant or factory | tenant 393 | 0 / 0 |
  | 12-20 17:11 | 17:07 | 2285 | leads | lead software-factory #8830 1303 | 0 / 0 |
  | 12-21 11:10 | 11:11 | 16112 | one step | step basalt-native-lab dataset manifest 15406 | 4 / 4 |
  | 12-21 11:30 | 11:30 | 2939 | owner or system | system 1872 | 0 / 0 |
  | 12-21 19:16 | 19:15 | 4036 | owner or system | system 2419 | 4 / 2 |
  | 12-22 00:34 | 00:34 | 1422 | owner or system | owner 1482 | 1 / 1 |
  | 12-22 01:02 | 00:59 | 175 | owner or system | owner 794 | 1 / 0 |
  | 12-22 02:32 | 02:32 | 9179 | owner or system | owner 10024 | 4 / 1 |
  | 12-22 08:54 | 08:53 | 1352 | owner or system | system 2023 | 10 / 1 |
  | 12-22 13:21 | 13:20 | 5916 | owner or system | system 7525 | 5 / 2 |
  | 12-22 14:12 | 14:11 | 5791 | owner or system | system 3932 | 2 / 3 |
  | 12-22 21:57 | 21:57 | 2970 | one step | step basalt-ui browser suite 2124 | 10 / 2 |
  | 12-23 20:46 | 20:46 | 9623 | one step | step shutterflow shutterflow check-changed 4014 | 4 / 3 |
  | 12-23 22:13 | 22:13 | 6203 | one step | step basalt-native-lab basalt-native-lab-build 2348 | 7 / 2 |
  | 12-23 22:41 | 22:41 | 9976 | one step | step basalt-native-lab #10080 3851 | 5 / 0 |
  | 12-24 02:52 | 02:51 | 6150 | one step | step shutterflow check-changed 3345 | 6 / 1 |
  | 12-24 05:09 | 05:09 | 9482 | owner or system | owner 3538 | 7 / 0 |
  | 12-24 11:08 | 11:07 | 5225 | owner or system | owner 6249 | 2 / 1 |
  | 12-24 11:36 | 11:35 | 4417 | tenant or factory | owner 2825 | 5 / 4 |
  | 12-24 21:28 | 21:27 | 9582 | steps | lead shutterflow #10479 3717 | 1 / 0 |
  | 12-24 21:48 | 22:02 | 7328 | owner or system | owner 8295 | 1 / 1 |
  | 12-24 22:14 | 22:13 | 2513 | owner or system | owner 2106 | 0 / 0 |
  | 12-24 22:19 | 22:22 | 1050 | owner or system | owner 1993 | 0 / 0 |
  | 12-24 23:16 | 23:15 | n/a | no base | owner 18519 | 1 / 6 |
  | 12-26 08:54 | 08:54 | 6842 | steps | step basalt-ui basalt-ui browser tier 3141 | 6 / 5 |
  | 12-26 10:24 | 10:31 | 13418 | steps | step basalt-native-lab #11826 4763 | 3 / 2 |
  | 12-26 11:24 | 11:23 | -1253 | leads | lead shutterflow #11830 3677 | 1 / 0 |
  | 12-26 11:40 | 11:40 | 6888 | one step | step basalt-native-lab #11826 5860 | 1 / 0 |
  | 12-26 19:35 | 19:35 | 13113 | owner or system | system 13259 | 2 / 0 |
  | 12-26 20:47 | 20:47 | 12680 | owner or system | system 10136 | 3 / 2 |
  | 12-26 21:28 | 21:28 | 9196 | owner or system | system 11706 | 3 / 2 |
  | 12-26 22:34 | 22:34 | 13712 | owner or system | system 10881 | 4 / 0 |
  | 12-26 22:48 | 22:47 | 14321 | owner or system | system 13530 | 2 / 0 |
  | 12-27 01:13 | 01:12 | 9005 | owner or system | system 9756 | 3 / 0 |
  | 12-27 09:09 | 09:09 | 1777 | mixed | system 665 | 4 / 1 |
  | 12-27 10:37 | 10:36 | 5553 | steps | step basalt-native-lab #12128 2567 | 7 / 0 |
  | 12-27 12:06 | 12:06 | 6153 | leads | lead shutterflow #11981 3596 | 2 / 0 |
  | 12-28 06:52 | 06:51 | 5814 | owner or system | owner 4908 | 1 / 2 |
  | 12-28 10:23 | 10:23 | 2217 | leads | lead basalt-native-lab #12464 3808 | 3 / 1 |
  | 12-28 11:11 | 11:09 | 3216 | one step | step software-factory software-factory test 2140 | 2 / 0 |
  | 12-28 11:24 | 11:24 | 5293 | one step | step basalt-native-lab #12007 3133 | 1 / 2 |
  | 12-28 12:06 | 12:06 | 6203 | leads | lead basalt-native-lab #12559 5336 | 2 / 2 |
  | 12-28 23:22 | 23:21 | 3486 | owner or system | owner 4733 | 1 / 0 |
  | 12-28 23:39 | 23:35 | 1765 | one step | step basalt-ui basalt-ui unit-fast 2143 | 1 / 0 |
  | 12-29 01:32 | 01:32 | 4672 | leads | lead basalt-ui #12649 865 | 5 / 1 |
  | 12-29 07:09 | 07:09 | 7810 | one step | step basalt-native-lab #10554 5654 | 3 / 2 |
  | 12-29 08:23 | 08:22 | 2183 | mixed | system 2288 | 8 / 2 |
  | 12-29 14:08 | 14:07 | 2292 | one step | step software-factory software-factory test 2275 | 5 / 0 |
  | 12-29 16:51 | 16:51 | 8095 | steps | step (unnamed) 3852 | 4 / 0 |
  | 12-29 17:38 | 17:37 | 1085 | tenant or factory | tenant 2764 | 2 / 3 |
  | 12-29 18:21 | 18:21 | 8885 | one step | step (unnamed) 3851 | 5 / 5 |
  | 12-29 19:02 | 19:02 | 6414 | one step | step (unnamed) 3852 | 5 / 4 |
  | 12-29 19:24 | 19:24 | 5577 | one step | step (unnamed) 3852 | 1 / 0 |

- **NL105 A lead whose tests run on another host passes a full mini (Issue 13159, 2026-12-30).** The test line and the lead aim are the mini's and held every start, also of work that tests elsewhere: on 30 December the mini stood at 100 % with the VPS at 3 % and the MacBook idle. A repo runs away when at least 0.5 of its step CPU of the last 7 days ran off the mini, over 20 measured runs or more, in raw seconds (a VPS second does about a third of a mini second's work; software-factory, basalt-ui and argo stood at 0.66 to 0.75, every Apple and Rust repo under 0.25). Its lead passes the test line, and the lead aim by at most four, while a host that takes the project serves, answered within two minutes, has 4 free cores by the reading placement uses and is not one placement would refuse outright: held after start faults, every offered slot taken or production under pressure (`runs-away.ts`, `hostRefusal`). A trouble step-down of the lead aim no longer raises it toward the leads running, so the leads above the aim never become the aim. The pace, memory, the load tripwire, disk, the repo's places and the accounts hold it as before. Four: a lead's processes outside its steps took 0.25 GiB (p90 0.34, 24 hours), and a software-factory lead about 0.3 mini cores with the steps that stay home. Decided: no start above the aim while a woken lead waits for a place, so the leads above it drain toward that lead and do not keep its place for good. Since Issue 13236 (same day) a lead with no such host counts up to four running away leads out of the aim: until then every place freed between the aim and four above went to the next away lead, so no Shutterflow, Iris or Apple lead started in the two hours after this shipped. The total stays at the aim plus four. Revert: the one commit.
- **NL106 A lead that only waits takes no place of the lead aim (Issue 13067, 2026-12-30).** It adds to NL93 (a lead in its watch holds no place of its repo) and leaves NL102 as it is. On 29 December leads that had ended their turn and waited for GitHub's checks or the merge line held 83 of 360 lead hours (23 %): no processor, yet each counted in the leads the host aims at. A lead rests when its Issue is working, the newest hook event of its last attempt is a `turn_ended` at least 60 seconds old, and no slot row's directory is its worktree or below it (held or asked for). Admission, a woken lead's gate, the minute pass of the aim and the queue manager's host check count the claims without the resting ones (`countsForAim`). Memory, load, disk, the accounts, the pace, the repo's places and lanes and the test line keep every claim. A lead whose land ends begins a turn and counts again; the count may then stand over the aim, and only new leads wait. Decided: no date and no verdict of another change is awaited (the owner, 30 December: throughput to the maximum), so the hours named `ramp` then have several causes. Before, the 72 hours to 30 December 08:55Z: `ramp` in `factory read limits` 6 hours on 29 December and none on 28 (1 of 7 judged hours so far on 30); swapout bursts over 2,048 MB in 300 s (`factory.host_samples`, a gap over 5 minutes starts the next) 4, 9 and 18 in the three 24-hour windows, oldest first, and no lone jump of NL102; hours in `ci` and in the merge line summed over ships (`factory read way`) 62.8 and 28.4 in the last 24 hours, 62.1 and 37.6 a day over 7 days. Count three days after it is live: `ramp` under 2 of 22 hours, bursts not above 11 a day (the mean before, 10, plus one). More: revert. Revert: the one commit.
- **NL107 Off the mini is the default for the owner's own repos; staying needs a reason (Issue 13228, 2026-12-30).** A step host's `projects` takes `*`: every followed repo whose own committed `project.yaml` does not say `work: true` (the NL18 rule, so a repo without that file fails closed). A hand-kept list left each new repo on the mini until somebody noticed. A repo stays by saying `where: mini` with `why`, on one step or on `steps.defaults`; trial, bench, red confirmation, the Apple rule and `needs` are unchanged. Work repos stay on the mini. Revert: name the repos in `projects` of `FACTORY_STEP_HOSTS` again.
- **NL108 A lead whose land waits takes no place of the lead aim (Issue 13332, 2026-12-30).** It widens NL106: most leads wait for CI, the merge line or the window inside an open `factory land` call, so their turn never ends and they counted (446 lead hours in such calls in the 7 days to 30 December 10:43Z, against 224 after an ended turn). A lead now also rests while its land stands in the merge line, holds the window or waits for CI, unless a step of its worktree holds or asks for a slot. The land marks its CI wait itself (an entry in `<project>.ci.waits` beside the merge line, written and removed by `ci()`), and the server reads all three marks with ps and lsof outside the transaction, within 3 seconds; a host that does not answer rests nobody. A mark older than 2 hours rests nobody, so a hung call gives its place back. `factory read at-work` says `Waiting for CI` for such a lead. Decided: rebase, guard and unslotted local checks inside the window count as waiting (short, and the slotted ones are caught by the slot rule); `factory read now` keeps counts per product only, so the lead is shown in `read at-work`. This lands inside NL106's three-day read, so that read now covers both changes: the revert rule there applies to the two together, this one first. Before: by the turn-ended rule 1.3 resting leads at the mean (224 h in 7 days), with 2.7 places more spent waiting inside calls. Revert: the one commit.
- **NL109 A second CI run that only follows a rebase does find real breaks (Issue 13630, 2026-12-31).** Plan row `inside:in-first-green`, a replay of the 14 days from 17 December 18:00 to 31 December 18:00 UTC. No code and no rule yet. Leaving out the second CI run after a rebase with no new work is not safe as a general rule, because real breaks in such runs exceed the 1 % bar: 1.27 % in software-factory and 4.21 % in basalt-ui. In software-factory, 60 of 553 cases were red (27 flaky, 26 with the same test red on another branch or on master, 7 real, of which what the rebase brought in explains 3). It gets under 1 % (0.71 %, 3 of 422) only without cases that touch a tests/e2e helper. That is a thin split: the 3 clashes left are unexplained ones, and the helpers did not cause #1783 or #2666, two of the explained ones it removes. In basalt-ui, 33 of 546 were red (3 flaky, 7 machine, 23 real, 21 explained, including 19 exact size or line budgets that two changes overran together). It gets under 1 % (0 of 22) only without any shared file, which frees 22 lands and 211 CI minutes in 14 days.

  software-factory already skips this run for the narrowest set: NL66 (`make merge-disjoint`, live since 3 December) clears a rebase with no file in common and no shared file, which is exactly the 48 cases with no file class (471 CI minutes). Those are not new savings, and 1 of them is a clash (#1868, unexplained, 2.08 %). The other 505 hold 6 clashes (1.19 %). basalt-ui has no such rule; its 21 cases with no file class (191 minutes) held none. Read literally, the table of plan row `inside:in-first-green` says a wider rule is worth building with one class kept out (tests/e2e helpers in software-factory, `SHARED_FILES` in basalt-ui). Whether to widen NL66, add it to basalt-ui or leave both as they are is the plan's next decision. Any rule must also hold that nothing goes live before master's own run is green, since `scripts/deploy.sh` ships the newest master without asking CI, and that an unproven change does not hold the deploy lock. NL66 does not hold the first by itself: it accepts a merge while master's run is still running.

  | Figure | software-factory | basalt-ui |
  |-|-|-|
  | cases (pull requests) | 553 (463) | 546 (470) |
  | red cases | 60 | 33 |
  | flaky / shared / machine / clash | 27 / 26 / 0 / 7 | 3 / 0 / 7 / 23 |
  | clashes explained / unexplained | 3 / 4 | 21 / 2 |
  | reds without a readable log | 1 (#1834, flaky) | 1 (#2260, machine) |
  | real clashes | 1.27 % | 4.21 % |
  | heads left out, own work changed | 718 | 367 |
  | CI minutes of all cases (median per case) | 4885 (7.8) | 5690 (7.6) |

  Cases with each file class, and the share left when that class is kept out:

  | Kept out | software-factory: cases with it, then clashes / cases left | basalt-ui: cases with it, then clashes / cases left |
  |-|-|-|
  | `SHARED_FILES` of `scripts/merge-guard.ts` | 492, 1 / 61 = 1.64 % (592 min) | 524, 0 / 22 = 0 % (211 min) |
  | `packages/contract` | 373, 3 / 180 = 1.67 % (1602 min) | 0, 23 / 546 = 4.21 % |
  | tests/e2e helper | 131, 3 / 422 = 0.71 % (3800 min) | 0, 23 / 546 = 4.21 % |
  | a file both sides changed | 126, 5 / 427 = 1.17 % (3809 min) | 60, 21 / 486 = 4.32 % |
  | all four | 1 / 48 = 2.08 % (471 min) | 0 / 21 = 0 % (191 min) |

  Real clashes in software-factory. Explained: #1783 (`make check-quick`, `docs/hygiene.md` stale), #2666 (`apps/console/test/policy.test.ts`, "every root the stream feeds has a pace"), #2786 (`tests/e2e/artifact-occurrence.e2e.ts`, the comment on the second and third occurrence). Unexplained: #1837 (`tests/scenarios/clients/replay.test.ts`, Iris `GET /v1/stream`), #1860 (`apps/cli/test/hook.test.ts`, the 300 ms server, took 964), #1868 (`tests/scenarios/restart-wait.test.ts`, the server exited before it answered), #2201 (`apps/cli/test/plan-put.test.ts`, "two at once land both rows", a git ref lock).

  Real clashes in basalt-ui; a budget gate names no test, so the gate stands for it. Explained: `check-budgets` in #2265 #2281 #2282 #2286 #2310 #2390 #2391 #2395 #2401 #2417 #2561 #2573 #2599 #2602 #2963; the astro-matrix budgets in #2371 #2425 #3103; the site budgets in #2723; the site's `basalt-ui doctor` in #2397; `scripts/unit-select.real.test.ts` ("the shot tests") in #2547. Unexplained: #2744 (`tests/layout/sheet-scroll-webkit.layout.test.ts`), #3102 (`kit-expr12-focus.browser.test.ts`). Its 7 machine reds are installs and commit ranges: #2472 #2566 #2567 #2569 (`bun add` or `npm` refused a young or missing version), #2432 #3092 (commitlint, invalid revision range) and #2260.

  How the figures were made. A head is a commit a `ci` run of a pull request ran on. A is the pull request's first head with a green run; a case is a later head B, first queued after that green, with a finished run, another merge base with master, and `git range-diff <baseA>..A <baseB>..B` all `=`. A case is red when any attempt on B was red. Classes, first fit: flaky (a later attempt of the same run was green), shared (the same file and test name red on another branch within 24 hours either way), machine (no test named and only setup or install steps failed), clash. Then each clash by hand against `git diff <baseA> <baseB>`; the six commit range and install reds moved from clash to machine there. A gate that names no test (a budget) cannot show as shared. Runs and test rows, read from the factory database:

  ```sql
  select repo,run_id,run_attempt,event,workflow,head_branch,head_sha,queued_at,started_at,finished_at,conclusion
    from factory.ci_runs where repo in ('software-factory','basalt-ui')
    and lower(workflow) not in ('deploy','pr commenter','newest peers','security','pages','diag')
    and finished_at >= '2026-12-17 18:00:00+00' and finished_at < '2026-12-31 18:00:00+00';
  select repo,run_id,run_attempt,job,file,name from factory.ci_failed_tests where repo in ('software-factory','basalt-ui');
  ```

  Pull requests are `gh pr list --state all --json number,headRefName,createdAt`; a red run with no test row was read from its job log (`gh api …/actions/jobs/<id>/logs`). The ledger keeps 30 days (`CI_LEDGER_KEEP_DAYS`), so the queries give these counts until 16 January 2027. The scripts, the hand verdicts and every red case are a report on Issue 13630.

  Decided: this Issue builds no rule and widens none; the figures are the input of that decision. Revert: drop this entry.

- **NL110 While a repo has a batch, a pull request runs the tests its change can break, and a clean rebase gets no second run (Issue 14375, 2027-01-01).** Plan row `landing:ld-quick`. It widens NL66 and accepts what NL109 measured (1.27 % of rebased runs here hold a real break), because the batch runs every test on master. The pull request stays the carrier. `scripts/ci-proven.ts` picks the jobs (`scripts/ci-jobs.ts`, `scripts/affected.ts`), `land` asks for an exact replay of the green head (`cleanRebase` in `apps/cli/src/land.ts`), and the push of such a merge runs `static` alone. Decided: clean means git alone replays the green head into the same tree, so a renumbered migration or a regenerated file still waits for CI. Until plan row `ld-green`, a deploy ships the newest master before its batch has tested it. Revert: set the repo variable `CI_FULL_ON_PR` for full pull request runs; remove `batch` from `project.yaml` for all of it.

- **NL111 A red batch stops the lands only after two hours, and the change is asked back after half an hour (Issue 14415, 2027-01-01).** Plan row `landing:ld-red`. It narrows NL28 for a repo with a `batch`: about one batch in five may be red, so the others go on, but not for ever. `factory land`, `make merge-guard` and the hygiene landing refuse a red `full.yml` only once the first red run of the streak ended 2 hours ago; then only `--allow-red` lands. A repo without a batch, and every other workflow a push starts, refuse at once as before. After 30 minutes with no repair landed, the server asks the lead of each named change to revert it; a change with a migration (a file under `migrations/` or `drizzle/`, or `.sql`, or a list of files that is not whole) is repaired forward. The server takes nothing back itself (plan row `ld-back`). Decided: the grace is counted from the end of the first red run, not from when it was asked for. Revert: compare `createdAt` in `batchRedReads`. Decided: a lead that waits or is gone is passed over for the incident's first open Issue, so one lead is asked, never two. Revert: note both in `noteTakeBack`. Decided: the two times are constants (`RED_BATCH_GRACE_MS`, `TAKE_BACK_AFTER_MS`); `ld-trial-read` may change them.

- **NL112 Every Claude Code lead compacts at 200,000 tokens (Issue 14531, 2027-01-02).** Plan row `inside:in-lead-window-read`,
  which ends the trial of `inside:in-lead-window` and its rule: fixed before the figures were seen. Population: every Issue
  whose first lead started after the trial went live (30 December, 07:48 UTC), closed done, on Claude Code, not moved to
  another seat. Even numbers had 200,000, odd ones the owner's 400,000. Tokens are cache reads, cache writes, fresh input and
  output of the Issue's sessions; a red share is of the Issues that have the run.

  | All repos | Even (200k) | Odd (400k) |
  |-|-|-|
  | Issues (with usage) | 681 (590) | 672 (585) |
  | tokens per Issue, median / mean / geometric mean (million) | 4.22 / 5.75 / 3.65 | 4.33 / 7.28 / 4.22 |
  | Issues with a compaction | 46.4 % | 7.4 % |
  | first `check-fast` red | 21.8 % of 261 | 18.2 % of 269 |
  | a red CI run | 17.3 % of 347 | 20.2 % of 342 |
  | first watch failed | 0.30 % of 668 | 0.46 % of 657 |
  | median hours, start to ship | 0.89 (668) | 0.85 (657) |

  | software-factory | Even (200k) | Odd (400k) |
  |-|-|-|
  | Issues (with usage) | 191 (148) | 186 (145) |
  | tokens per Issue, median / mean / geometric mean (million) | 4.97 / 7.52 / 4.77 | 5.27 / 8.52 / 5.33 |
  | Issues with a compaction | 53.9 % | 7.0 % |
  | first `check-fast` red | 20.0 % of 170 | 15.5 % of 168 |
  | a red CI run | 25.4 % of 177 | 28.0 % of 182 |
  | first watch failed | 0 % of 186 | 0 % of 183 |
  | median hours, start to ship | 0.94 (186) | 0.82 (183) |

  The geometric mean of tokens is 13.5 % lower on the even side (software-factory: 10.6 %), past the 8 % asked. The one red share
  that is higher, the first `check-fast`, is 3.6 points up (software-factory: 4.5), under twice the spread of a sample this
  size (7.0 and 8.3 points), so not clearly higher. The limit applied: no even lead's own context passed 167,000 tokens, while
  179 of 585 odd ones passed 210,000. The row also hoped for under 0.97 million tokens per Issue against 1.09 million the
  week before: counted as its change says (cache reads included), both sides are far above that, so the target is missed. It
  is no part of the rule, which compares the two sides. The row expected starts of 27 to 29 December; the trial began on the
  30th, so the sample is what started since. About 13 % of each side has no usage stored and is left out of the token figures.

  Decided: every Claude Code lead starts and resumes at 200,000 tokens; OpenCode, chats and team members keep the owner's
  setting. Revert: drop `LEAD_COMPACT_WINDOW` and `leadWindow`.

- **NL113 A plan can be tested in full once and released once (Issue 14534, 2027-01-02).** The owner's words: "shipping all of those changes in one go with One full test suite validation verification and then effectively one deploy only". `release: together` in `plan.md` holds the batch and the release of its changes until its last row has landed, for at most 24 hours. Decided: a landed row opens the next step of its own plan, because its Issue closes only after the one run and the plan would wait for itself. Revert: have `landedFor` return null. Decided: in a repo with a batch and no cadence such a row waits for its tests as others wait for a release (`tests` on the wait), so no lead sits through it and its watch begins once they are in. Revert: leave `testsWait` out of the ship. Decided: `full-schedule.yml` starts a run only when the newest is 26 hours old, since it cannot see a plan's wait. Revert: drop that branch. A repo that deploys on every push (`deploy.mode: auto`) still does; one with neither `batch` nor `deploy.cadence` holds nothing but basalt-ui's release Issue.
