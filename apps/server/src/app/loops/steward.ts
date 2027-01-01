import {
  MAX_TITLE_CHARS,
  type SignalRequest,
  type StewardAnswer,
  type StewardErrand,
  whenWords,
} from '@software-factory/contract'
import type { Clock } from '../../kernel/clock.ts'
import { scrub } from '../../kernel/scrub.ts'
import { raiseRefusal, readErrand } from '../../domains/errands/errand.ts'
import type { LoopFinding, Triaged } from '../../domains/intake/model.ts'
import type { CallPolicy } from '../../domains/planning/calls.ts'
import { checkoutOwner, judgeMainCheckout, type MainCheckoutLine } from '../../domains/leads/checkout.ts'
import { WAKE_RETRY_MS } from '../../domains/capacity/claims.ts'
import { type SlotRow, slotLiveIn } from '../../domains/capacity/slots.ts'
import type { CiLive, MergeLine } from '../../domains/improve/ports.ts'
import type { ClaimHolder } from '../../domains/planning/ports.ts'
import type { LoopReads, LoopStore } from './stores.ts'
import type { MainCheckouts, LeadStore, Seats, Windows } from '../../domains/leads/ports.ts'
import {
  checkAnswer,
  type Checked,
  decideIdle,
  decideStall,
  dropAccount,
  IDLE_NOTE,
  IDLE_STALL,
  idleNote,
  type IdleFacts,
  LEFT_UNDONE,
  MAX_ROUNDS,
  readIdleHistory,
  STEWARD_DETAIL,
  type StallCause,
  type StallFacts,
  stallRequest,
  type StewardRules,
} from '../../domains/planning/stall.ts'
import {
  DEFAULT_RESUME_RULES,
  readIncidentResumes,
  type ResumeRules,
  resumePrefix,
  spent,
} from '../../domains/leads/apierror.ts'
import { leadKey } from '../../domains/leads/names.ts'
import { movedNote } from '../../domains/leads/note.ts'
import { deriveSession } from '../../domains/leads/session.ts'
import { reportedSince } from '../../domains/leads/stop.ts'
import { BACKOFF_RUNGS, backoffsIn, backoffUntil, lastBackoffIn } from '../../kernel/backoff.ts'
import type { Issue } from '../../domains/work/issue.ts'
import { WAITS } from '../../domains/work/issue.ts'
import type { AppliedRecord } from '../../domains/work/machine.ts'
import { replay } from '../../domains/work/machine.ts'
import type { WorkStore } from '../../domains/work/ports.ts'
import { type IssueId, issueNumber } from '../../kernel/ids.ts'
import { key, type Key } from '../../kernel/keys.ts'
import type { AgwPort } from '../../kernel/agw.ts'
import { WORKFLOWS } from '../../kernel/workflows.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { AGW_CALL_LEASE_MS } from '../../kernel/agw.ts'
import { type CheckpointDeps, raiseErrand } from '../checkpoints.ts'
import type { IntakeError } from '../intake.ts'
import { type Claimed, claimRound } from './claim.ts'
import { recordIn, type WriteDeps } from '../issues.ts'
import type { PlanningDeps } from '../planning-deps.ts'
import { type DeferStores, recordDeferral, settleIssue } from '../planning-chain.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { throwIfStopping } from '../../kernel/pass-stop.ts'
import { declareLoop, passLoop, problemText, type Problem, type LoopSpec, type LoopWiring } from './runner.ts'
import { nameFrom } from '../../kernel/name.ts'

export type StewardStores = DeferStores & { loops: LoopStore; loopReads: LoopReads; leads: LeadStore }

export interface StewardDeps extends WriteDeps {
  uow: UnitOfWork<StewardStores>
  agw: AgwPort
  /** capacity's side of the leads' ports: the account an attempt runs on, and when its window opens again */
  seats: Seats
  windows: Windows
  /** the checkpoints' use case that raises an Errand, with the Issue's machine behind it */
  checkpoints: CheckpointDeps
  /** intake's entry for a loop (`intake.api.file` with the finding): where a dropped Issue's work is kept */
  file(body: SignalRequest, finding: LoopFinding): Promise<Result<Triaged, IntakeError>>
  /** planning's use case that settles an Issue: the edges and the event are one transaction */
  planning: PlanningDeps
  /** capacity's side: the Issues queued for lack of a claim in their repo (called outside any transaction) */
  claimQueued(): Promise<Result<{ issue: IssueId; repo: string }[], PortError>>
  /** capacity's side: of these Issues, those a claim would be granted now, in the order that serves resumed leads (called outside any transaction) */
  claimStalled(issues: readonly IssueId[]): Promise<Result<{ issue: IssueId; account: string | null }[], PortError>>
  /** the host's test slots, read now (called outside any transaction): a slot a lead's command holds or waits for is work in flight */
  slots(): Promise<Result<SlotRow[], PortError>>
  /** whether a lead's branch has a CI run queued or in progress (called outside any transaction) */
  ciLive: CiLive
  /** whether a lead's `factory land` waits for the merge window or holds it */
  mergeLine: MergeLine
  /** whether a lead's input box holds text it was sent and never submitted (called outside any transaction) */
  holdsDraft?: LiveWorkDeps['holdsDraft']
  /** whether the background work a lead's last turn listed is gone without waking it (called outside any transaction) */
  backgroundEnded?: LiveWorkDeps['backgroundEnded']
  /** answers a lead's start question when its screen shows one (called outside any transaction) */
  answerStart?(lead: string): Promise<Result<boolean, PortError>>
  /** whether a lead's agent sits blocked in a terminal that saw no turn (called outside any transaction) */
  blockedUnstarted?(lead: string): Promise<Result<boolean, PortError>>
  /** ends a lead's session so that its next wake starts it again (called outside any transaction) */
  endSession?(lead: string): Promise<Result<void, PortError>>
  /** the API-error path's resume rules (the settings'): a session whose resumes are spent is a quiet lead again */
  resume?: ResumeRules
  /** a note refused for a claim this long while a claim is free for it is a stall */
  claimStallMs: number
  /** since when the passes have seen a claim free for a refused lead; kept between passes, lost on a restart */
  claimSeenFree: Map<IssueId, number>
  /** whether a quiet window holds the Issue's lead: it is not nudged and no idle stall is counted; absent: never */
  quietParked?(issue: IssueId): Promise<boolean>
  rules: StewardRules
  retryMs: number
  /** an Issue still settling this long after it was filed is settled with no edges */
  settleTimeoutMs: number
  /** a watch with this many blocked checks in a row is told to its lead */
  blockedChecks: number
  /** the main checkout of a repo with a live lead, read once per pass (called outside any transaction) */
  checkouts: MainCheckouts
  /** where the pass leaves the main-checkout findings, for the health lines */
  findings: { report(found: MainCheckoutLine[], clean: string[]): void }
  /** lets the runner know the steward changed an Issue (the loop guard keeps it from firing the steward again) */
  changed(): void
}

export interface StewardPass {
  looked: number
  /** working Issues whose lead session was quiet */
  quiet: number
  woken: number
  requeued: number
  asked: number
  errands: number
  dropped: number
  settled: number
  noted: number
  deferred: number
  /** notes refused for a claim too long while the repo had one free */
  claimStalls: number
  problems: Problem[]
}

/** Stalled Issues looked at per pass: wide, because those the rules leave waiting (a closed wall, backoff) keep their place. */
const STALL_LIMIT = 100
const PASS_LIMIT = 20
/** The history lines the steward is sent, and how much of each: the workflow's own limits. */
const HISTORY_LINES = 40
const HISTORY_LINE_CHARS = 500

const stallCause = (issue: Issue): StallCause | null => {
  const reason = issue.wait?.reason
  return issue.state === 'waiting' && reason && WAITS[reason].stall ? (reason as StallCause) : null
}

const field = (payload: unknown, name: string): string => {
  const value = payload && typeof payload === 'object' ? (payload as Record<string, unknown>)[name] : undefined
  return typeof value === 'string' ? value : ''
}

