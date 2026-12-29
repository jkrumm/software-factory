import {
  type FlowIssue,
  type FlowModel,
  type IssueKind,
  type IssueOrigin,
  type IssueOutcome,
  limitName,
  OPEN_ISSUE_STATES,
  PULSE_STATES,
  pulseReasonOf,
  pulseStateOf,
  type ReasonKind,
  SHELVED_HISTORY_KIND,
  STATE_LABELS,
} from '@software-factory/contract'
import type { ListState } from '@/lib/flow'
import { listStateOf, numberOf } from '@/lib/flow'
import { STATE_WORD } from '@/lib/pulse-page'

/** The states of the Work list: the Pulse's four for an open Issue, and what closed in the last day. */
export const WORK_STATES = [...PULSE_STATES, 'closed'] as const
export type WorkState = (typeof WORK_STATES)[number]

export const STATE_WORDS: Record<WorkState, string> = { ...STATE_WORD, closed: 'Closed' }

/** The tabs of Work: three lists of Issues by what they do now, and the chain of who waits on whom. */
export const WORK_TABS = ['moving', 'held', 'done', 'chain'] as const
export type WorkTab = (typeof WORK_TABS)[number]

const TAB_STATES: Record<Exclude<WorkTab, 'chain'>, readonly WorkState[]> = {
  moving: ['running', 'proving', 'waiting', 'ready'],
  held: ['held'],
  done: ['closed'],
}

/** Whether a row stands on a tab; the chain speaks of every open Issue. */
export const inTab = (row: Pick<WorkRow, 'state'>, tab: WorkTab): boolean =>
  tab === 'chain' ? row.state !== 'closed' : TAB_STATES[tab].includes(row.state)
/** The reason in the words the list shows: one word per stored kind, so the filter's choices are told apart. */
export const REASON_WORDS: Record<ReasonKind, string> = {
  working: STATE_LABELS.atWork,
  watching: 'In its watch',
  settling: limitName('settling'),
  none: 'Next in line',
  finalizing: 'Finalizing',
  unknown_project: 'Unknown project',
  doctor: 'Project check fails',
  drain: 'Your drain',
  plan_paused: 'Plan paused',
  plan_later: 'Later',
  chain: 'Behind another Issue',
  line: 'Red line',
  load: 'Host load',
  memory: 'Host memory',
  boot: 'Host starting',
  disk: 'Host disk',
  tests: 'Test slots',
  aim: 'Run aim',
  claim: 'Agents at once',
  lane: 'Repo lane',
  window: 'Account window',
  date: 'Not before its date',
  gate: 'On a gate',
  spec: 'Behind a Spec',
  cap: 'Account cap',
  [SHELVED_HISTORY_KIND]: 'Plan set aside',
  timer: 'On a timer',
  decision: 'Your decision',
  review: 'Your review',
  errand: 'Your errand',
  paused: 'On a pause',
  dependency: 'On another Issue',
  external: 'On a reviewer',
  wall: 'Stalled at a wall',
  unreported: 'Stalled, no report',
  blocked: 'Stalled, blocked',
  lead_gone: 'Stalled, lead gone',
  regressed: 'Stalled, regressed',
}

/** How a closed Issue ended: its "why" in the Done tab. */
const OUTCOME_WORDS: Record<IssueOutcome, string> = {
  done: 'Done',
  dropped: 'Dropped',
  healed: 'Healed',
  cancelled: 'Cancelled',
}

/** What the "why" column says: the reason an open Issue stands where it does, the outcome of a closed one. */
export const WHY_WORDS: Record<string, string> = { ...REASON_WORDS, ...OUTCOME_WORDS }

export const WHY_KEYS = Object.keys(WHY_WORDS)

/** One Issue as the list, the board and the chain read it. */
export interface WorkRow {
  id: string
  number: number
  title: string
  project: string
  origin: IssueOrigin
  kind: IssueKind
  state: WorkState
  /** the stored reason (`?reason=`), or for a closed Issue how it ended */
  reason: string | null
  seat: FlowIssue['seat']
  /** when it entered its state (closed: when it closed) */
  since: string
  /** the time in that state, ms, and the longest of all listed rows, filtered ones too: a filter keeps the bar's length */
  age: number
  oldest: number
}

type Unaged = Omit<WorkRow, 'age' | 'oldest'>

