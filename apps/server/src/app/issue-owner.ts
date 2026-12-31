import { type Filer, parseSeat } from '@software-factory/contract'
import { leadKey, parseLeadKey } from '../domains/leads/names.ts'
import type { LeadStore, Terminals } from '../domains/leads/ports.ts'
import type { WorkStore } from '../domains/work/ports.ts'
import type { UnitOfWork } from './unit-of-work.ts'
import { fence } from '../domains/intake/rules.ts'
import { replay } from '../domains/work/machine.ts'
import {
  type CollabActor,
  isMemberActor,
  isThreadActor,
  PAUSE_CLAIMS,
  type MemberActor,
  type OwnerActor,
  type ThreadActor,
} from '../kernel/events.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { resolveSeat, type SeatRefused, type SeatRoles } from './seat.ts'
import type { HisMessage } from './threads.ts'
import {
  type IssueWriteError,
  type IssueWrites,
  type Recorded,
  recordIn,
  recordIssueEvent,
  type WriteDeps,
} from './issues.ts'

type Deps = WriteDeps & { uow: IssueWrites }

export interface CancelInput {
  issueId: IssueId
  reason: string
  /** `factory`: a newer release bump replaces this one (`app/bump-replace.ts`) */
  actor: CollabActor | 'factory'
  shippedElsewhere?: boolean | undefined
  call?: string | undefined
  filer?: Filer | undefined
  /** the Issue that keeps the work (`cancel --by`); the supersede itself is `cancelBy`'s */
  by?: IssueId | undefined
}

/**
 * The owner ends an Issue. The machine records `cancelled`, and its effects finalize the lead, the worktree and the
 * claim (`shippedElsewhere`: the work shipped outside the factory, so plan rows that need it shipped are released); a closed Issue refuses with the machine's reason. The call id (or one made now) is in the key, so a repeated
 * call is one event. A member cancels an Issue a plan row filed only as shipped elsewhere: cancelling an unshipped plan
 * row harms when agents race (`api/policy.ts`), so the rest is `forbidden`, naming the row.
 */
export function cancelIssue(deps: Deps, input: CancelInput): Promise<Result<Recorded, IssueWriteError | PortError>> {
  return deps.uow.run<Recorded, IssueWriteError>(({ work }) => cancelIn(work, deps, input))
}

/** `cancelIssue` inside a transaction the caller holds. */
export async function cancelIn(
  work: WorkStore,
  deps: WriteDeps,
  input: CancelInput,
): Promise<Result<Recorded, IssueWriteError>> {
  const eventKey = key('cancelled', input.issueId, input.call ?? deps.ids.next('call'))
  const event = {
    kind: 'cancelled',
    payload: {
      reason: input.reason,
      ...(input.shippedElsewhere ? { shippedElsewhere: true as const } : {}),
      ...(input.filer ? { filer: input.filer } : {}),
    },
    actor: input.actor,
  } as const
  if (input.actor === 'team:queue-manager') {
    const refused = await replacementRefused(work, input.issueId, input.by)
    if (refused) return err({ kind: 'forbidden', detail: refused })
  }
  if (isMemberActor(input.actor) && !input.shippedElsewhere) {
    const history = await work.history(input.issueId)
    if (!history) return err({ kind: 'unknown_issue', issueId: input.issueId })
    const row = planRowOf(history)
    if (row) {
      return err({
        kind: 'forbidden',
        detail: `${input.issueId} was filed by plan row ${row}: ${input.actor} cancels it only as shipped elsewhere (--shipped-elsewhere); an unshipped plan row's cancel is the owner's`,
      })
    }
  }
  return recordIn(work, deps, { issueId: input.issueId, key: eventKey, event })
}

/** The Queue Manager cancels only what a newer Issue replaces; null when `by` is one. */
async function replacementRefused(work: WorkStore, issue: IssueId, by: IssueId | undefined): Promise<string | null> {
  const rule = 'the Queue Manager cancels only what a newer Issue replaces'
  const n = issueNumber(issue)
  if (by === undefined) return `${rule}: name it, factory issue cancel ${n} --by <newer Issue>`
  if (issueNumber(by) <= issueNumber(issue)) return `${rule}: ${by} is not newer than ${issue}`
  const history = await work.history(by)
  // an unknown Issue is the supersede's to refuse
  if (!history) return null
  const { state, outcome } = replay(by, history)
  if (state === 'closed' && (outcome === 'dropped' || outcome === 'cancelled'))
    return `${rule}: ${by} is closed ${outcome} and replaces nothing`
  return null
}

/** The plan row that filed an Issue (`project:key`, from its `filed` event's filer), or null when no plan row did. */
function planRowOf(history: readonly { kind: string; payload: unknown }[]): string | null {
  const filed = history.find((event) => event.kind === 'filed')
  const plan = (filed?.payload as { filer?: Filer } | undefined)?.filer?.plan
  return plan ?? null
}