/** One line of the Issue's history: its version, the kind, and what it says of itself. Notes are marked, not quoted. */
function lineOf(record: AppliedRecord): string {
  const said = record.kind === 'noted' ? 'a note' : field(record.payload, 'detail') || field(record.payload, 'reason')
  return `v${record.version} ${record.kind}${said ? `: ${said.replace(/\s+/g, ' ').slice(0, HISTORY_LINE_CHARS)}` : ''}`
}

/**
 * The backoff ladder is spent and nothing changed: the attempt had every rung, its latest backoff answered a stall of this
 * cause, and since then no person did anything on the Issue (a note, an answer, a verdict, a turned-back Errand) and the
 * lead reported nothing but stalls. Another backoff would only repeat it.
 */
export function ladderSpent(history: readonly AppliedRecord[], cause: StallCause): boolean {
  if (backoffsIn(history) < BACKOFF_RUNGS) return false
  const at = lastBackoffIn(history)
  const answered = history.slice(0, at).findLast((record) => {
    const reason = record.transition.wait?.reason
    return reason !== undefined && WAITS[reason].stall
  })
  if (answered?.transition.wait?.reason !== cause) return false
  return !history
    .slice(at + 1)
    .some(
      (record) =>
        record.actor === 'owner' ||
        record.actor === 'orchestrator' ||
        record.actor === 'owner:hermes' ||
        (record.actor === 'lead' && record.kind !== 'stalled'),
    )
}

/** What the steward knows of a stalled Issue, from its events alone; `windowOpen` comes from capacity afterwards. */
function factsOf(issue: Issue, history: readonly AppliedRecord[]): StallFacts | null {
  const cause = stallCause(issue)
  const wait = issue.wait
  if (!cause || !wait || !('detail' in wait) || wait.detail === undefined) return null
  const began = history.find((record) => record.version === wait.since)
  const lastAdmitted = history.findLast((record) => record.kind === 'admitted')?.version ?? 0
  return {
    issue: issue.id,
    repo: issue.repo,
    title: issue.title,
    kind: issue.kind,
    cause,
    detail: wait.detail,
    since: wait.since,
    version: issue.version,
    stalledAt: began?.at ?? new Date(0),
    attempt: issue.attempt,
    restarts: issue.restarts,
    regressions: issue.regressions,
    stewardWakes: history.filter(
      (record) =>
        record.kind === 'woken' &&
        record.version > lastAdmitted &&
        field(record.payload, 'detail').startsWith(STEWARD_DETAIL),
    ).length,
    requeues: history.filter(
      (record) => record.kind === 'woken' && record.actor === 'steward' && record.transition.to === 'queued',
    ).length,
    episode: 0,
    backoffs: backoffsIn(history),
    ladderSpent: ladderSpent(history, cause),
    notes: history
      // the steward's own notes (its stop note among them) are not news to the lead
      .filter(
        (record) =>
          (record.kind === 'noted' || record.kind === 'amended') &&
          record.version > wait.told &&
          record.actor !== 'steward',
      )
      .map((record) =>
        record.kind === 'amended'
          ? `the facts were amended: ${field(record.payload, 'reason')}`
          : field(record.payload, 'text'),
      ),
    history: history.slice(-HISTORY_LINES).map(lineOf),
    windowOpen: null,
  }
}

const policyOf = (deps: StewardDeps): CallPolicy => ({
  maxRounds: MAX_ROUNDS,
  retryMs: deps.retryMs,
  // A second pass takes the claim over after the lease; its call carries the same key as a retake, so it joins the run the first one started.
  leaseMs: AGW_CALL_LEASE_MS,
})

type Out<T> = Promise<Result<T, PortError>>

async function load(deps: StewardDeps, id: IssueId): Out<StallFacts | null> {
  const loaded = await deps.uow.run(async ({ work }) => {
    const history = await work.history(id)
    return ok(history ? { issue: replay(id, history), history } : null)
  })
  if (!loaded.ok) return loaded
  if (!loaded.value) return ok(null)
  const facts = factsOf(loaded.value.issue, loaded.value.history)
  if (!facts) return ok(null)
  if (facts.cause === 'wall') {
    // Capacity answers outside the transaction: the account the attempt runs on, and when its window opens again.
    const seat = await deps.seats.seat({ issue: id, attempt: facts.attempt })
    const wall = seat.ok ? await deps.windows.wall(seat.value.account, facts.stalledAt) : seat
    if (wall.ok) facts.windowOpen = wall.value.resetAt === null || wall.value.resetAt <= deps.clock.now()
  }
  return ok(facts)
}

/** A walled lead whose host has no open account: its attempt ends, and a new one starts where an account is open. */
async function leaveHost(deps: StewardDeps, facts: StallFacts, host: string): Out<Acted> {
  return deps.uow.run<Acted, PortError>(async ({ work }) => {
    if (!(await unmoved(work, facts))) return ok('nothing')
    const detail = `the account of its lead on ${host} ran out and no other account there is open`
    const moved = await recordIn(work, deps, {
      issueId: facts.issue,
      key: key('moved_host', facts.issue, facts.attempt),
      event: { kind: 'moved_host', payload: { attempt: facts.attempt, why: 'account', detail }, actor: 'factory' },
    })
    if (!moved.ok) return err(portError('refused', JSON.stringify(moved.error)))
    return ok(moved.value.result === 'applied' ? 'requeued' : 'nothing')
  })
}

/** Ends the stall: the note (if any) is recorded first so the wake's `note_lead` carries it, then `woken`. */
async function wake(deps: StewardDeps, facts: StallFacts, detail: string, note: string | null): Out<boolean> {
  const done = await deps.uow.run(async ({ work }) => {
    if (note) {
      const noted = await recordIn(work, deps, {
        issueId: facts.issue,
        key: key('noted', 'steward', facts.issue, facts.since),
        event: { kind: 'noted', payload: { text: note.slice(0, 4_000) }, actor: 'steward' },
      })
      if (!noted.ok) return err(portError('refused', JSON.stringify(noted.error)))
    }
    const woken = await recordIn(work, deps, {
      issueId: facts.issue,
      key: key('woken', 'steward', facts.issue, facts.since),
      event: { kind: 'woken', payload: { since: facts.since, detail: detail.slice(0, 500) }, actor: 'steward' },
    })
    if (!woken.ok) return err(portError('refused', JSON.stringify(woken.error)))
    return ok(woken.value.result === 'applied')
  })
  return done
}

type Acted = 'woken' | 'requeued' | 'backed_off' | 'dropped' | 'errand' | 'nothing'

/**
 * Nothing happened to the Issue since these facts were read. An ask takes minutes: a note that arrived meanwhile leaves the
 * stall as it is, and the next pass delivers it (`decideStall`) instead of acting past it.
 */
async function unmoved(work: WorkStore, facts: StallFacts): Promise<boolean> {
  const history = await work.history(facts.issue)
  return history !== null && replay(facts.issue, history).version === facts.version
}

/**
 * The timed wait that answers a stall with "wait for it": the Issue waits until `until` (the lead hears `text` when it ends),
 * where waking the lead now would only bring the same stall back.
 */
async function backoff(deps: StewardDeps, facts: StallFacts, until: string, text: string): Out<boolean> {
  return deps.uow.run(async ({ work }) => {
    if (!(await unmoved(work, facts))) return ok(false)
    const noted = await recordIn(work, deps, {
      issueId: facts.issue,
      key: key('noted', 'steward-hold', facts.issue, facts.since),
      event: {
        kind: 'noted',
        payload: {
          text: scrub(
            `${text}. If the cause is unchanged when you wake, block again with what you checked: the next wait is longer.`,
          ).slice(0, 4_000),
        },
        // the factory's, not the steward's: a nudge expects the lead to act soon, and this one ends a wait of hours (the nudge KPI)
        actor: 'factory',
      },
    })
    if (!noted.ok) return err(portError('refused', JSON.stringify(noted.error)))
    const deferred = await recordIn(work, deps, {
      issueId: facts.issue,
      key: key('deferred', 'steward-hold', facts.issue, facts.since),
      event: { kind: 'deferred', payload: { attempt: facts.attempt, until }, actor: 'steward' },
    })
    if (!deferred.ok) return err(portError('refused', JSON.stringify(deferred.error)))
    return ok(deferred.value.result === 'applied')
  })
}

