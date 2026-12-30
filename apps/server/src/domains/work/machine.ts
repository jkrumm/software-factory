import type { IssueOutcome, IssueState } from '@software-factory/contract'
import { isPlanActor, isThreadActor, type Actor } from '../../kernel/events.ts'
import type { IssueId } from '../../kernel/ids.ts'
import type { Effect } from './effects.ts'
import {
  type AnyIssueEvent,
  type EventKind,
  type IssueEvent,
  PAYLOADS,
  PLAN_SENDS,
  SENDERS,
  THREAD_SENDS,
} from './events.ts'
import { HOST_LOSSES_PIN, type Issue, type Wait } from './issue.ts'
import { type Cell, type Ctx, TABLE } from './table.ts'

/** What an applied event did to the Issue, stored with the event so a load replays it without deciding again. */
export interface Transition {
  /** null for `filed`, which makes the Issue */
  from: IssueState | null
  to: IssueState
  wait: Wait | null
  outcome: IssueOutcome | null
}

export type Applied = { result: 'applied'; issue: Issue; transition: Transition; effects: Effect[] }
export type Decided = Applied | { result: 'refused' | 'ignored'; detail: string }

/** An applied event as stored: enough to replay the Issue. */
export interface AppliedRecord {
  kind: EventKind
  payload: unknown
  actor: Actor
  at: Date
  version: number
  /** the event's key, as the store has it: it says which notes of an old log carry the facts (`sheet.ts`) */
  key?: string
  transition: Transition
}

const sends = ({ kind, actor }: { kind: EventKind; actor: Actor }): boolean => {
  if (isPlanActor(actor)) return PLAN_SENDS.includes(kind)
  if (isThreadActor(actor)) return THREAD_SENDS.includes(kind)
  return SENDERS[kind].includes(actor)
}

const senderRefusal = (event: { kind: EventKind; actor: Actor }): string | null =>
  sends(event) ? null : `${event.kind} is not the ${event.actor}'s to send`

/** The counts and times an event changes besides the state. */
function evolve(
  issue: Issue,
  kind: EventKind,
  at: Date,
  version: number,
  transition: Transition,
  payload: unknown,
): Issue {
  const settled = kind === 'settled' ? PAYLOADS.settled.parse(payload) : undefined
  const refined = settled?.kind
  const size = settled?.size ?? issue.size
  const started = kind === 'lead_started' ? PAYLOADS.lead_started.parse(payload) : undefined
  const moved = kind === 'moved_up' && transition.to === 'queued' ? PAYLOADS.moved_up.parse(payload) : undefined
  const movedHost = kind === 'moved_host' && transition.to === 'queued' ? PAYLOADS.moved_host.parse(payload) : undefined
  // a move that keeps the wait: its attempt is over, the question stands
  const left = kind === 'moved_host' && transition.to === 'waiting' ? issue.attempt : undefined
  const hostLosses = issue.hostLosses + (movedHost?.why === 'host_lost' ? 1 : 0)
  const pinned = movedHost?.why === 'to_mini' || hostLosses >= HOST_LOSSES_PIN
  const handed = kind === 'handed_over' && transition.to === 'queued' ? PAYLOADS.handed_over.parse(payload) : undefined
  // A new attempt has not started yet; the started lead's seat is its attempt's.
  const {
    ranOn: previous,
    movedTo: previousMove,
    landing: previousLanding,
    checkpoint: previousCheckpoint,
    ...rest
  } = issue
  // A handover keeps the seat it came from; a reopening is new work and the owner's re-seat is his word: both end it.
  const landing = handed
    ? handed.back && previousLanding
      ? { ...previousLanding, back: true as const }
      : previous && { from: previous }
    : kind === 'reopened' || kind === 'seated'
      ? undefined
      : kind === 'moved_up' && transition.to === 'queued' && previousLanding
        ? { ...previousLanding, spent: true as const }
        : previousLanding
  const ranOn = kind === 'admitted' ? undefined : started && started.attempt === issue.attempt ? started.seat : previous
  const amended = kind === 'amended' ? PAYLOADS.amended.parse(payload) : undefined
  const title = amended?.title
  // a gate a plan row gained reaches an unstarted Issue as an amend; an amend without one keeps what the Issue had
  const checkpoint = amended?.checkpoint ?? previousCheckpoint
  return {
    ...rest,
    ...(title ? { title } : {}),
    ...(kind === 'named' ? { name: PAYLOADS.named.parse(payload).name } : {}),
    ...(checkpoint ? { checkpoint } : {}),
    ...(kind === 'seated' ? { seat: PAYLOADS.seated.parse(payload) } : {}),
    kind: refined ?? issue.kind,
    ...(size ? { size } : {}),
    ...(ranOn ? { ranOn } : {}),
    ...(landing ? { landing } : {}),
    // an owner's re-seat of a moved-up Issue is the seat the next lead starts on: it ends the named row
    ...(moved?.to ? { movedTo: moved.to } : previousMove && kind !== 'seated' ? { movedTo: previousMove } : {}),
    movedUp: kind === 'moved_up' && transition.to === 'queued' ? issue.movedUp + 1 : issue.movedUp,
    hostLosses,
    ...(left === undefined ? {} : { leftAttempt: left }),
    ...(pinned ? { pinned: 'mini' as const } : {}),
    version,
    state: transition.to,
    wait: transition.wait,
    outcome: transition.outcome,
    attempt: kind === 'admitted' ? issue.attempt + 1 : issue.attempt,
    // A shipped Issue woken from a deferral begins a new watch; the old one ends with it.
    watch: kind === 'shipped' || (kind === 'woken' && transition.to === 'watching') ? issue.watch + 1 : issue.watch,
    restarts: kind === 'lead_gone' && transition.to === 'queued' ? issue.restarts + 1 : issue.restarts,
    regressions: kind === 'regressed' ? issue.regressions + 1 : issue.regressions,
    closedAt: transition.to === 'closed' ? at : kind === 'reopened' ? null : issue.closedAt,
    updatedAt: at,
  }
}