/**
 * The owner (or the agent of a chat) pauses a started Issue: the machine records `paused` and the Issue waits until his word or `until`
 * (`docs/language.md`, Wait). Resuming is `noteIssue` with `wake`. The call id (or one made now) is in the key.
 */
function pauseIssue(
  deps: Deps,
  input: {
    issueId: IssueId
    reason: string
    until?: string | undefined
    actor: OwnerActor | ThreadActor
    call?: string | undefined
    /** the owner's message the agent of a chat follows: the pause is then his order, and the stored reason says so */
    his?: HisMessage | null | undefined
    /** the stop key is pressed for this pause */
    now?: boolean | undefined
  },
): Promise<Result<Recorded, IssueWriteError | PortError>> {
  // only the server says a pause follows his message: an agent's own words never begin with that claim
  const reason = !isThreadActor(input.actor)
    ? input.reason
    : input.his
      ? `message ${input.his.n}: ${input.reason}`
      : input.reason.replace(PAUSE_CLAIMS, '') || 'no reason given'
  return recordIssueEvent(deps, {
    issueId: input.issueId,
    key: key('paused', input.issueId, input.call ?? deps.ids.next('call')),
    event: {
      kind: 'paused',
      payload: {
        reason,
        ...(input.until === undefined ? {} : { until: input.until }),
        ...(input.now ? { stops: true as const } : {}),
      },
      actor: input.actor,
    },
  })
}

/** What the stop key of a pause did; `still_working`: no stop was seen (the pause holds anyway). */
export type StopAnswer = 'stopped' | 'still_working' | 'no_terminal'

/**
 * `pauseIssue`, then, with `now`, the stop key of the lead's terminal: the pause is stored first, so nothing wakes or types
 * into the lead while it stops, and the key is pressed outside any transaction. A call that replays presses again only
 * while the Issue still waits paused, so it never cuts off a lead that was let go on.
 */
export async function pauseAndStop(
  deps: WriteDeps & { uow: WithdrawWrites; terminals: Pick<Terminals, 'find' | 'interrupt'> },
  input: Parameters<typeof pauseIssue>[1],
): Promise<Result<Recorded & { stop?: StopAnswer }, IssueWriteError | PortError>> {
  const paused = await pauseIssue(deps, input)
  if (!paused.ok || !input.now || (paused.value.result !== 'applied' && paused.value.result !== 'replayed'))
    return paused
  const lead = await deps.uow.run<string | null, never>(async ({ work }) => {
    const history = await work.history(input.issueId)
    if (!history) return ok(null)
    const issue = replay(input.issueId, history)
    const stillPaused = issue.state === 'waiting' && issue.wait?.reason === 'paused'
    return ok(stillPaused ? leadKey(input.issueId, issue.attempt) : null)
  })
  // the pause is stored: a read that failed here says only that no stop was seen
  if (!lead.ok) return ok({ ...paused.value, stop: 'still_working' })
  if (lead.value === null) return paused
  return ok({ ...paused.value, stop: await pressStop(deps.terminals, lead.value) })
}

async function pressStop(terminals: Pick<Terminals, 'find' | 'interrupt'>, lead: string): Promise<StopAnswer> {
  const found = await terminals.find(lead)
  if (!found.ok) return 'still_working'
  const running = found.value.find((terminal) => terminal.live && terminal.agent)
  if (!running) return 'no_terminal'
  const stopped = await terminals.interrupt(running.address)
  return stopped.ok ? stopped.value : 'still_working'
}

/** The stores a withdrawal reads in one transaction: the Issue's events and the signals it was filed from. */
export type WithdrawWrites = UnitOfWork<{ work: WorkStore; leads: LeadStore }>

/** The most signals a withdrawal reads: an Issue with more joined signals than this was never one filer's. */
const MAX_WITHDRAW_SIGNALS = 200

/**
 * The filer takes back an Issue its own signal made. Allowed only while no lead has the Issue (`settling` or `queued`)
 * and only when `from` is the source of every signal the Issue was filed from or joined: an Issue another source also
 * reported, or the owner filed, is not the filer's to withdraw. It records `cancelled` by the factory with `by` set, so
 * it is never counted as an owner touch. The state and the sources are read in the transaction that records the event,
 * and its version guard refuses a write that lost a race with admission.
 */