/** What the steward said of a stall, whichever action it takes. */
interface SaidWords {
  note: string | null
  reason: string
  checked: string | null
}

/** A backoff the answer asked for: the next rung of the ladder, or a drop once it is spent and the cause is unchanged. */
async function backoffOrDrop(deps: StewardDeps, facts: StallFacts, said: SaidWords): Out<Acted> {
  if (facts.ladderSpent) {
    return drop(deps, facts, {
      ...said,
      reason: `the backoff ladder is spent and the cause is unchanged; ${said.reason}`,
    })
  }
  const until = backoffUntil(deps.clock.now(), facts.backoffs)
  const text = [
    `the steward waits this stall out (backoff ${facts.backoffs + 1}, until ${whenWords(until)}): ${said.reason}`,
    said.note,
  ]
    .filter(Boolean)
    .join('. ')
  const done = await backoff(deps, facts, until, text)
  return done.ok ? ok(done.value ? 'backed_off' : 'nothing') : done
}

/** Where a dropped Issue's work went: into an Issue, or into none (intake dropped the signal). */
type Kept = { kept: true; note: string } | { kept: false; reason: string }

/**
 * Keeps a dropped Issue's work as one signal for its repo, filed under the Issue's own finding key, so a replayed pass
 * files no second one. The Issue is named as the filer: a work repo hears it as that Issue's lead (NL18). An Issue that was
 * itself filed from a drop files none: the work would go round for ever. Returns whether an Issue keeps the work, and what
 * the drop's note says of it.
 */
async function keepWork(deps: StewardDeps, facts: StallFacts, account: string): Out<Kept> {
  if (facts.title.startsWith(LEFT_UNDONE)) {
    return ok({ kept: true, note: 'No further signal: this Issue was filed for work an earlier drop left undone.' })
  }
  const filed = await deps.file(
    {
      from: `agent:${facts.repo}`,
      repo: facts.repo,
      kind: 'request',
      title: scrub(`${LEFT_UNDONE}${facts.title}`).slice(0, MAX_TITLE_CHARS),
      name: nameFrom(scrub(`${LEFT_UNDONE}${facts.title}`)),
      text: scrub(
        `The stall steward dropped Issue ${issueNumber(facts.issue)} (${facts.title}). Its work is left undone.\n\n${account}\n\n` +
          `Read it first: \`factory issue show ${facts.issue}\`; its branch may hold work.`,
      ),
      probe: false,
      filer: facts.issue,
    },
    { loop: 'steward', class: 'drop', subject: facts.issue },
  )
  if (!filed.ok) {
    const detail = 'detail' in filed.error ? filed.error.detail : filed.error.kind
    return err(portError('refused', `the signal for the drop was not filed: ${detail}`))
  }
  const { issue, reason, detail } = filed.value
  if (!issue) return ok({ kept: false, reason: `intake dropped the signal (${reason ?? detail})` })
  return ok({ kept: true, note: `The work is kept as ${issue}.` })
}

/**
 * A lost lead past the restart cap: one signal for the repo, keyed by the cause (six Issues lost to one cause file one), then
 * one note on the Issue. The Issue stays a `lead_gone` stall; a person or the Queue Manager decides next. Both writes are keyed,
 * so every later pass replays them. Returns whether the note was new.
 */
async function stop(deps: StewardDeps, facts: StallFacts, cause: string): Out<boolean> {
  const lost = facts.restarts + facts.requeues
  const filed = await deps.file(
    {
      from: `agent:${facts.repo}`,
      repo: facts.repo,
      kind: 'request',
      title: scrub(`Leads are lost to one cause: ${cause}`).slice(0, MAX_TITLE_CHARS),
      name: nameFrom(scrub(`Leads are lost to one cause: ${cause}`)),
      text: scrub(
        `The stall steward stopped requeuing Issue ${issueNumber(facts.issue)} (${facts.title}): its lead was lost ${lost} times, ` +
          `\`${cause}\`. Other Issues of this repo lost to the same cause are noted, not filed again.\n\n` +
          `Fix the cause, then wake each stopped Issue: \`factory issue note <id> --wake "<text>"\`.`,
      ),
      probe: false,
      filer: facts.issue,
    },
    { loop: 'steward', class: 'lead-lost', subject: `${facts.repo}:${cause}` },
  )
  if (!filed.ok) {
    const detail = 'detail' in filed.error ? filed.error.detail : filed.error.kind
    return err(portError('refused', `the signal for the lost lead was not filed: ${detail}`))
  }
  return noteIdle(
    deps,
    facts,
    `steward: the lead was lost ${lost} times, so the steward requeues no more. Cause: ${cause}. ` +
      `Once the cause is fixed: factory issue note ${facts.issue} --wake "<what changed>".`,
    key('noted', 'steward-stop', facts.issue, facts.since),
  )
}

/**
 * Ends a stall the work cannot be got out of: the signal first (a crash after it replays safely, and a close before it could
 * lose the work), then the note that names the cause and what was tried, and the close, in one transaction. A drop closes
 * the Issue only when an Issue keeps its work; otherwise the Issue stays open on a backoff.
 */
async function drop(deps: StewardDeps, facts: StallFacts, said: SaidWords): Out<Acted> {
  const before = await deps.uow.run(async ({ work }) => ok(await unmoved(work, facts)))
  if (!before.ok) return before
  if (!before.value) return ok('nothing')
  const account = dropAccount(facts, said)
  const kept = await keepWork(deps, facts, account)
  if (!kept.ok) return kept
  if (!kept.value.kept) {
    // No Issue keeps the work: the drop is not applied. The Issue stays open and visible on the ladder's top rung, and the
    // next round may try again.
    const until = backoffUntil(deps.clock.now(), BACKOFF_RUNGS - 1)
    const held = await backoff(
      deps,
      facts,
      until,
      [
        `the steward did not drop this Issue (${said.reason}), since no Issue keeps its work: ${kept.value.reason}. The Issue stays open`,
        account,
      ]
        .filter(Boolean)
        .join('\n'),
    )
    return held.ok ? ok(held.value ? 'backed_off' : 'nothing') : held
  }
  const text = scrub(
    [`steward: this Issue is dropped. ${kept.value.note}`, account, said.note].filter(Boolean).join('\n'),
  ).slice(0, 4_000)
  return deps.uow.run<Acted, PortError>(async ({ work }) => {
    if (!(await unmoved(work, facts))) return ok('nothing')
    const noted = await recordIn(work, deps, {
      issueId: facts.issue,
      key: key('noted', 'steward-drop', facts.issue, facts.since),
      event: { kind: 'noted', payload: { text }, actor: 'steward' },
    })
    if (!noted.ok) return err(portError('refused', JSON.stringify(noted.error)))
    const closed = await recordIn(work, deps, {
      issueId: facts.issue,
      key: key('closed', 'steward', facts.issue, facts.since),
      event: {
        kind: 'closed',
        payload: { attempt: facts.attempt, outcome: 'dropped', reason: scrub(said.reason).slice(0, 500) },
        actor: 'steward',
      },
    })
    if (!closed.ok) return err(portError('refused', JSON.stringify(closed.error)))
    // A refusal rolls the note back too: the drop is one change.
    if (closed.value.result !== 'applied') return err(portError('refused', `the drop was ${closed.value.result}`))
    return ok('dropped')
  })
}

/**
 * The steward's Errand as a raise reads it: what it looked at stands for what a lead says it tried. Its command and check
 * are read by the shape rules only; the stored Errand holds them as words (`asWordsOnly`).
 */
const errandForm = (errand: StewardErrand, said: { reason: string; checked: string | null }) => ({
  summary: errand.summary,
  detail: errand.detail ?? null,
  tried: (said.checked ?? said.reason).slice(0, 2_000),
  cmd: errand.command,
  check: errand.check,
  need: errand.need,
})