/** The open Issues, and with `closed` what closed in the last day. */
export function workRows(data: FlowModel, now: number, closed: boolean): WorkRow[] {
  const open = OPEN_ISSUE_STATES.flatMap((stored) =>
    data.states[stored].issues.map((issue): Unaged => {
      const queueKind = issue.hold ?? issue.queue?.kind ?? null
      const input = { state: stored, waitReason: issue.waitReason, queueKind }
      return {
        id: issue.id,
        number: numberOf(issue.id),
        title: issue.title,
        project: issue.repo,
        origin: issue.origin,
        kind: issue.kind,
        state: pulseStateOf(input),
        reason: pulseReasonOf(input),
        seat: issue.seat,
        since: issue.since,
      }
    }),
  )
  const done = closed
    ? data.closedRecently.map((issue): Unaged => ({
        id: issue.id,
        number: numberOf(issue.id),
        title: issue.title,
        project: issue.repo,
        origin: issue.origin,
        kind: issue.kind,
        state: 'closed',
        reason: issue.outcome,
        seat: issue.seat,
        since: issue.closedAt,
      }))
    : []
  const rows = [...open, ...done].map((row) => ({ ...row, age: Math.max(0, now - Date.parse(row.since)) }))
  const oldest = rows.reduce((most, row) => Math.max(most, row.age), 0)
  return rows.map((row) => ({ ...row, oldest }))
}

export const stateCounts = (rows: readonly Pick<WorkRow, 'state'>[]): Record<WorkState, number> => {
  const counts: Record<WorkState, number> = { running: 0, proving: 0, waiting: 0, ready: 0, held: 0, closed: 0 }
  for (const row of rows) counts[row.state] += 1
  return counts
}

const IN_WORK_REASONS = [
  'working',
  'timer',
  'dependency',
  'wall',
  'unreported',
  'blocked',
  'lead_gone',
  'regressed',
  'decision',
  'review',
  'errand',
  'external',
  'paused',
] as const

/** The Work filters a count of an old Overview link opens (`/?state=inWork`): the same Issues, in the Pulse's words. */
const LEGACY_FILTERS: Record<ListState, { state: string; reason?: string }> = {
  notStarted: { state: 'ready,held' },
  inWork: { state: 'running,proving,waiting', reason: IN_WORK_REASONS.join(',') },
  checking: { state: 'proving' },
  closed: { state: 'closed' },
}

/**
 * The Work search an old Pulse address stands for (`/?show=held`, `/?state=inWork`, `/?project=argo`), keeping what
 * else it names (an open peek); null: the Pulse itself.
 */
export function workSearchOf(search: Record<string, unknown>): Record<string, unknown> | null {
  const { show, state, project, origin, series: _series, ...rest } = search
  const list = listStateOf(state)
  const picked = (PULSE_STATES as readonly unknown[]).includes(show)
    ? { state: show }
    : list
      ? LEGACY_FILTERS[list]
      : null
  if (!picked && !project && !origin) return null
  const target = { ...rest, ...(project ? { project } : {}), ...(origin ? { origin } : {}), ...picked }
  return workTabSearch(target) ?? target
}

const LIST_STATES = ['running', 'proving', 'waiting', 'ready', 'held', 'closed'] as const

/**
 * The search an address of the retired forms stands for, or null where it is right as it is: `as=list` and `as=board`
 * are the Moving tab, and a `state` filter that names only Held or only Closed is the Held or the Done tab (Moving
 * lists the other states, so a filter naming Held beside them narrows to those).
 */
export function workTabSearch(search: Record<string, unknown>): Record<string, unknown> | null {
  const { as, state, ...rest } = search
  if (as === 'held' || as === 'done' || as === 'chain') return null
  const asked = typeof state === 'string' ? state.split(',').filter((word) => LIST_STATES.some((s) => s === word)) : []
  const moving = asked.filter((word) => TAB_STATES.moving.some((s) => s === word))
  const closed = asked.includes('closed')
  const held = asked.includes('held')
  const retired = as !== undefined && as !== 'moving'
  if (moving.length === 0 && (held || closed)) {
    // a reason of the Held tab stays; a closed Issue has no reason but how it ended
    if (!closed || held) return { ...rest, as: 'held' }
    const { reason: _reason, ...kept } = rest
    return { ...kept, as: 'done' }
  }
  const same = typeof state !== 'string' || moving.join(',') === state
  if (!retired && same) return null
  return { ...rest, ...(moving.length > 0 ? { state: moving.join(',') } : {}) }
}