export function withdrawIssue(
  deps: WriteDeps & { uow: WithdrawWrites },
  input: { issueId: IssueId; from: string; reason: string; call?: string | undefined; filer?: Filer | undefined },
): Promise<Result<Recorded, IssueWriteError | PortError>> {
  const call = input.call ?? deps.ids.next('call')
  return deps.uow.run<Recorded, IssueWriteError>(async ({ work, leads }) => {
    const event = {
      kind: 'cancelled',
      payload: { reason: input.reason, by: input.from, ...(input.filer ? { filer: input.filer } : {}) },
      actor: 'factory',
    } as const
    const eventKey = key('cancelled', input.issueId, 'withdraw', call)
    // A call that was recorded replays whatever the Issue is now.
    if (await work.eventByKey(eventKey)) return recordIn(work, deps, { issueId: input.issueId, key: eventKey, event })
    const history = await work.history(input.issueId)
    if (!history) return err({ kind: 'unknown_issue', issueId: input.issueId })
    const { state } = replay(input.issueId, history)
    if (state !== 'settling' && state !== 'queued') {
      return err({
        kind: 'filing_refused',
        detail: `it is ${state}: a lead has taken it (or it is closed); the owner cancels it`,
      })
    }
    const signals = await leads.signalsOf(input.issueId, MAX_WITHDRAW_SIGNALS)
    if (signals.length === 0 || signals.some((signal) => signal.source !== input.from)) {
      return err({
        kind: 'filing_refused',
        detail: `${input.from} did not file this Issue alone: only the owner cancels it`,
      })
    }
    return recordIn(work, deps, { issueId: input.issueId, key: eventKey, event, decidedOn: history.at(-1)?.version })
  })
}

/** What a note did. `woken` is null when no wake was asked for and the note did not end a wait itself (an owner's note on a review wait does). */
export interface NoteOutcome {
  noted: Recorded
  woken: Recorded | null
}

/** Whether an event took effect, on the first call or on the replay of one that did. */
export const took = (recorded: Recorded): boolean =>
  recorded.result === 'applied' || (recorded.result === 'replayed' && recorded.event.result === 'applied')

export interface NoteInput {
  issueId: IssueId
  text: string
  /** `owner`, `orchestrator` or `owner:hermes` for their tokens (text unfenced); `factory` for an agent's, a member's or a chat's actor for theirs, whose text the lead reads fenced as data */
  actor: OwnerActor | MemberActor | ThreadActor | 'factory'
  /** the owner's message the agent of a chat follows: added whole as a note of his, once an Issue, unless it still waits */
  his?: HisMessage | null | undefined
  wake?: boolean | undefined
  call?: string | undefined
  /** a `session note`, addressed to the lead's terminal */
  toSession?: boolean | undefined
  /** the orchestrator steering a lead on the owner's token: not an owner touch */
  via?: 'orchestrator' | undefined
  /** the calling session, as the request said it */
  filer?: Filer | undefined
}

/**
 * Records `noted`, and with `wake` also `woken` in the same transaction: the note then reaches the lead in the
 * `note_lead` that ends the wait. `noted` itself never wakes. The machine decides the wake: a refusal (a wait that ends
 * with a person's answer, an Issue that is not waiting) leaves the note and is reported in `woken`.
 */
export function noteIssue(deps: Deps, input: NoteInput): Promise<Result<NoteOutcome, IssueWriteError | PortError>> {
  const call = input.call ?? deps.ids.next('call')
  return deps.uow.run<NoteOutcome, IssueWriteError>(({ work }) => noteIn(work, deps, { ...input, call }))
}

/** `noteIssue` inside a transaction the caller holds, so its note commits with what it is about. */
export async function noteIn(
  work: WorkStore,
  deps: WriteDeps,
  input: NoteInput & { call: string },
): Promise<Result<NoteOutcome, IssueWriteError>> {
  const { call } = input
  const noted = await recordIn(work, deps, {
    issueId: input.issueId,
    key: key('noted', input.issueId, input.actor, call),
    event: {
      kind: 'noted',
      payload: {
        text:
          input.actor === 'factory' || isMemberActor(input.actor) || isThreadActor(input.actor)
            ? fence(input.text.slice(0, 4_000))
            : input.text,
        ...(input.via ? { via: input.via } : {}),
        ...(input.toSession ? { toSession: true as const } : {}),
        ...(input.filer ? { filer: input.filer } : {}),
      },
      actor: input.actor,
    },
  })
  if (!noted.ok) return noted
  // a member's note never wakes (`api/policy.ts`): the route refuses it first, and this never records one as the owner's
  // The owner's note on a review wait ended the wait itself (the table): that is the wake, and a `woken` after it would
  // find a working Issue and report a wake that failed.
  const { event } = noted.value
  const resumed = took(noted.value) && event.from === 'waiting' && event.transition?.to !== 'waiting'
  let woken: Recorded | null = resumed ? noted.value : null
  if (!resumed && input.wake && !isMemberActor(input.actor) && took(noted.value)) {
    const laterMessage = isThreadActor(input.actor) ? await saidSincePause(work, input.issueId, input.his) : null
    const wake = await recordIn(work, deps, {
      issueId: input.issueId,
      key: key('woken', input.issueId, 'note', call),
      event: {
        kind: 'woken',
        payload: {
          since: noted.value.issue.wait?.since ?? 1,
          detail: isThreadActor(input.actor)
            ? `the agent of chat ${input.actor.slice('thread:'.length)} woke it with a note`
            : 'the owner woke it with a note',
          ...(laterMessage === null ? {} : { message: laterMessage }),
        },
        actor: input.actor,
      },
    })
    if (!wake.ok) return wake
    woken = wake.value
  }
  if (input.his && took(noted.value)) {
    const his = await noteHis(work, deps, input.issueId, (woken ?? noted.value).issue, input.his)
    if (!his.ok) return his
  }
  return ok({ noted: noted.value, woken })
}

