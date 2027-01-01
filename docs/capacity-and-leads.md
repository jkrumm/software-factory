# Capacity and leads

Paths not starting with `apps/`, `packages/`, `docs/`, `scripts/`, `tests/` or `config/` are under `apps/server/src/`.

What runs on this host, and why an Issue waits. The reasons are in [the limits page](guide/limits.md) and [the leads section](guide/parts.md#leads);
every setting a loader reads, with its default, is in [settings](settings.md). Each rule names the symbol that holds it.

**Admission** (`domains/capacity/admission.ts`) is pure and decided again at every claim, in the order of `ADMISSION_ORDER`: drain, doctor, boot, load, memory, disk, test line, lane, repo claim, account, lead aim with its pace. By topic:

- **Queue**: `drain` starts nothing, except an incident in a project's drain; a paused project (`--paused`) starts only an Issue whose every finding names an advisory, incidents wait and stop no line; the message names who set it, why and when it ends (`capacity_queue_states`); a drain whose `until` has passed reads as `run` and nothing is written.
- **Doctor** (`domains/capacity/doctor.ts`): a red `doctor` target holds the project's Issues queued and skips its hygiene `check` probe.
  The self-watch's `doctor_red` Issue is not refused. A doctor that cannot run admits.
- **Boot grace** (`domains/capacity/boot.ts`): for 30 minutes after boot, no lead until the newest samples show low load and memory; then one lead every 2 minutes.
- **Load** (`loadTrip` in `domains/capacity/host.ts`; ceiling from `hostRule` in `app/planning-settings.ts`): a ceiling in multiples of the cores, held by the tripwire described under Test slots, "Grant"; with too few fresh samples the reading now decides. A process storm is the selfwatch loop's finding, no gate.
- **Memory**: the swap-out and swap ceilings of the host reading. Nothing is reserved on top for a repo or a lane. Refusal kind `memory`.
- **Disk** (`domains/capacity/disk.ts`): a fit of the repo's worktree footprint (p80 of ten attempts) against free disk less headroom
  (10 GiB or 10 % of the volume, the disk alert's line at 90 % used; 12 % for a repo whose learned worktree is over 2 GiB). Kind `disk`. Disk is no cap.
- **Lanes and claims**: `lanes` caps a resource inside a repo (`domains/capacity/lanes.ts`); `leads` caps the repo's claims of leads that build (a lead in its watch holds none, NL93), and the places count below it (a pull-request repo, or a push repo with slow merge windows) does (`domains/capacity/places.ts`, judged hourly by the minute pass; docs/project.md "Places"). A fix is never held. A queued landing with a light session is not held by the places count (NL87); its repo's `leads:` and its lane still hold it.
- **Test line and lead aim**: `lineRefusal` (kind `tests`) and `aimRefusal` (kind `aim`, last) hold new leads; see Test slots. A lead of a repo whose steps mostly run off the mini passes the line, and the aim by at most four, while such a host is free; up to four such running leads do not count against a lead that has none (`domains/capacity/runs-away.ts`, NL105).
  A woken lead of the mini passes the same two before its claim on resume (`wakeHold`; a fix, the drill and a lead woken into its watch pass), and until then counts as running and starting ahead of every new lead (`wokenLeads`); at most two leads start in any two minutes (`FACTORY_LEAD_PACE`, 0 off; `paceRefusal`, kind `aim`, NL71). A landing with a light session (handed over, not handed back or moved up since) is outside the pace: its start does not count, and queued it is held by neither the pace nor the lead aim nor the places count, nor by the load, the disk fit and the test line (NL90). The places count still counts it as owed; the aim counts it as running until its claim, unless its plan, chain or date, its project's drain or a red doctor holds it, or its repo's `leads:`, its lane or its accounts' windows does (NL87). A woken lead of a lead host passes neither: it waits for a place under that host's `leads.atMost` (`hostFull`).
- **Account**: `packages/accounts` decides which accounts are open and in what order (`adapters/planning/accounts-source.ts`); no count of leads
  closes one (NL61). The picker still skips an account at its own limit (a window at 100 % or a rate limit, `isSpent`) whatever the verdict says. A reading whose sample is older than 30 minutes (or that has none) admits nothing; one between 10 and 30 minutes old still admits. An account a turn ended on a 401 stays closed until its login Errand closes (`account_auth_marks`).

**Walls and moves.** A lead that hits an account's limit stalls as `wall` until the window resets (`wallResetAt`, `windowOf`), and the account is marked limit-hit until then (`windowHit`, `hitUntil`: the package's `exhausted` mark, which the picker honours over any sample). A quiet turn on an
account the factory closed below its own limit is a lead working, not a wall; `holdWalledLeads` stalls it only when the account is `spentOf`.
A working lead whose open turn has had no hook event and no transcript write for three hours lost its turn's end
(`endSilentTurns`): it is recorded, the session reads idle and the steward wakes it.
A lead of a program whose background tasks are all shells (OpenCode, `backgroundIsProcess`) that ended its turn with one listed, and runs nothing below its process and its `helpers`, waits on nothing: a shell OpenCode lost reports no exit, so the steward drops the background threshold for it (`backgroundEnded`) and nudges at the plain one, saying the shell is gone (Issue 5258).
While its account is closed and another is open, the steward moves the lead (`moveWalled`): the same session resumes under the other
account's `CLAUDE_CONFIG_DIR`. A woken lead takes its admitted account, which never refuses its resume (the lead aim and its pace may, NL71, and on a lead host that host's `leads.atMost`); owed places go oldest first.
A resting lead (dormant, a shell, or its turn ended) whose account is `spentOf` is moved the same way before a note
reaches it or its session is restarted (`moveSpent`). Claude Code asks first when `--resume` names a session another account began ("This
session belongs to another account", then "Copy this session to ...?"); the start's proof (`prove`) answers both from the screen
(`accountDialogKeys`), since an unanswered question holds the lead silent for as long as nobody presses a key. After the first answer it
looks on until the agent runs, for the second question is drawn late; the steward reads every working lead's screen first
(`answerStart`) and notes on the Issue that it answered. A lead idle for an hour that began no turn after two or more idle notes is
stalled (`unreported`), not running: its session is ended, and the stall's wake starts it again with the note (`decideIdle`).

**API errors** (`domains/leads/apierror.ts`, `kindOfApiError`). A turn that ends on an API error fires `StopFailure`. A transient error (429, 5xx,
a timeout, a 403 `authentication_failed`, a malformed OpenCode stream event) gets one `continue` after a growing delay, at most five per incident; three leads failing within five
minutes are one staggered edge incident (`STAGGER_MS`). An auth error (401, a revoked token) marks the account and raises one login Errand.
A context that refills after each compact ("Autocompact is thrashing") gets one fresh conversation in the worktree, and a second such end leaves a working Issue
waiting (a watching one has shipped: it keeps its session and gets a note) (`app/leads-fresh.ts`).
A `continue` is counted only once the session took it: typed with no turn begun 20 s on, it is lost, costs none of the five, and is typed again 30 s after (six
times at most, then the steward's nudge is what is left). An error that is the host losing its line (ENOTFOUND, EAI_AGAIN, "Can't reach the API server") is resumed only
while linewatch (loopback, `/api/status`) does not say the line is down; leads of it are resumed 10 s apart once it is back, and a `continue` whose turn failed offline
again spends nothing either. Where linewatch does not answer, the clock decides. The owner's `plan-*` sessions whose screen shows that error get one `continue`, and one more a minute on if the screen still shows it
(never over a draft of his, never for another error), once the line is back; the server keeps no record of them, so a restart in the outage may repeat one. A card of a session stopped on an API error says so, not "Idle: its turn is done."

**The lead's life**

- **Start** (`app/leads-start.ts`): claim, worktree `factory/<issue>-<attempt>` (after a landing handover, the earlier attempt's), terminal, then the brief (`domains/leads/brief.ts`). A first attempt's brief opens its Issue part (after the standing orders every brief shares) with "this may already be fixed" when GitHub proves a fix the finding names (`domains/leads/fixed.ts`, `adapters/github/fixed-before.ts`): a newer default-branch run of the linked failing run's workflow with the same jobs green, or a merged pull request or commit the text says fixed it. It tells and never closes; a read that fails proves nothing and is logged. A start the host
  fails is retried by the outbox at most 5 minutes apart, the attempt keeping its number and claim. Only a refusal is a lost lead.
  A worktree nests inside its checkout, so the setup installs that checkout's dependencies first when it holds a `package.json`
  and was never installed (`adapters/git/worktrees.ts`): a tool walking up from the worktree reads the checkout's `node_modules`,
  and one that is missing fails a build the same tree outside the checkout would finish.
- **Program** (`LeadProgram` in `domains/leads/ports.ts`): a lead is a program in a herdr-core terminal. `adapters/hc/terminals.ts` speaks only to the
  core and asks the program's profile for its arguments (start and resume), environment, the step before a start, whether an argv is the program,
  the screen (a note's prompt, a turn ended on an API error, a question before it runs), its event kinds, transcript directories and the section it adds to the brief. Two profiles:
  Claude Code (`adapters/programs/claude-code.ts`) and OpenCode on an open model (`adapters/programs/opencode.ts`, the role rows `open-light`, `open-lead` and `open-strong`: one per rung of the role ladder, each the GPT rung of its Claude row). OpenCode starts through one launcher
  (`FACTORY_OPENCODE_BIN`, dotfiles' `scripts/oc-lead`: tier word in, model out, no model id here) with the session id derived from the spawn key, takes no account, and reports its turns through a
  plugin (`integrations/opencode/factory-lead`) that calls `factory hook` with Claude Code's payloads; its brief has the lead start the one subagent it may use, the reviewer (`subagent` tool, rendered by dotfiles), and block with what is missing where it cannot: `covered` never counts an author's own review. A work project's Issue seated on
  one of them starts on the lead row, with a note (`leads-start.ts` `seatFor`). A terminal carries `factory.program`; one without it is `claude-code`, and a resume keeps
  the program the session ran on. Stop is the core's `terminal.kill` for every program. A Claude Code lead's `--settings` turns auto memory off, sets the
  default output style and lists the skills leads do not call by name only; a team member keeps all three.
- **Hooks** (`factory hook`): the spool and the socket; the server replays the spool with idempotent keys. Session state is derived, never stored.
- **Notes** (`app/leads-note.ts`): typed once, the delivery key claimed first. A lead at work is typed to on the first try, into its running turn too; a waiting or watching lead mid-turn is tried again after 30 s and then typed into its turn; an idle lead the core reads otherwise waits 5 min for the screen's word (`FACTORY_IDLE_SCREEN_MS`). Only a turn begun after a call that may have
  reached the lead (`sent_at`) proves an unconfirmed one: a 'busy' answer keeps the claim (the force wait counts from it) and sends nothing. A note of the owner and a steer of the session that supervises the work for him (the orchestrator, or his token used inside a session) both bind the lead, each under its own name (`senderOf`), his words winning; the factory's, the steward's and the Judge's are data.
- **Quiescing** (`domains/leads/quiesce.ts`): a lead quiet in a wait is ended and marked dormant; worktree, branch and session id stay. Never quiesced:
  a stall, a turn in progress or with background work, a process under it (other than its program's own `helpers`, OpenCode's server), a slot in its worktree. A program with no `limit_stop` event is never held at the wall. The wake resumes the session (`HcTerminals.revive`, Claude Code's `--resume`).
  A live terminal that runs no agent after a restart is a lost lead (`lead_losses`).
- **Stop rule** (`domains/leads/stop.ts`): a lead that stops with nothing reported is sent back once; the next stop is let through.
- **Finalize** (`app/leads-finalize.ts`): transcripts archived (zstd, kept `FACTORY_ARCHIVE_RETENTION_DAYS` days and within
  `FACTORY_ARCHIVE_MAX_GIB` of disk, subagents' files going first); an OpenCode
  lead reports its session database as its transcript, whose `session_message` rows are exported as JSONL (the database stays). The worktree and branch go when their
  commits are on the base (`git cherry` for squashed patches, else a shipped commit on the base with every other commit of the tree among the recorded ones); a landing handover keeps them for the next lead. Tracked files that are only gone are restored first and hold nothing; untracked files are copied to the archive, build output is deleted, and a kept tree of a
  closed Issue is looked at hourly (`app/leads-sweep.ts`): one fetch a repo, and a tree only its unlanded commits keep is
  skipped until the server's revision, the base, its HEAD, its branch or the shipped commits change. On close every `factory/<issue>-*` branch goes once all of it is on origin's default, or a merged pull request's head holds every tip (`adapters/git/branches.ts`).

**Backoffs** (`kernel/backoff.ts`). The steward's backoff is a timed wait: one, six and then twelve hours per backoff of the attempt (three
rungs). Past the last rung, with the same cause and nothing from a person since, it is a drop. A lost lead is started again three times in all (the machine's two restarts plus the steward's requeues, counted from the events): then the steward stops requeuing, notes the Issue and files one signal for the cause, and the Issue stays a `lead_gone` stall until a note wakes it. An awaited event with no Issue and no pull request is
`issue defer --until`, never a block.

### Replan

A Replan is an Issue (`Replan: <project>`) whose lead rereads the plan against the open and recently closed Issues and proposes a Spec:
new, changed or dropped rows, `after` edges to add or remove, Issues to cancel or re-file. Every non-obvious choice is a Decision raised
before the Spec is submitted. The owner files one with `factory plan replan <project> [--ask "..."]`; the factory files none. A row held by `after_needs: shipped`
stays `waiting` with its `held:` reason until a person or a planning session settles it; `factory plan show` names it. A proposal is settled by rule and applied at once through the
ship path, unless a row it names under `plan` is an owner gate: that one goes to the owner. One Replan is open per project.

On a verdict of Looks good the lead edits the row files `docs/plan/<plan>/<key>.yaml` through the ship path and applies edge changes and cancellations with
`factory issue replan <id> --attempt <n> --body '<json>'`. The server gates that verb (`app/planning-replan.ts`, `applyReplan`): the Issue must be a
Replan its lead works on, its latest Spec revision must say Looks good, and every Issue it re-edges or cancels must be of the Replan's project
(a blocker may be any open Issue; a removed edge's dependent may be another
project's open Issue when every Issue it waits after is of this project). The whole call is refused otherwise. The owner-only edge and cancel routes stay shut to a lead; the only
cancel is `factory issue withdraw` (`withdrawIssue`).

### Test slots

`factory slot run` takes a host-wide slot around each heavy command; a wait past 45 minutes exits 75 (`domains/capacity/slots.ts`). A server that is
down grants host-local slots (`~/.local/state/factory/local-slots`), so repair still runs; `--off-mini` waits out a restart first and never takes one. A run of a few test files (`--quick`) takes the host's
one-place quick lane, with no grant and a 2 minute limit (`docs/operations.md` "Check tiers").

- **Grant**: a base count (`FACTORY_SLOTS`) and the aim above it. A step a step host serves takes no place on the mini until it has waited for one, and of those the mini runs at most `FACTORY_SLOTS_MAX` (`operations.md` "Placement"). A step beyond the base waits while the load tripwire holds (`loadTrip`, `SUSTAINED_LOAD_SAMPLES` in
  `domains/capacity/host.ts`: over the lead ceiling in each of the newest five samples; the reading of the instant counts as the newest when the recorded one is 30 s old or more, `LIVE_READING_AFTER_MS`, and `gatesPassedFindings` judges by the same rule). The trip holds until the newest three samples are at three
  quarters of the ceiling or under. While swap grows, only the first step runs; while the tripwire holds, one step starts every 5 minutes (`TRIPPED_STEP_MS`) up to the base, or one a minute, beyond the base too, once the load now is back at that release line (`tripEases`, NL91). A step beyond the base also needs the load now,
  plus 8 for each step granted in the last minute (not in that reading yet, `FRESH_STEP_LOAD`), to be at or under the ceiling (NL72).
- **Fit**: a step's peak is learned per project (`stepNameOf`, `domains/capacity/costs.ts`) as the p80 of its eight newest measured peaks, where a failed run counts only if it reached what the green runs take (2 GiB with no green run; `measuringPeaks`); a step with nothing
  learned is sized by a prior and never refused (`stepPrior`). Beyond the base the running steps' learned cores and the memory they still grow by count against it, and of
  the parked ones (`isParked`: a minute in and under 32 MiB, so waiting on a lock) the largest alone; the parked ones take one base slot together (NL82).
- **Order** (`lineOrder`): a small step passes a head that does not fit; a passed head's memory is reserved after ten minutes (`reservedStartMs`). An
  `apple` step (`exclusiveStepOf`) runs one at a time, whichever repo runs it, and the load gates do not hold it: it has the host's Apple lock
  while it asks (NL84). A step of the landing that holds its repo's merge window (`FACTORY_LANDING=window`,
  `windowStepOf`) goes to the front of the line and the load gates do not hold it either; memory, swap, the cores fit and the
  slot count do. So does the run a held window waits on though it says `line`: the check of a batch's top, and of a holder's
  own run made ahead (`windowWaitsOn`, asked at each slot request). One such step per project at a time, and only while the window is held or the lock cannot be read (NL85).
- **Aim** (`domains/capacity/slot-aim.ts`): once a minute the slot count moves AIMD on the kernel's pressure level and swap. Growing swap or swapouts over the ceiling
  halve it, again only while swap still rises or swapouts go on; level 4 drops it to one, and a level 2 with neither takes one slot off once per episode (NL68, NL69). The first lowering of an episode starts from the slots held on the mini (never under the base slots), and that count is kept: below it two quiet minutes with a waiter add a slot, above it five, never past the slots held and waiting plus 4 (NL97). From five minutes after the first quiet minute since the last trouble, each quiet minute adds a slot while a step waits, up to the same margin (NL99). After a level 2 alone, two quiet minutes bring the count back in one step to the smaller of the count before it and the slots held and waiting plus 4, and a level 2 after that takes a slot off again (NL98). Every climb needs the load tripwire clear; there is no static ceiling. The lead aim (`leadAimStep`) gates lead admission by the test line, the load tripwire and memory trouble (swap growing, swapouts over the ceiling, level 4, a level 2 on which the slot aim lost slots, which holds the count for 10 minutes where the others hold it for 30 (NL79); a single jump, one minute of swapouts over the ceiling with swap not growing and no trouble within 30 minutes before, holds it for 10 too (NL102); any other level 2 is no input, NL56, NL67, NL70). Memory trouble steps it down from the leads running, never from its own value, and it stays under the count the trouble began at until 30 quiet minutes (NL70; 10 after a blip or a single jump, NL79, NL102). It fails closed with neither line nor load read. It adds no lead while the slot aim is below that kept count with steps waiting, and after memory trouble does not get back to its own earlier count before the slot aim is back; while that is pending, a queued Issue waiting for the lead aim counts as a slot waiter (NL69). The slot aim keeps that count until it is back or 30 minutes pass without a new lowering, and both holds end with it (NL77).
- **Holds and results**: each grant is a row in `factory.slot_holds` (`saveSlots`); each wait counts its reason in `factory.slot_waits`; each step writes
  `factory.step_costs` and its JUnit results (`apps/cli/src/junit.ts`). Only a run inside a slot reports.
  A run that the caller's signal ended (`factory land` stopping its proof, a session ending) has no exit code and `stopped` set:
  it is no failed run, teaches no step size, and its minutes are read apart (`stoppedRunMinutes` of `factory read throughput`).