/**
 * What only a person's hands can end becomes an Errand, raised the way a lead's is (the rules of its shape, the screen). One
 * the factory refuses for what it holds (the owner turned that need back lately) is a backoff that says why.
 */
async function errand(deps: StewardDeps, facts: StallFacts, said: Extract<Checked, { kind: 'errand' }>): Out<Acted> {
  const raised = await raiseErrand(deps.checkpoints, {
    issueId: facts.issue,
    attempt: facts.attempt,
    raw: errandForm(said.errand, said),
    call: `steward:wait:${facts.since}`,
    stall: { version: facts.version },
  })
  if (!raised.ok) {
    const detail = 'detail' in raised.error ? raised.error.detail : raised.error.kind
    // the Issue moved while the workflow answered: the next pass reads it again
    if (raised.error.kind === 'version_conflict') return ok('nothing')
    // only a refusal says something about the stall; anything else is a failed write, tried again on the next pass
    if (raised.error.kind !== 'invalid') return err(portError('refused', `the Errand was not written: ${detail}`))
    return backoffOrDrop(deps, facts, { ...said, reason: `the Errand was not raised: ${detail}` })
  }
  if (raised.value.result === 'replayed') return ok('nothing')
  if (said.note) {
    const noted = await noteIdle(deps, facts, said.note, key('noted', 'steward', 'errand', facts.issue, facts.since))
    if (!noted.ok) return noted
  }
  return ok('errand')
}

async function act(deps: StewardDeps, facts: StallFacts, checked: Checked): Out<Acted> {
  switch (checked.kind) {
    case 'none':
      return ok('nothing')
    case 'wake':
    case 'requeue': {
      const detail = `${STEWARD_DETAIL}${checked.reason}`
      const woken = await wake(deps, facts, detail, checked.note)
      if (!woken.ok) return woken
      return ok(woken.value ? (checked.kind === 'wake' ? 'woken' : 'requeued') : 'nothing')
    }
    case 'backoff':
      return backoffOrDrop(deps, facts, checked)
    case 'drop':
      return drop(deps, facts, checked)
    case 'errand':
      return errand(deps, facts, checked)
  }
}

/**
 * What the workflow said, held to the stall and, for an Errand, to every rule a lead's raise is held to. A refusal is a
 * round spent.
 */
function judgeAnswer(
  facts: StallFacts,
  answer: StewardAnswer,
  macbook: string | null,
): { checked: Checked; rejected: string | null } {
  const checked = checkAnswer(facts, answer)
  if (checked.kind === 'none') return { checked, rejected: checked.why }
  if (checked.kind !== 'errand') return { checked, rejected: null }
  const read = readErrand(errandForm(checked.errand, checked))
  const refused = read.ok ? raiseRefusal(read.value, macbook)?.detail : read.error.detail
  return refused ? { checked: { kind: 'none', why: refused }, rejected: refused } : { checked, rejected: null }
}

type Asking = { kind: 'act'; checked: Checked } | { kind: 'wait'; why: string } | { kind: 'fallback' }

/** Asks `factory-steward` once per stall and round: claim and commit, call with no transaction open, record. */
async function ask(deps: StewardDeps, facts: StallFacts): Out<Asking> {
  // A quiet lead's episode also moves with its turn: one that resumed and went quiet again is a new subject, not the old answer.
  const subject = facts.episode ? `wait:${facts.since}:turn${facts.episode}` : `wait:${facts.since}`
  const now = deps.clock.now()
  const policy = policyOf(deps)
  const claimed = await deps.uow.run<Claimed, never>(async (stores) =>
    ok(
      await claimRound(stores, {
        loop: 'steward',
        scope: facts.issue,
        subject,
        now,
        policy,
        keyFor: (round) =>
          facts.episode
            ? WORKFLOWS.steward.key(facts.issue, facts.since, facts.episode, round)
            : WORKFLOWS.steward.key(facts.issue, facts.since, round),
      }),
    ),
  )
  if (!claimed.ok) return claimed
  const plan = claimed.value
  switch (plan.kind) {
    case 'answered': {
      // A replayed pass acts on the stored answer, never on a second call.
      const stored = plan.row.answer as StewardAnswer
      return ok({ kind: 'act', checked: judgeAnswer(facts, stored, deps.checkpoints.macbookSsh ?? null).checked })
    }
    case 'in_flight':
      return ok({ kind: 'wait', why: 'a call is in flight' })
    case 'backoff':
      return ok({ kind: 'wait', why: `the last ask came to nothing; the next waits until ${whenWords(plan.until)}` })
    case 'exhausted':
      return ok({ kind: 'fallback' })
    case 'claimed':
      break
  }

  const answered = await deps.agw.run('steward', stallRequest(facts, now, scrub), plan.key, {
    rejoin: plan.retaken,
  })
  const verdict = answered.ok ? judgeAnswer(facts, answered.value, deps.checkpoints.macbookSsh ?? null) : null
  const recorded = await deps.uow.run(async ({ loops }) => {
    const at = deps.clock.now()
    if (!answered.ok) {
      await loops.finishCall(plan.key, {
        outcome: 'failed',
        answer: null,
        detail: `${answered.error.kind}: ${answered.error.detail}`.slice(0, 500),
        at,
      })
    } else if (verdict?.rejected) {
      await loops.finishCall(plan.key, {
        outcome: 'rejected',
        answer: answered.value,
        detail: verdict.rejected.slice(0, 500),
        at,
      })
    } else {
      await loops.finishCall(plan.key, {
        outcome: 'answered',
        answer: answered.value,
        detail: answered.value.reason,
        at,
      })
    }
    return ok(undefined)
  })
  if (!recorded.ok) return recorded
  if (verdict && !verdict.rejected) return ok({ kind: 'act', checked: verdict.checked })
  return ok({ kind: 'wait', why: answered.ok ? 'the answer was refused' : 'the ask failed' })
}

/** One stalled Issue: the rules first, the workflow only when they do not say. */
export async function steward(deps: StewardDeps, id: IssueId, pass: StewardPass): Promise<void> {
  const loaded = await load(deps, id)
  if (!loaded.ok) {
    pass.problems.push(`${id}: ${loaded.error.detail}`)
    return
  }
  const facts = loaded.value
  if (!facts) return
  pass.looked++
  const action = decideStall(facts, deps.clock.now(), deps.rules)
  let acted: Result<Acted, PortError>
  switch (action.kind) {
    case 'wait':
      return
    case 'wake':
      acted = await act(deps, facts, {
        kind: 'wake',
        note: null,
        reason: action.detail.slice(STEWARD_DETAIL.length),
        checked: null,
      })
      break
    case 'move': {
      // The account's window is closed: another open account with room takes the lead, which is then woken so that its
      // session starts again there. No such account: it waits for its window as before.
      const moved = await deps.seats.move({ issue: id, attempt: facts.attempt })
      if (!moved.ok) {
        pass.problems.push(`${id}: ${moved.error.detail}`)
        return
      }
      if (!moved.value) return
      if ('leaveHost' in moved.value) {
        acted = await leaveHost(deps, facts, moved.value.leaveHost)
        break
      }
      const { from, to } = moved.value
      acted = await act(deps, facts, {
        kind: 'wake',
        note: null,
        checked: null,
        reason: movedNote(from, to),
      })
      break
    }
    case 'requeue':
      acted = await act(deps, facts, {
        kind: 'requeue',
        note: null,
        reason: action.detail.slice(STEWARD_DETAIL.length),
        checked: null,
      })
      break
    case 'stop': {
      const stopped = await stop(deps, facts, action.detail)
      if (!stopped.ok) pass.problems.push(`${id}: ${stopped.error.detail}`)
      else if (stopped.value) pass.noted++
      return
    }
    case 'ask': {
      const asking = await ask(deps, facts)
      if (!asking.ok) {
        pass.problems.push(`${id}: ${asking.error.detail}`)
        return
      }
      if (asking.value.kind === 'wait') return
      if (asking.value.kind === 'fallback' && facts.cause === 'lead_gone') {
        // A backoff starts no new attempt: the rule requeues it an hour after it stalled, and the asks wait until then.
        return
      }
      pass.asked++
      acted =
        asking.value.kind === 'act'
          ? await act(deps, facts, asking.value.checked)
          : await act(deps, facts, {
              kind: 'backoff',
              note: null,
              reason: `${MAX_ROUNDS} asks of the workflow gave no usable answer`,
              checked: null,
            })
      break
    }
  }
  if (!acted.ok) {
    pass.problems.push(`${id}: ${acted.error.detail}`)
    return
  }
  if (acted.value === 'woken') pass.woken++
  else if (acted.value === 'requeued') pass.requeued++
  else if (acted.value === 'backed_off') pass.deferred++
  else if (acted.value === 'dropped') pass.dropped++
  else if (acted.value === 'errand') pass.errands++
}