/** The number of the owner's message, when he sent it after the Issue was last paused; else null. */
async function saidSincePause(
  work: WorkStore,
  issueId: IssueId,
  his: HisMessage | null | undefined,
): Promise<number | null> {
  if (!his) return null
  const paused = (await work.history(issueId))?.findLast((record) => record.kind === 'paused')
  return paused && his.at > paused.at ? his.n : null
}

/**
 * The owner's message an agent's write follows, stored whole as a note of his, once an Issue. Not on an Issue that
 * waits: a note of his would end a review wait by itself.
 */
export async function noteHis(
  work: WorkStore,
  deps: WriteDeps,
  issueId: IssueId,
  issue: { state: string },
  his: HisMessage,
): Promise<Result<null, IssueWriteError>> {
  if (issue.state === 'waiting' || issue.state === 'closed') return ok(null)
  const noted = await recordIn(work, deps, {
    issueId,
    key: key('noted', issueId, 'his', his.n),
    event: { kind: 'noted', payload: { text: his.text }, actor: 'owner' },
  })
  return noted.ok ? ok(null) : noted
}

export type SessionNoteError = IssueWriteError | { kind: 'no_session'; session: string }

/**
 * A note typed to a lead by its session key (`lead-<n>-<attempt>`). Only the Issue's current attempt has a session:
 * anything else is `no_session`, which the clients read as "no such session".
 */
export async function noteSession(
  deps: Deps,
  input: {
    session: string
    text: string
    actor: OwnerActor | MemberActor | ThreadActor | 'factory'
    call?: string | undefined
    via?: 'orchestrator' | undefined
    filer?: Filer | undefined
    /** the owner's message the agent of a chat follows (`NoteInput.his`) */
    his?: HisMessage | null | undefined
  },
): Promise<Result<NoteOutcome, SessionNoteError | PortError>> {
  const parsed = parseLeadKey(input.session)
  if (!parsed) return err({ kind: 'no_session', session: input.session })
  const current = await deps.uow.run<boolean, never>(async ({ work }) => {
    const history = await work.history(parsed.issue)
    return ok(history !== null && replay(parsed.issue, history).attempt === parsed.attempt)
  })
  if (!current.ok) return current
  if (!current.value) return err({ kind: 'no_session', session: input.session })
  return noteIssue(deps, {
    issueId: parsed.issue,
    text: input.text,
    actor: input.actor,
    call: input.call,
    toSession: true,
    via: input.via,
    filer: input.filer,
    his: input.his,
  })
}

export type SeatIssueError = IssueWriteError | SeatRefused

/** The write, and the line on why the seat it carries is not the one asked for. */
export type Seated = Recorded & { seatNotice?: string }

/**
 * The owner sets the seat of an Issue no lead works. A role is looked up now and kept beside what it said, as at
 * filing. The machine decides whether the Issue takes it (`settling` or `queued`); the call id (or one made now) is in
 * the key, so a repeated call is one event.
 */
export async function seatIssue(
  deps: Deps & { roles: SeatRoles },
  input: { issueId: IssueId; seat: unknown; actor: CollabActor | 'plan-steward'; call?: string | undefined },
): Promise<Result<Seated, SeatIssueError | PortError>> {
  const parsed = parseSeat(input.seat)
  if (!parsed.ok) return err({ kind: 'seat_refused', field: parsed.field, detail: parsed.detail })
  const movedUp = await deps.uow.run<boolean, never>(async ({ work }) => {
    const history = await work.history(input.issueId)
    return ok(history !== null && replay(input.issueId, history).movedUp > 0)
  })
  if (!movedUp.ok) return movedUp
  const resolved = await resolveSeat(deps.roles, parsed.seat, { moveUpSpent: movedUp.value })
  if (!resolved.ok) return resolved
  const written = await recordIssueEvent(deps, {
    issueId: input.issueId,
    key: key('seated', input.issueId, input.call ?? deps.ids.next('call')),
    event: { kind: 'seated', payload: resolved.value.seat, actor: input.actor },
  })
  const { notice } = resolved.value
  return written.ok && notice ? ok({ ...written.value, seatNotice: notice }) : written
}