function opened(id: IssueId, event: IssueEvent<'filed'>, at: Date): Issue {
  return {
    id,
    version: 1,
    state: 'settling',
    wait: null,
    outcome: null,
    ...event.payload,
    movedUp: 0,
    attempt: 0,
    watch: 0,
    restarts: 0,
    hostLosses: 0,
    regressions: 0,
    closedAt: null,
    filedAt: at,
    updatedAt: at,
  }
}

/** A new Issue from its `filed` event: version 1, `settling`. */
export function file(id: IssueId, event: IssueEvent<'filed'>, ctx: { now: Date }): Decided {
  const refusal = senderRefusal(event)
  if (refusal) return { result: 'refused', detail: refusal }
  const issue = opened(id, event, ctx.now)
  return {
    result: 'applied',
    issue,
    transition: { from: null, to: 'settling', wait: null, outcome: null },
    effects: [],
  }
}

/** The transition a cell asked for, made whole: a kept wait, a new wait's `since`. */
function transitionOf(
  issue: Issue,
  event: { actor: Actor },
  cell: Exclude<Cell, { refuse: string } | { ignore: string }>,
): Transition {
  const version = issue.version + 1
  if (cell.to === 'waiting' && cell.update) {
    // The same wait, changed in place: it began when it began and the lead has heard what it had heard, or this event when
    // the cell's own effect tells it (`heard`).
    if (!issue.wait) throw new Error(`a cell updated the wait of a ${issue.state} Issue, which has none`)
    const { since, told } = issue.wait
    return {
      from: issue.state,
      to: 'waiting',
      wait: { ...cell.update, since, told: cell.heard ? version : told },
      outcome: null,
    }
  }
  if (cell.to === 'waiting') {
    // The lead heard its own verb; a wait the factory began (a wall, the third regression) is news to it.
    const told = cell.heard ? version : (issue.wait?.told ?? (event.actor === 'lead' ? version : issue.version))
    const wait = cell.wait ? { ...cell.wait, since: version, told } : issue.wait
    if (!wait) throw new Error(`a cell kept the wait of a ${issue.state} Issue, which has none`)
    return { from: issue.state, to: 'waiting', wait, outcome: null }
  }
  if (cell.to === 'closed') return { from: issue.state, to: 'closed', wait: null, outcome: cell.outcome }
  return { from: issue.state, to: cell.to, wait: null, outcome: null }
}

/**
 * The one decision: the Issue's next state and its effects, or why the event changes nothing. Pure: the same Issue,
 * event and time give the same answer.
 */
export function apply(issue: Issue, event: AnyIssueEvent, ctx: { now: Date }): Decided {
  const refusal = senderRefusal(event)
  if (refusal) return { result: 'refused', detail: refusal }
  if (event.kind === 'filed') return { result: 'ignored', detail: 'it is filed already' }
  const run = TABLE[issue.state][event.kind] as (ctx: Ctx) => Cell
  const cell = run({ issue, event, now: ctx.now })
  if ('refuse' in cell) return { result: 'refused', detail: cell.refuse }
  if ('ignore' in cell) return { result: 'ignored', detail: cell.ignore }
  const transition = transitionOf(issue, event, cell)
  return {
    result: 'applied',
    issue: evolve(issue, event.kind, ctx.now, issue.version + 1, transition, event.payload),
    transition,
    effects: cell.effects,
  }
}

/** The Issue from its applied events, oldest first: the stored transitions, never a new decision. */
export function replay(id: IssueId, records: readonly AppliedRecord[]): Issue {
  const [first, ...rest] = records
  if (first?.kind !== 'filed' || first.version !== 1) throw new Error(`issue ${id}: its log does not begin with filed`)
  let issue = opened(id, { kind: 'filed', payload: PAYLOADS.filed.parse(first.payload), actor: 'factory' }, first.at)
  for (const record of rest) {
    if (record.version !== issue.version + 1) {
      throw new Error(`issue ${id}: version ${record.version} follows ${issue.version}`)
    }
    issue = evolve(issue, record.kind, record.at, record.version, record.transition, record.payload)
  }
  return issue
}