export interface Idle {
  /** the facts as the workflow takes them: a working Issue with a quiet lead reads as an `unreported` stall */
  facts: StallFacts
  idle: IdleFacts
  /** where the lead's work runs: the slot commands start in its worktree, CI runs on its branch */
  work: { repo: string; worktree: string | null; branch: string }
}

const isIdleNote = (record: AppliedRecord): boolean =>
  record.kind === 'noted' && field(record.payload, 'text').startsWith(IDLE_NOTE)

/**
 * A working Issue whose lead session went quiet: its turn ended, no tool runs, nothing was reported since the turn began
 * (`working` and mid-turn sessions are never read here). Null for every other Issue, and for a woken lead that still waits
 * for its place (`awaitsPlace`): the factory holds it, so it is not quiet.
 */
export async function loadIdle(
  deps: Pick<StewardDeps, 'uow'> & { resume?: ResumeRules; clock?: Clock },
  id: IssueId,
): Out<Idle | null> {
  return deps.uow.run<Idle | null, never>(async ({ work, leads, loopReads }) => {
    const history = await work.history(id)
    if (!history) return ok(null)
    const issue = replay(id, history)
    if (issue.state !== 'working' || (await loopReads.awaitsPlace(id))) return ok(null)
    const attempt = await leads.attempt(id, issue.attempt)
    // A lead that never started or is gone is the leads loop's: it requeues, the steward only nudges a live terminal.
    if (!attempt?.terminal || attempt.goneAt) return ok(null)
    const facts = await leads.hookFacts(leadKey(id, issue.attempt))
    const view = deriveSession(facts)
    if (!view.idleSince) return ok(null)
    // A session that ended its turn on an API error is the API-error path's: a transient error is resumed on a backoff, an
    // auth error waits for the owner's login, and a nudge typed into it would only meet the same error. Once its resumes are
    // spent (or the error is neither kind) it is a quiet lead like any other.
    const incident = view.apiIncident
    if (incident && incident.kind.name !== 'other') {
      const prefix = resumePrefix(leadKey(id, issue.attempt), incident.key)
      const resumes = (await leads.resumesOf(id, issue.attempt)).filter((delivery) => delivery.key.startsWith(prefix))
      const rules = deps.resume ?? DEFAULT_RESUME_RULES
      // What the API-error path counts: a continue that no turn followed, or that failed on a lost line, spends nothing of the five,
      // and one typed less than the grace ago is not judged yet, so the steward waits for the path rather than typing over it.
      const sent = readIncidentResumes({
        facts,
        deliveries: resumes.map((delivery) => ({ claimedAt: delivery.claimedAt, typedAt: delivery.typedAt })),
        firstAt: incident.firstAt,
        now: deps.clock?.now() ?? new Date(),
        rules,
      })
      // A continue typed less than the grace ago is not judged yet: the path may still count it lost and type another.
      const now = deps.clock?.now() ?? new Date()
      const young = resumes.some((delivery) => now.getTime() - delivery.claimedAt.getTime() < rules.takeGraceMs)
      if (young || !spent(sent, rules)) return ok(null)
    }
    const lastAdmitted = history.findLast((record) => record.kind === 'admitted')?.version ?? 0
    const heard = readIdleHistory(history, lastAdmitted)
    // A report ends the quiet only while nothing came after it: an answer, a verdict or a note that arrived since is news the
    // lead has not heard when no turn began after it (it was typed mid-turn and missed, or is still waiting to be typed), and
    // the Issue is back with the lead, so a report before that news settles nothing (issue 1190).
    const unheard = heard.newsAt !== null && (view.lastTurnAt === null || heard.newsAt > view.lastTurnAt)
    const reportFrom = unheard && heard.newsAt ? heard.newsAt : view.lastTurnAt
    if (reportFrom && reportedSince(history, issue.attempt, reportFrom)) return ok(null)

    const wakes = history.filter((record) => record.version > lastAdmitted && isIdleNote(record))
    const lastWake = wakes.at(-1)
    const last = history.findLast((record) => !isIdleNote(record))
    const lastEvent = last ? `${lineOf(last)} (${whenWords(last.at)})` : 'none'
    // The idle clock starts at the later of the end of the lead's turn and the last news it heard (a verdict, a note, the end of a wait).
    const idleSince = heard.newsAt && heard.newsAt > view.idleSince ? heard.newsAt : view.idleSince
    const quietSince = lastWake && lastWake.at > idleSince ? lastWake.at : idleSince
    return ok({
      work: { repo: issue.repo, worktree: attempt.worktreePath, branch: attempt.branch },
      idle: {
        idleSince,
        quietSince,
        verdictAt: heard.verdictAt,
        attempt: issue.attempt,
        pendingRevision: heard.pendingRevision,
        wakes: wakes.length,
        unheard: wakes.filter((wake) => view.lastTurnAt === null || wake.at > view.lastTurnAt).length,
        lastEvent,
        background: view.backgroundTasks,
        inMergeLine: false,
      },
      facts: {
        issue: id,
        repo: issue.repo,
        title: issue.title,
        kind: issue.kind,
        cause: 'unreported',
        detail: `${IDLE_STALL} since ${whenWords(idleSince)} on a working Issue, with nothing reported and no tool running; the Issue's last event: ${lastEvent}`,
        // the idle episode: the version of the last wake, so a later episode is a new subject of the workflow
        since: lastWake?.version || issue.version,
        version: issue.version,
        stalledAt: idleSince,
        attempt: issue.attempt,
        restarts: issue.restarts,
        regressions: issue.regressions,
        stewardWakes: wakes.length,
        requeues: 0,
        episode: view.turns,
        backoffs: 0,
        ladderSpent: false,
        notes: [],
        history: history.slice(-HISTORY_LINES).map(lineOf),
        windowOpen: null,
      },
    })
  })
}

/** One note by the steward on the working Issue, once per key; true when it was recorded. */
async function noteIdle(deps: StewardDeps, facts: Pick<StallFacts, 'issue'>, text: string, noteKey: Key): Out<boolean> {
  return deps.uow.run(async ({ work }) => {
    const noted = await recordIn(work, deps, {
      issueId: facts.issue,
      key: noteKey,
      event: { kind: 'noted', payload: { text: scrub(text).slice(0, 4_000) }, actor: 'steward' },
    })
    if (!noted.ok) return err(portError('refused', JSON.stringify(noted.error)))
    return ok(noted.value.result === 'applied')
  })
}

/**
 * What the workflow's answer comes to for a quiet lead: a note typed to it, or nothing. A quiet lead is a session still
 * working on its Issue, so no backoff, drop or Errand applies to it.
 */
async function answerIdle(deps: StewardDeps, idle: Idle, checked: Checked, minutes: number): Out<Acted> {
  if (checked.kind !== 'wake') return ok('nothing')
  const { facts } = idle
  const text = idleNote(
    minutes,
    idle.idle.lastEvent,
    checked.note ?? checked.reason,
    idle.idle.background,
    idle.idle.backgroundLost,
  )
  const noted = await noteIdle(
    deps,
    facts,
    text,
    key('noted', 'steward', 'idle-ask', facts.issue, facts.since, facts.episode),
  )
  return noted.ok ? ok(noted.value ? 'woken' : 'nothing') : noted
}

