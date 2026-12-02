# Loops

A loop is a recurring job inside the factory server. Four loops file Issues against the factory's own repo, like any other signal source:

- **Friction** counts what leads hit, and its weekly pass asks for the retro, a review of the week.
- **Hygiene** probes each project's health.
- **Selfwatch** alerts on the factory's own symptoms.
- **Throughput** reads where the host's memory and the leads' hours go, and looks again after its own ships.

The steward ends stalls. Yield is read per finder: what its Issues became (`factory read finders`). Triggers, budgets and the yield figures are below.

## Loops and passes

A loop is a named recurring job with a trigger, a budget and one way to act. A pass is one run of it.

- **Trigger:** an interval, or a kick when something changed. The clock runs from the last recorded pass, so a server that restarts on every deploy still passes on time.
- **Budget:** one pass at a time (single-flight) unless the loop's `maxPasses` says otherwise, and at most 5 signals per pass for every loop that files work (the steward's drop signal, one per dropped Issue, has no budget).
- **A pass claims, commits, calls, records.** It claims a row and commits, calls a port outside any transaction, and records the outcome in a new one. A replayed pass acts on the row and outcome the first pass stored.
- **The factory never calls a model.** A loop's judgment, where it has one, is an agw workflow called through a port. The counting comes first and is deterministic.
- **Loop guard:** a change a loop made never kicks that loop again.

<!-- snippet: apps/server/src/app/loops/runner.ts LoopSpec -->
```ts
export interface LoopSpec {
  name: LoopName
  /** the clock trigger in ms; 0 turns the loop off: it runs only when asked (`runNow`), and no kick starts it */
  intervalMs: number
  /** an event (`changed`) kicks it besides the clock */
  onChange: boolean
  /** passes that may run at once; 1 (single-flight) unless a pass can take minutes and must not hold the next back */
  maxPasses?: number
  /** the watchdog's limit for one pass (`kernel/pass-time.ts` says what it counts), where a pass runs longer than the default by design */
  hangMs?: number
  run(): Promise<Result<string, PortError>>
}
```

