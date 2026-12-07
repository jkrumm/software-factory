import {
  type FlowIssue,
  type FlowModel,
  type IssueKind,
  type IssueOrigin,
  type IssueOutcome,
  OPEN_ISSUE_STATES,
  type PulseModel,
  PULSE_STATES,
  pulseReasonOf,
  pulseStateOf,
  type ReasonKind,
} from '@software-factory/contract'
import type { ListState } from '@/lib/flow'
import { listStateOf, numberOf } from '@/lib/flow'
import { STATE_WORD } from '@/lib/pulse-page'
import { queueWords } from '@/lib/throughput'

/** The states of the Work list: the Pulse's four for an open Issue, and what closed in the last day. */
export const WORK_STATES = [...PULSE_STATES, 'closed'] as const
export type WorkState = (typeof WORK_STATES)[number]

export const STATE_WORDS: Record<WorkState, string> = { ...STATE_WORD, closed: 'Closed' }

/** The reason in the words the list shows: one word per stored kind, so the filter's choices are told apart. */
export const REASON_WORDS: Record<ReasonKind, string> = {
  working: 'A lead works on it',
  watching: 'In its watch',
  settling: queueWords('settling'),
  none: 'Next in line',
  finalizing: 'Finalizing',
  unknown_project: 'Unknown project',
  doctor: 'Project check fails',
  drain: 'Your drain',
  plan_paused: 'Plan paused',
  plan_shelved: 'Plan shelved',
  chain: 'Behind another Issue',
  line: 'Red line',
  load: 'Host load',
  memory: 'Host memory',
  boot: 'Host starting',
  disk: 'Host disk',
  tests: 'Test slots',
  aim: 'Run aim',
  claim: 'Repo claim',
  lane: 'Repo lane',
  window: 'Account window',
  date: 'Not before its date',
  gate: 'On a gate',
  spec: 'Behind a Spec',
  cap: 'Account cap',
  timer: 'On a timer',
  decision: 'Your decision',
  review: 'Your review',
  errand: 'Your errand',
  paused: 'Paused by you',
  dependency: 'On another Issue',
  external: 'On a reviewer',
  wall: 'Stalled at a wall',
  unreported: 'Stalled, no report',
  blocked: 'Stalled, blocked',
  lead_gone: 'Stalled, lead gone',
  regressed: 'Stalled, regressed',
}

export const REASON_KEYS = Object.keys(REASON_WORDS) as ReasonKind[]

export const reasonLabel = (key: string): string => REASON_WORDS[key as ReasonKind] ?? key

/** One Issue as the list, the board and the chain read it. */
export interface WorkRow {
  id: string
  number: number
  title: string
  project: string
  origin: IssueOrigin
  kind: IssueKind
  state: WorkState
  /** the stored reason (`?reason=`); null for a closed Issue */
  reason: string | null
  /** the sentence behind the reason, or how a closed Issue ended */
  detail: string | null
  seat: FlowIssue['seat']
  /** when it entered its state (closed: when it closed) */
  since: string
  /** the time in that state, ms, and the longest of all listed rows, filtered ones too: a filter keeps the bar's length */
  age: number
  oldest: number
}

const OUTCOME_WORDS: Record<IssueOutcome, string> = {
  done: 'Done',
  dropped: 'Dropped',
  healed: 'Healed',
  cancelled: 'Cancelled',
}

type Unaged = Omit<WorkRow, 'age' | 'oldest'>

/** The open Issues, and with `closed` what closed in the last day. */
export function workRows(data: FlowModel, now: number, closed: boolean): WorkRow[] {
  const open = OPEN_ISSUE_STATES.flatMap((stored) =>
    data.states[stored].issues.map((issue): Unaged => {
      const input = { state: stored, waitReason: issue.waitReason, queueKind: issue.queue?.kind ?? null }
      return {
        id: issue.id,
        number: numberOf(issue.id),
        title: issue.title,
        project: issue.repo,
        origin: issue.origin,
        kind: issue.kind,
        state: pulseStateOf(input),
        reason: pulseReasonOf(input),
        detail: issue.queue?.message ?? null,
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
        reason: null,
        detail: OUTCOME_WORDS[issue.outcome],
        seat: issue.seat,
        since: issue.closedAt,
      }))
    : []
  const rows = [...open, ...done].map((row) => ({ ...row, age: Math.max(0, now - Date.parse(row.since)) }))
  const oldest = rows.reduce((most, row) => Math.max(most, row.age), 0)
  return rows.map((row) => ({ ...row, oldest }))
}

export const stateCounts = (rows: readonly Pick<WorkRow, 'state'>[]): Record<WorkState, number> => {
  const counts: Record<WorkState, number> = { running: 0, waiting: 0, ready: 0, held: 0, closed: 0 }
  for (const row of rows) counts[row.state] += 1
  return counts
}

/** The longest time an Issue of a state has stood in it, ms; null for none. */
export const oldestOf = (rows: readonly Pick<WorkRow, 'state' | 'age'>[], state: WorkState): number | null =>
  rows.reduce<number | null>((most, row) => (row.state === state ? Math.max(most ?? 0, row.age) : most), null)

/** What the Ready work stands on when no one limit holds it: "4 being filed, 1 next in line"; '' with nothing ready. */
export function readyBreakdown(rows: readonly Pick<WorkRow, 'state' | 'reason'>[]): string {
  const counts = new Map<string, number>()
  for (const row of rows)
    if (row.state === 'ready' && row.reason) counts.set(row.reason, (counts.get(row.reason) ?? 0) + 1)
  return [...counts]
    .toSorted((a, b) => b[1] - a[1])
    .map(([reason, count]) => `${count} ${reasonLabel(reason).toLowerCase()}`)
    .join(', ')
}

/** One thing the Pulse calls stuck; a drain holds many Issues, so it names none. */
export interface Stuck {
  number: number | null
  words: string
}

/**
 * What the server itself calls stuck: a stalled lead, or a chain, Spec or drain hold older than a week. A date hold ends
 * by the clock and is never one; a production incident is not stuck work.
 */
export const stuckOf = (exceptions: PulseModel['exceptions']): Stuck[] =>
  exceptions.flatMap((entry) =>
    entry.kind === 'stalled' || entry.kind === 'hold'
      ? [{ number: entry.issue ? numberOf(entry.issue) : null, words: entry.words }]
      : [],
  )

/** The verdict of a state's cell: only Waiting (a stalled lead) and Held (an old hold, a drain included) can be stuck. */
export function stuckVerdict(
  state: WorkState,
  named: number | null,
  drains: number,
): { tone: 'warn' | 'good'; label: string } | undefined {
  if (named === null) return undefined
  if (state === 'waiting')
    return { tone: named > 0 ? 'warn' : 'good', label: named > 0 ? `${named} stalled` : 'none stalled' }
  if (state !== 'held') return undefined
  if (named > 0) return { tone: 'warn', label: `${named} stuck` }
  return drains > 0 ? { tone: 'warn', label: 'an old drain' } : { tone: 'good', label: 'none stuck' }
}

export const NOTHING_STUCK = 'No stalled lead, and no chain, Spec or drain hold older than a week'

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
  inWork: { state: 'running,waiting', reason: IN_WORK_REASONS.join(',') },
  checking: { state: 'running', reason: 'watching' },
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
  return { ...rest, ...(project ? { project } : {}), ...(origin ? { origin } : {}), ...picked }
}