function tally(pass: StewardPass, id: IssueId, acted: Result<Acted, PortError>): void {
  if (!acted.ok) pass.problems.push(`${id}: ${acted.error.detail}`)
  else if (acted.value === 'woken') pass.woken++
}

/** The workflow is asked about a lead that stays quiet after its wakes; the answer is held to the same checks as a stall's. */
async function askIdle(deps: StewardDeps, idle: Idle, minutes: number, pass: StewardPass): Promise<void> {
  const asking = await ask(deps, idle.facts)
  if (!asking.ok) return tally(pass, idle.facts.issue, asking)
  // Asked out without a usable answer: the lead is left to its own turn, and self-watch has filed it.
  if (asking.value.kind !== 'act') return
  pass.asked++
  tally(pass, idle.facts.issue, await answerIdle(deps, idle, asking.value.checked, minutes))
}

export interface LiveWorkDeps {
  clock: Clock
  /** the steward's threshold for a quiet lead: live work is only looked for once the lead has been quiet this long */
  rules: Pick<StewardRules, 'idleLeadMs'>
  slots: StewardDeps['slots']
  ciLive: CiLive
  mergeLine: MergeLine
  /**
   * Whether the lead's terminal shows text in its input box that was typed to it and never submitted (an OpenCode lead's wake
   * left in the prompt). Such a lead is idle however its last turn ended: nothing it waits on is running, it has not heard.
   */
  holdsDraft?: (lead: string) => Promise<Result<boolean, PortError>>
  /**
   * Whether the background work the lead's last turn listed ended without waking it: a program that lists shells only and
   * a session with no process below its own (an OpenCode shell that was lost reports no exit). Such a lead waits on
   * nothing, so the background threshold does not hold it.
   */
  backgroundEnded?: (lead: string) => Promise<Result<boolean, PortError>>
}

/**
 * Work the lead started and waits on that its last turn did not list as background work: a test slot its command holds
 * or queues for (the command started in its worktree), or a CI run of its branch that is queued or in progress. It makes
 * the quiet lead a waiting one (`background`), for the steward's nudge. A place in the
 * merge line (`inMergeLine`) is read first, whatever its turn listed: it is a wait with no threshold. A source that cannot
 * be read is not live; nothing is read before the plain threshold has passed, where the answer decides nothing.
 */
export async function countLiveWork(deps: LiveWorkDeps, idle: Idle): Promise<void> {
  if (deps.clock.now().getTime() - idle.idle.idleSince.getTime() < deps.rules.idleLeadMs) return
  const { work } = idle
  // Text the lead was sent and has not read outranks every wait below: the background work its last turn listed, a CI run, the merge line.
  const held = await deps.holdsDraft?.(leadKey(idle.facts.issue, idle.facts.attempt))
  if (held?.ok && held.value) {
    idle.idle.background = false
    idle.idle.inMergeLine = false
    return
  }
  if (work.worktree) {
    const line = await deps.mergeLine.waiting(work.worktree)
    if (line.ok && line.value) {
      idle.idle.inMergeLine = true
      return
    }
  }
  let lost = false
  if (idle.idle.background) {
    const gone = await deps.backgroundEnded?.(leadKey(idle.facts.issue, idle.facts.attempt))
    if (!gone?.ok || !gone.value) return
    idle.idle.background = false
    lost = true
  }
  if (work.worktree) {
    const rows = await deps.slots()
    if (rows.ok && slotLiveIn(rows.value, work.worktree, deps.clock.now())) {
      idle.idle.background = true
      return
    }
  }
  const ci = await deps.ciLive.running(work.repo, work.branch)
  if (ci.ok && ci.value) {
    idle.idle.background = true
    return
  }
  // Said only when nothing else the lead waits on is live: a CI run or a slot of its branch makes the note untrue.
  idle.idle.backgroundLost = lost
}

/** The working Issue's current attempt with a terminal that should hear it: not gone, and not dormant. Null for any other. */
async function liveAttempt(
  { work, leads }: Pick<Parameters<Parameters<StewardDeps['uow']['run']>[0]>[0], 'work' | 'leads'>,
  id: IssueId,
) {
  const history = await work.history(id)
  if (!history) return null
  const issue = replay(id, history)
  const attempt = issue.state === 'working' ? await leads.attempt(id, issue.attempt) : null
  // A dormant lead's screen belongs to the start that is reviving it: a second pair of keys would answer the next question.
  if (!attempt?.terminal || attempt.goneAt || attempt.dormantAt) return null
  return { history, issue, attempt }
}

/**
 * The screen comes first, whatever the lead's age: a session that sits at its program's start question (Claude Code's on a
 * resume under another account) hears no note and runs no hook until it gets its keys, which the Issue's record says.
 */
export async function answerStartQuestion(deps: StewardDeps, id: IssueId, pass: StewardPass): Promise<void> {
  if (!deps.answerStart || (await deps.quietParked?.(id))) return
  const lead = await deps.uow.run(async (stores) => {
    const live = await liveAttempt(stores, id)
    if (!live) return ok(null)
    const { issue, attempt } = live
    return ok({ name: leadKey(id, issue.attempt), attempt: issue.attempt, account: attempt.account ?? 'default' })
  })
  if (!lead.ok) return tally(pass, id, lead)
  if (!lead.value) return
  const { name, attempt, account } = lead.value
  const answered = await deps.answerStart(name)
  if (!answered.ok) return tally(pass, id, answered)
  if (!answered.value) return
  // Once per attempt and account: keys that did not clear the question are pressed again each pass, and said once.
  const noted = await noteIdle(
    deps,
    { issue: id },
    `steward: ${name} sat at its program's start question (a session resumed under another account); the steward sent the keys that answer it`,
    key('noted', 'steward', 'start-question', id, attempt, account),
  )
  if (!noted.ok) return tally(pass, id, noted)
  if (noted.value) pass.noted++
}

/** A lead started this long ago with no turn and a blocked terminal sits on a question nothing answers. */
const UNSTARTED_AFTER_MS = 8 * 60_000

/**
 * A lead that never began a turn reports nothing, so no idle rule reads it: it holds its place and reads as running. One
 * whose terminal is still blocked `UNSTARTED_AFTER_MS` after its start (or its last wake) is stalled and its session ended,
 * as a deaf lead is. No key is pressed: a question the program knows was answered before this (`answerStartQuestion`).
 */
export async function stallUnstarted(deps: StewardDeps, id: IssueId, pass: StewardPass): Promise<void> {
  if (!deps.blockedUnstarted || (await deps.quietParked?.(id))) return
  const now = deps.clock.now()
  const found = await deps.uow.run(async (stores) => {
    const live = await liveAttempt(stores, id)
    if (!live?.attempt.startedAt) return ok(null)
    const { history, issue } = live
    const woken = history.findLast((record) => record.kind === 'woken')?.at
    const since = woken && woken > live.attempt.startedAt ? woken : live.attempt.startedAt
    if (now.getTime() - since.getTime() < UNSTARTED_AFTER_MS) return ok(null)
    if (deriveSession(await stores.leads.hookFacts(leadKey(id, issue.attempt))).turns > 0) return ok(null)
    return ok({ attempt: issue.attempt, since, version: issue.version })
  })
  if (!found.ok) return tally(pass, id, found)
  if (!found.value) return
  const { attempt, since, version } = found.value
  const blocked = await deps.blockedUnstarted(leadKey(id, attempt))
  if (!blocked.ok) return tally(pass, id, blocked)
  if (!blocked.value) return
  const stalled = await stallDeafLead(
    deps,
    { issue: id, attempt, since: version },
    `its terminal has been blocked with no first turn since ${whenWords(since)}: it sits on a question of its program that nothing answers`,
  )
  if (!stalled.ok) return tally(pass, id, stalled)
  if (stalled.value) pass.noted++
}

/**
 * A lead that began no turn after its notes is not running: the Issue is stalled, which the Console shows, and its session is
 * ended, so the stall's wake starts it anew with the note as its first message.
 */