The rules of each loop live in the domain that owns what it decides, as pure functions over counts and facts: `domains/hygiene/` (probes, findings, lifecycle, fixes, dependency refresh), `domains/improve/` (the loops that watch the factory itself), `domains/planning/` (stall, settle, the queue's edges) and `domains/leads/` (the reaper, the main checkout). The I/O sits in `app/loops/` and `adapters/`.

**Example files:**

- [`runner.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/app/loops/runner.ts#L12-L23): the loop contract, one `run` per pass.
- [`signal-budget.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/kernel/signal-budget.ts#L1-L5): the 5-signal budget the filing loops share; what is left out is named in the pass record.
- [`hygiene/`](https://github.com/jkrumm/software-factory/tree/master/apps/server/src/domains/hygiene) and [`improve/`](https://github.com/jkrumm/software-factory/tree/master/apps/server/src/domains/improve): the rules of the filing loops, one file per loop.

## Friction

Friction is any counted waste: an avoidable touch, a refusal, an undelivered note. The friction loop counts the lead events of the last 7 days and stores the counts; it files no signal for a pattern. What is over its rule, the KPIs off target and the judges over their line are the reading list of the retro, which the pass files when none was filed in the last 7 days (see The retro). A pattern waits up to a week for it. An API refusal pattern is on the list only while its newest refusal is within 24 hours: a count of a refusal that stopped is no finding. The one thing the pass files itself is an Errand repeat, which is its own finder.

- **A count or a rate.** A serious pattern (a lead that stopped reporting, a lost lead, an undelivered note) is on the reading list on a bare count. The others need a share of the Issues closed in the window, and only once 10 have closed. Two stalls the steward ends by itself, a lead's block and a full account window, are judged by rate too (3 and one in twenty), and so is the stall of a regressed Watch, by the same rule as a regression.
- **Pace:** one pass a day, or sooner when 200 Issues have closed since the last. At 126 to 166 closed a day, a weekly pace would have looked at about a thousand Issues per pass.
- **A refusal is counted by its kind, not its text.** The stored text names a commit, a branch or an Issue, so each row was its own key and never added up. `read/refusal-kind.ts` gives every refusal a class (`commit_not_on_base`, `waits_for_errand`, `closed`, and so on; an unknown text is its own class by its wording with shas, paths and numbers replaced) and friction sums the rows of one class.
- **One line per pattern on the reading list,** with the evidence Issues (five at most) and the command that shows the count again. The retro lead files a finding for the ones a change would move.
- **Retired mechanisms are never judged.** The review gate is gone, so its refusals do not count.
- **A judge whose answers did not stand is on the reading list.** The pass reads the judge ledger (`read/judgments.ts`, 30 days): when more than 0.2 of at least ten decided answers of one judge were overruled or came back, `judge:<judge>` is a line of the retro's list, with the newest answers that did not stand. `factory read judgments` shows the same figures. A repeated alert counts once per window, and each line says how many answers were decided.
- **A need that reaches the owner twice is a finding.** The pass groups the Errands that reached him in 14 days by their match key (an Errand with none, by repo and ask). An Errand raised within an hour of the group's one before it counts with it as one time, and a group of two or more times files `errand:<group>`: `End the need for hands: <the newest summary>`, with each Errand's id, date, summary, how it closed and who closed it. It is filed on the repo its key names, and in `dotfiles` for a command (the same in any repo), a request, and a repo whose words stay there. Summaries and closing notes are copied only from a known repo that is not a work repo; the rest are named by id. A further Errand is a note on the open Issue, and a closed one files again only after 14 days and two more times. A closed one gets no verdict from this pass.
- **A KPI off its target is on the reading list.** Each pass also reads the KPIs of the catalogue over its window. One off its target over a whole window (seven days the counting epoch did not cut) is the line `kpi:<key>`, which names the KPI's largest part: for the owner’s acts, the kind of act to remove first. The KPI targets and the friction rules are one table in the contract, so the loop and the Improve screen judge by the same numbers.

<!-- snippet: packages/contract/src/thresholds.ts THRESHOLDS -->
```ts
export const THRESHOLDS = {
  /** The target of `owner_acts`' part `needed_him`: the share of shipped Issues with an act of his on them. */
  ownerNeededHimShare: 0.01,
  /** The KPI targets, one per catalogue row. A `trend` target is a KPI with no number yet; its catalog row says why. */
  kpis: {
    owner_acts: atMost(2),
    errands_reached: atMost(1),
    first_verification_passes: atLeast(0.9),
    fix_follow_72h: atMost(0.084),
    cycle_p50: atMost(3 * HOUR_MS),
    queue_wait_p90: atMost(8 * HOUR_MS),
  } satisfies Record<KpiKey, KpiTargetValue>,
  friction: {
    /** A rate stands on at least this many Issues closed in the window; under it, no rate-judged pattern is a finding. */
    minClosed: 10,
    /** The rule of each group. */
    groups: {
      refusal: {
        min: 3,
        rate: 0.05,
        why: 'the same class of refusal on one in twenty closed Issues is a rule or a prompt that is wrong (a class sums every sha and branch it named: 60 of 1,000 is a finding)',
      },
      stall: { min: 2, rate: null, why: 'a stall twice in a week is a cause, not weather' },
```

The excerpt is the start of `THRESHOLDS`: the KPI targets, then the friction rules, not the whole table. `issue_1818` came from the `stall` rule. On 2026-11-17 at 02:06 the loop filed "Stalled because something blocked the lead" (`factory issue show issue_1818 --format json`, 2026-11-17):

```text
Pattern: Stalled because something blocked the lead (stall:blocked)
Window: 2026-11-10T02:05:58.037Z to 2026-11-17T02:05:58.037Z (7 days, …)
Count: 77 (0.07 per Issue closed); Issues filed in the window: 1205, closed: 1183
Threshold: 2 in the window. a stall twice in a week is a cause, not weather.
Reproduce: factory read friction --days 7
```

The lead traced the 77. 47 were one Issue looping: it asked, the Judge answered, it blocked again. 8 were another Issue. Since an earlier fix, 12 blocks in 6 Issues remained. The lead fixed the residual cause and shipped it. One of its three acceptance lines was not met, and said why: the 37 `stall:unreported` and 15 `stall:regressed` were left alone, with reasons. The watch passed at 02:55.

**Example files:**

- [`thresholds.ts`](https://github.com/jkrumm/software-factory/blob/master/packages/contract/src/thresholds.ts#L40-L121): the KPI targets and every friction rule with its minimum, its rate and the reason in one line.
- [`friction.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/improve/friction.ts#L121-L141): `patternsOver`, the counts over their rule, most frequent first.
- [`friction.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/improve/friction.ts#L177-L197): `kpisOffTarget`, the KPIs off their target over a whole window, each with its largest part.
- [`friction.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/improve/friction.ts#L294-L314): the signal text, which names the window, the count, the threshold and how to look again.

## Selfwatch

Selfwatch looks at the factory itself every 5 minutes and files a signal for a condition that stays true. It watches 14 kinds of condition, all deterministic. The table gives each in short form; the thresholds are in the code (`selfwatch-model.ts`, `overload.ts`).

| Kind | Condition |
|-|-|
| `wait_overdue`, `lead_idle` | a wait past its exit; a lead with no report for too long |
| `heartbeat_stale` | the leads tick or the database stopped |
| `start_fault` | leads that have not started after an hour of tries, by the failing step |
| `pass_hung` | a pass that did not end: the watchdog restarted the server over it (not one the drill's stall switch held) |
| `swap_growth`, `process_storm`, `load_over_ceiling` | rising swap, too many processes, load over its ceiling |
| `slot_line`, `gates_passed` | a test-slot line that does not move; a lead admitted past a load or memory gate |
| `inert_regression`, `budget_breach` | a regression after a ship of documents or tests only; a project over its budget, or a `fast` budget nothing measures |
| `health_line` | a line of `factory read health` that has stood 30 minutes (not an `account` line, not a work project's) |
| `doctor_red` | a project's doctor red for 30 minutes while an Issue of the project is queued; the Issue it files is admitted despite it |

- **A subject has a stable key** (`kind:subject`). The loop remembers each one in a table, so a condition that stays red is one signal, not one per pass.
- **A run of samples, not one.** A slot line is a count over consecutive minute samples, so one busy minute files nothing.
- **A signal's facts are hashed, its context is not.** The clock and counts go in the context, so the fingerprint stays the same while the condition does.

<!-- snippet: apps/server/src/domains/improve/overload.ts SLOT_WAITERS -->
```ts
/** More callers than this waiting for a test slot... */
export const SLOT_WAITERS = 8
/** ...in this many consecutive minutes is a line that does not move. */
export const SLOT_WAIT_MINUTES = 15
```

`issue_1809` is the worked example. The loop saw more than 8 callers waiting for 17 minutes in a row and filed it at 01:03:01 on 2026-11-17. Its text (`factory issue show issue_1809 --format json`, 2026-11-17):

```text
Self-watch slot_line (waiting) … more than 8 callers waited for a test slot in 15 consecutive minutes
17 minutes in a row since 2026-11-17T00:46:07.340Z: 24 waiting now, 24 at most, 1 of 2 base slots held
Reproduce: factory capacity state (the slot lines); factory slot list
```

A lead on sonnet at high effort shipped three commits at 03:04. Of three acceptance lines, one was met. The queue had a head that waited for the whole pass window. A step now lets it pass when it fits beside the running work, which freed the idle base slot. Two were not met, with reasons: the line was not yet proven shorter in production, and a memory-accounting comparison was inconclusive. The watch passed at 03:11.

**Example files:**

- [`selfwatch-model.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/improve/selfwatch-model.ts#L12-L27): the 14 kinds.
- [`overload.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/improve/overload.ts#L69-L118): `slot_line`, with its two thresholds and its title.

## Hygiene

Hygiene is the standing check on a project's health: per-repo probes read a throwaway checkout of the default branch.

- **Probes from a catalogue.** 15 deterministic probes (`check`, `advisories`, `links`, `deps`, `ci`, `agentsmd`, `stale`, `deadcode`, and more) and one agent judgment of the documents. The catalogue is one list in `packages/contract`, and `docs/hygiene.md` is generated from it.
- **Daily and weekly.** A full pass weekly, a daily pass of the probes marked daily. A repo with 30 commits since its last full pass is promoted to a full one.
- **A project declares its own.** `hygiene.probes` in `project.yaml` names a `make` target that is red on any exit but 0.
- **Skips state a reason.** A project skips a probe by name with a reason, and the pass shows it.
- **Budget:** a pass files its findings as one Issue with a section each; of its 5 sections the judgment keeps 2, so probes fill at most 3.

<!-- snippet: apps/server/src/domains/hygiene/hygiene.ts JUDGMENT_RESERVE -->
```ts
/** Slots the judgment keeps: the deterministic findings may take `MAX_SIGNALS_PER_PASS - JUDGMENT_RESERVE`. */
const JUDGMENT_RESERVE = 2
export const MAX_PROBE_SIGNALS = MAX_SIGNALS_PER_PASS - JUDGMENT_RESERVE
```

A finding has a stable key per subject (`links:docs/a.md`), so the same finding next week amends the open Issue.

> [!NOTE]
> A noisy class holds itself back.
> - **Sample:** a class's ten newest decided Issues, at least 3.
> - **Threshold:** more than half dropped, cancelled, or read again as flat or worse.
> - **Effect:** the class is held for 14 days, then runs on probation, one Issue at a time, until one closes done and its figure did not stay flat or get worse. A class with no closed Issue starts on probation, and the third finding of one key in one repo within a week is held.

**Example files:**

- [`hygiene-catalogue.ts`](https://github.com/jkrumm/software-factory/blob/master/packages/contract/src/hygiene-catalogue.ts#L67-L75): the catalogue, one entry per probe with its cadence.
- [`hygiene-model.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/hygiene/hygiene-model.ts#L19-L61): the probe order and which probes a daily pass runs.
- [`hygiene.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/hygiene/hygiene.ts#L12-L38): the budget split between probes and judgment.

## The steward and stalls

A stall is a wait with a machine cause, the steward's to end. The steward is the loop that reads every stalled Issue and decides what it needs.

- **Deterministic first.** The rules wake, deliver a note, requeue a lost lead, or move a lead to another account. Only a stall the rules cannot read reaches the `factory-steward` workflow.
- **It never asks the owner.** The workflow's answers are wake, requeue, backoff (a timed wait, one hour doubling to twelve), drop (closed `dropped`, the work kept as one signal) and an Errand for what only a person's hands can end. A spent ladder with the cause unchanged is a drop.
- **A young stall waits.** Under 2 minutes, the lead may end it itself.
- **A quiet lead is nudged** after 10 minutes of nothing reported, and after 90 when its last turn ended with background work in flight. One whose `factory land` waits in the merge line or holds the window is not quiet at all: the line can take hours.

**Example files:**

- [`stall.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/planning/stall.ts#L87-L113): `decideStall`, the rules in order, ending in `ask`.
- [`stall.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/planning/stall.ts#L60-L68): the default thresholds in one table.

## The retro

The retro is a weekly review written by a lead. The friction pass files one retro signal when none was filed in the last 7 days, with the reading list of what is over its line. The retro's lead reads the numbers and the lead transcripts, writes a Report and files what the list calls for.

- **`factory retro` holds every number.** The lead reads and judges, it does not recount: `factory retro --days 7 --format json` is the bundle (no model), and the figures are the same ones the Console shows.
- **A recommendation is a finding or a row.** A single fix is `factory signal file --subject <figure key> --figure <value now> --direction <up|down>`: the factory stores it as a finding of the finder named for the subject, through the same gate as every finder. Work that needs an order is a plan row.
- **The ledger.** Each retro states for every earlier finding whether it shipped and what its number did; the loop reads the figure again 7 days after the Issue closes.
- **A pattern needs a line.** A pattern the lead names without a cited transcript line is not in the Report.
- **A repeated preference becomes a rule.** A preference the owner showed twice in the owner's verdict notes, comments or Decision answers is written into the repo's `AGENTS.md` or `DESIGN.md`.

<!-- snippet: apps/server/src/domains/improve/retro.ts outcomesLine -->
```ts
/** The previous retros' yield in a line for the signal's facts; null when no retro signal was filed in the window. */
function outcomesLine(outcomes: RetroOutcomes | null): string | null {
  if (!outcomes || outcomes.signals === 0) return null
  const none = outcomes.signals - outcomes.shipped - outcomes.done - outcomes.dropped - outcomes.open
  const parts = [
    `${outcomes.shipped} shipped`,
    `${outcomes.done} closed done without a ship`,
    `${outcomes.dropped} dropped or cancelled`,
    `${outcomes.open} still open`,
  ]
```

**Example files:**

- [`retro.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/improve/retro.ts#L22-L33): the previous retros' yield, put in the next signal's facts.
- [`retro.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/improve/retro.ts#L39-L60): the signal's text, the brief a retro lead builds from.

## Yield and pace

A finder's yield is what its Issues became: how many had a figure read again, how many of those moved, and what they cost. `factory read finders` gives it per finder, because one loop holds finders from nearly all moved to never measured.

| Column | Meaning |
|-|-|
| `figure`, `readAfterDays` | the number the finder files against, and the days after the Issue closes that it is read again |
| `measured` | Issues whose figure was read again: `moved` + `flat` + `worse` |
| `unmeasured` | Issues that ended with no figure to read, counted apart and never as moved |
| `dollars` | list dollars of the usage sessions (lead and reviewer) of the finder's Issues; null while the usage schema cannot be read |

- **Moved is counted over measured,** never over all done Issues: most of those were never measured.
- **A test restates every figure** in plain rows, so a drifting read model fails.

**Example files:**

- [`architecture.md`](https://github.com/jkrumm/software-factory/blob/master/docs/architecture.md#loops-and-agw): the loops and what each does deterministically and what it asks agw.
- [`architecture.md`](https://github.com/jkrumm/software-factory/blob/master/docs/architecture.md#loops-and-agw): the ledger, finders and `GET /v1/finders`, the read model of what each finder yielded.
- [`finders.test.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/test/read-models/finders.test.ts): every figure restated in plain rows.

**Read more:**

- [Loops and agw](https://github.com/jkrumm/software-factory/blob/master/docs/architecture.md#loops-and-agw): the runner, the clock, the call record.
- [The words Loop and Pass](https://github.com/jkrumm/software-factory/blob/master/docs/language.md#L74-L75): what the factory means by them.
- [Hygiene catalogue](https://github.com/jkrumm/software-factory/blob/master/docs/hygiene.md): every probe, its cost and how to silence it.

Next: [Learnings](./learnings.md)