async function stallDeafLead(
  deps: StewardDeps,
  facts: Pick<StallFacts, 'issue' | 'attempt' | 'since'>,
  detail: string,
): Out<boolean> {
  const stalled = await deps.uow.run(async ({ work, leads }) => {
    const done = await recordIn(work, deps, {
      issueId: facts.issue,
      key: key('stalled', 'steward', 'deaf', facts.issue, facts.since),
      event: {
        kind: 'stalled',
        payload: { attempt: facts.attempt, cause: 'unreported', detail: detail.slice(0, 500) },
        actor: 'factory',
      },
    })
    if (!done.ok) return err(portError('refused', JSON.stringify(done.error)))
    if (done.value.result !== 'applied') return ok(false)
    if (deps.endSession) await leads.markDormant(facts.issue, facts.attempt, deps.clock.now())
    return ok(true)
  })
  if (!stalled.ok || !stalled.value || !deps.endSession) return stalled
  const ended = await deps.endSession(leadKey(facts.issue, facts.attempt))
  return ended.ok ? stalled : ended
}

/** One working Issue: the lead gets a nudge naming the Issue's last event, `maxWakes` times; after that the workflow is asked. */
export async function nudgeIdle(deps: StewardDeps, id: IssueId, pass: StewardPass): Promise<void> {
  const loaded = await loadIdle(deps, id)
  if (!loaded.ok) return tally(pass, id, loaded)
  const idle = loaded.value
  if (!idle) return
  if (await deps.quietParked?.(id)) return
  pass.quiet++
  const now = deps.clock.now()
  // Live work is a wait like the background work its turn listed: the longer threshold, and once it ends the usual one.
  await countLiveWork(deps, idle)
  const action = decideIdle(idle.idle, now, deps.rules)
  if (action.kind === 'stall') {
    const stalled = await stallDeafLead(deps, idle.facts, action.detail)
    if (!stalled.ok) return tally(pass, id, stalled)
    if (stalled.value) pass.noted++
    return
  }
  if (action.kind === 'wake') {
    const wakeKey = action.revise
      ? key('noted', 'steward', 'revise', id, action.revise.artifact, action.revise.version)
      : key('noted', 'steward', 'idle', id, idle.facts.attempt, idle.idle.wakes + 1)
    const noted = await noteIdle(deps, idle.facts, action.detail, wakeKey)
    return tally(pass, id, noted.ok ? ok(noted.value ? 'woken' : 'nothing') : noted)
  }
  if (action.kind === 'ask') {
    const minutes = Math.max(0, Math.floor((now.getTime() - idle.idle.idleSince.getTime()) / 60_000))
    await askIdle(deps, idle, minutes, pass)
  }
}

/**
 * The checkout a watch needs could not be moved for `blockedChecks` checks in a row (package 5 reads and waits, it does
 * not tell): the lead hears it once per watch, as a note. The machine has no stall for a watching Issue, so a note is the
 * one action the steward has here.
 */
async function noteBlockedCheckouts(deps: StewardDeps, pass: StewardPass): Promise<void> {
  const blocked = await deps.uow.run(async ({ loopReads }) =>
    ok(await loopReads.blockedCheckouts(deps.blockedChecks, PASS_LIMIT)),
  )
  if (!blocked.ok) {
    pass.problems.push(`blocked checkouts: ${blocked.error.detail}`)
    return
  }
  for (const watch of blocked.value) {
    const text = `The checkout that verify needs could not be moved to the shipped commit for ${watch.checks} checks in a row since ${whenWords(watch.since)}: ${watch.detail.replace(/\s+/g, ' ').slice(0, 300)}. Verify cannot pass until it can; fix the checkout, then the watch goes on.`
    await noteOnce(deps, pass, watch.issue, key('noted', 'steward', 'blocked-checkout', watch.issue, watch.watch), text)
  }
}

/** One steward note on an Issue, recorded under its key (a replay or a repeat is `ignored`); counted when it was new. */
async function noteOnce(
  deps: StewardDeps,
  pass: StewardPass,
  issueId: IssueId,
  noteKey: Key,
  text: string,
): Promise<void> {
  const noted = await deps.uow.run(async ({ work }) => {
    const recorded = await recordIn(work, deps, {
      issueId,
      key: noteKey,
      event: { kind: 'noted', payload: { text: scrub(text) }, actor: 'steward' },
    })
    if (!recorded.ok) return err(portError('refused', JSON.stringify(recorded.error)))
    return ok(recorded.value.result === 'applied')
  })
  if (!noted.ok) pass.problems.push(`${issueId}: ${noted.error.detail}`)
  else if (noted.value) pass.noted++
}

/**
 * The main checkout of a repo with a live lead (`working` or `watching`), looked at once per pass from local refs (the
 * port may answer with a read up to a minute old): off its
 * default branch, or with tracked uncommitted changes, it is a health line, and one note (once per branch state and
 * clean/dirty, not per changed path) to the lead whose branch it is, when its branch is a live lead's. No other lead can act
 * on it, so no other lead hears it. A repo that cannot be read is a problem and leaves no line.
 */
export async function noteMainCheckouts(deps: StewardDeps, pass: StewardPass): Promise<void> {
  const live = await deps.uow.run(async ({ loopReads }) => ok(await loopReads.liveRepos(PASS_LIMIT)))
  if (!live.ok) {
    pass.problems.push(`main checkouts: ${live.error.detail}`)
    return
  }
  const lines: MainCheckoutLine[] = []
  const clean: string[] = []
  for (const { repo, issues } of live.value) {
    const finding = await findMainCheckout(deps, pass, repo)
    if (finding === null) clean.push(repo)
    if (!finding) continue
    // One note per checkout state, to the lead whose branch it is; no other lead can act on it. Every other state (the
    // default branch with dirty files, a branch of the owner's or of the plan-owning session) is the health line alone.
    const owner = checkoutOwner(finding, issues)
    lines.push({ repo, issues, since: deps.clock.now(), noted: owner, ...finding })
    if (owner) {
      await noteOnce(
        deps,
        pass,
        owner,
        key('noted', 'steward', 'main-checkout', owner, finding.fingerprint),
        finding.text,
      )
    }
  }
  deps.findings.report(lines, clean)
}

/** What is wrong with a repo's main checkout (null: nothing); `undefined`: it could not be read, a problem of the pass. */
async function findMainCheckout(deps: StewardDeps, pass: StewardPass, repo: string) {
  const looked = await deps.checkouts.look(repo)
  if (!looked.ok) {
    // a deploy's SIGTERM ends the git child too: that pass is cut, and the next boot reads again
    throwIfStopping()
    pass.problems.push({
      level: 'error',
      code: 'main_checkout_read',
      line: `main checkout ${repo}: ${looked.error.detail}`,
    })
    return undefined
  }
  return looked.value ? judgeMainCheckout(looked.value) : undefined
}

/**
 * The claim deadlock: a working or watching Issue is after an Issue of its own repo that stays queued for lack of a
 * claim, and holds the only one. It is deferred behind that Issue (a dependency wait frees the claim; the woken Issue is
 * counted as owed and served before new leads), with the reason in the event itself. The edge is the owner's `after`. Only open planning edges are read, never what a lead or a
 * subagent wrote: an Issue that merely mentions another is not detected.
 */
async function breakClaimDeadlocks(deps: StewardDeps, pass: StewardPass): Promise<void> {
  const queued = await deps.claimQueued()
  if (!queued.ok) {
    pass.problems.push(`claim queue: ${queued.error.detail}`)
    return
  }
  const holders = await deps.uow.run(async ({ loopReads }) =>
    ok(
      await loopReads.claimHolders(
        queued.value.map((q) => q.issue),
        PASS_LIMIT,
      ),
    ),
  )
  if (!holders.ok) {
    pass.problems.push(`claim holders: ${holders.error.detail}`)
    return
  }
  for (const holder of holders.value) {
    const deferred = await deferHolder(deps, holder)
    if (!deferred.ok) pass.problems.push(`${holder.issue}: ${deferred.error.detail}`)
    else if (deferred.value) pass.deferred++
  }
}

async function deferHolder(deps: StewardDeps, holder: ClaimHolder): Out<boolean> {
  return deps.uow.run(async (stores) => {
    const { work } = stores
    // before the first write on the Issue, as every writer of an edge takes it
    await stores.capacity.lock()
    const history = await work.history(holder.issue)
    if (!history) return ok(false)
    const issue = replay(holder.issue, history)
    if (issue.state !== 'working' && issue.state !== 'watching') return ok(false)
    const names = holder.blockers.map((id) => `Issue ${issueNumber(id)}`).join(', ')
    const why = `${names} stays queued for lack of a claim in ${issue.repo}, and this Issue holds it while it is after ${holder.blockers.length === 1 ? 'that Issue' : 'them'}`
    const wakes = holder.blockers.length === 1 ? 'it closes' : 'they close'
    const resumes = issue.state === 'watching' ? 'the watch runs again' : 'work resumes'
    const noted = await recordIn(work, deps, {
      issueId: issue.id,
      key: key('noted', 'steward', 'claim-deadlock', issue.id, issue.version),
      event: {
        kind: 'noted',
        payload: {
          text: `${why}: a deadlock. It is deferred behind ${names} and wakes when ${wakes}; then ${resumes}.`,
        },
        actor: 'steward',
      },
    })
    if (!noted.ok) return err(portError('refused', JSON.stringify(noted.error)))
    const deferred = await recordDeferral(stores, deps, {
      issueId: issue.id,
      key: key('deferred', 'steward', 'claim-deadlock', issue.id, issue.version),
      event: {
        kind: 'deferred',
        payload: { attempt: issue.attempt, after: holder.blockers, why },
        actor: 'steward',
      },
    })
    if (!deferred.ok) return err(portError('refused', JSON.stringify(deferred.error)))
    // A refusal rolls the note back too: the deferral is one change.
    if (deferred.value.result === 'refused' || deferred.value.result === 'ignored') {
      return err(portError('refused', `the deferral was ${deferred.value.result}`))
    }
    return ok(deferred.value.result === 'applied')
  })
}

/**
 * The claim livelock: a lead's note has been refused for a claim for longer than `claimStallMs` and a claim has stood
 * free for it over two retries (a place freed a moment ago is taken by the next one, however old the refusals). A full repo, or free places that go to resumed leads ahead of it (a herd woken at once), is a
 * rightful wait; a free place nobody takes is a stall of the order that serves resumed leads, so it is a problem line
 * on the pass and one note on the Issue (once per run of refusals). The account is named and is never the reason: no
 * account holds a resume back.
 */
export async function noteClaimStalls(deps: StewardDeps, pass: StewardPass): Promise<void> {
  const refused = await deps.uow.run(async ({ loopReads }) => ok(await loopReads.claimRefusals(PASS_LIMIT)))
  if (!refused.ok) {
    pass.problems.push(`claim refusals: ${refused.error.detail}`)
    return
  }
  const now = deps.clock.now().getTime()
  const overdue = refused.value.filter((r) => now - r.since.getTime() >= deps.claimStallMs)
  if (overdue.length === 0) {
    deps.claimSeenFree.clear()
    return
  }
  const stalled = await deps.claimStalled(overdue.map((r) => r.issue))
  if (!stalled.ok) {
    pass.problems.push(`claim stalled: ${stalled.error.detail}`)
    return
  }
  const accountOf = new Map(stalled.value.map((s) => [s.issue, s.account]))
  for (const issue of deps.claimSeenFree.keys()) if (!accountOf.has(issue)) deps.claimSeenFree.delete(issue)
  for (const stall of overdue) {
    if (!accountOf.has(stall.issue)) continue
    const freeSince = deps.claimSeenFree.get(stall.issue) ?? now
    deps.claimSeenFree.set(stall.issue, freeSince)
    if (now - freeSince < 2 * WAKE_RETRY_MS) continue
    const on = accountOf.get(stall.issue) ?? 'no account on file'
    pass.claimStalls++
    pass.problems.push({
      level: 'error',
      code: 'claim_stall',
      line: `Issue ${issueNumber(stall.issue)}: refused for a claim ${stall.refusals} times since ${whenWords(stall.since)} while a claim in ${stall.repo} is free for it (resumes on ${on})`,
    })
    const text = `A note to this lead has been refused for a claim ${stall.refusals} times since ${whenWords(stall.since)}, and a claim in ${stall.repo} is free for it: a stall of the resume order, not a full repo (it resumes on ${on}, which never holds a resume back).`
    await noteOnce(
      deps,
      pass,
      stall.issue,
      key('noted', 'steward', 'claim-stall', stall.issue, stall.since.toISOString()),
      text,
    )
  }
}

/** An Issue that stays `settling` after the timeout is settled with no edges: nothing waits forever for an answer. */
async function settleOverdue(deps: StewardDeps, pass: StewardPass): Promise<void> {
  const overdue = await deps.uow.run(async ({ loopReads }) => ok(await loopReads.settling(PASS_LIMIT)))
  if (!overdue.ok) {
    pass.problems.push(`settling: ${overdue.error.detail}`)
    return
  }
  const now = deps.clock.now().getTime()
  for (const row of overdue.value) {
    if (now - row.filedAt.getTime() < deps.settleTimeoutMs) continue
    const settled = await settleIssue(deps.planning, { issue: row.issue, after: [] })
    if (!settled.ok) pass.problems.push(`${row.issue}: settle: ${JSON.stringify(settled.error)}`.slice(0, 300))
    else if (settled.value.result === 'settled') pass.settled++
  }
}

/**
 * One pass of the steward over the stalled Issues, the Issues settling too long, the checkouts blocked too long and the
 * main checkouts of repos with a live lead.
 */
async function stewardPass(deps: StewardDeps): Out<StewardPass> {
  const pass: StewardPass = {
    looked: 0,
    quiet: 0,
    woken: 0,
    requeued: 0,
    asked: 0,
    errands: 0,
    dropped: 0,
    settled: 0,
    noted: 0,
    deferred: 0,
    claimStalls: 0,
    problems: [],
  }
  const stalled = await deps.uow.run(async ({ loopReads }) => ok(await loopReads.stalled(STALL_LIMIT)))
  if (!stalled.ok) return stalled
  for (const id of stalled.value) await steward(deps, id, pass)
  const working = await deps.uow.run(async ({ loopReads }) => ok(await loopReads.working(STALL_LIMIT)))
  if (working.ok)
    for (const id of working.value) {
      await answerStartQuestion(deps, id, pass)
      await stallUnstarted(deps, id, pass)
      await nudgeIdle(deps, id, pass)
    }
  else pass.problems.push(`working: ${working.error.detail}`)
  await settleOverdue(deps, pass)
  await noteBlockedCheckouts(deps, pass)
  await noteMainCheckouts(deps, pass)
  await breakClaimDeadlocks(deps, pass)
  await noteClaimStalls(deps, pass)
  const changed = pass.woken + pass.requeued + pass.errands + pass.dropped + pass.settled + pass.noted + pass.deferred
  if (changed > 0) deps.changed()
  return ok(pass)
}

const stewardSummary = (pass: StewardPass): string =>
  `looked at ${pass.looked} stalled and ${pass.quiet} quiet; woken ${pass.woken}, requeued ${pass.requeued}, asked ${pass.asked}, Errands ${pass.errands}, dropped ${pass.dropped}, settled ${pass.settled}, noted ${pass.noted}, deferred ${pass.deferred}, claim stalls ${pass.claimStalls}${pass.problems.length ? `; ${pass.problems.length} problem(s): ${pass.problems.slice(0, 3).map(problemText).join(' | ')}` : ''}`

/** The steward loop: its cadence, whether a change kicks it, and its limit for one pass. */
export const STEWARD_LOOP = declareLoop({
  name: 'steward',
  onChange: true,
})

/** The steward: stalled and idle leads and their waits. Kicked by a change; the loop guard keeps its own change from firing it again. */
export const stewardLoop = (wiring: LoopWiring, deps: StewardDeps): LoopSpec =>
  passLoop(wiring, {
    loop: STEWARD_LOOP,
    pass: () => stewardPass(deps),
    problems: (pass) => pass.problems,
    summary: stewardSummary,
  })
