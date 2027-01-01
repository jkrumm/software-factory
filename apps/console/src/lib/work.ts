import { causeOf, type IssueOutcome, PULSE_STATES, REASONS, type ReasonKind } from '@software-factory/contract'
import type { ListState } from '@/lib/flow'
import { listStateOf } from '@/lib/flow'

/** The states of a row read off the flow: the Pulse's four for an open Issue, and what closed in the last day. */
const WORK_STATES = [...PULSE_STATES, 'closed'] as const
type WorkState = (typeof WORK_STATES)[number]

/** The reason in the words the list shows: its cause's, as on the belt. */
export const REASON_WORDS = Object.fromEntries(
  (Object.keys(REASONS) as ReasonKind[]).map((kind) => [kind, causeOf(kind).word]),
) as Record<ReasonKind, string>

/** How a closed Issue ended, in the words its row says. */
const OUTCOME_WORDS: Record<IssueOutcome, string> = {
  done: 'Done',
  dropped: 'Dropped',
  healed: 'Healed',
  cancelled: 'Cancelled',
}

/** What the "why" column says: the reason an open Issue stands where it does, the outcome of a closed one. */
export const WHY_WORDS: Record<string, string> = { ...REASON_WORDS, ...OUTCOME_WORDS }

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
  'release',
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

/** The states of the old Moving tab. */
const MOVING_STATES: readonly WorkState[] = ['running', 'proving', 'waiting', 'ready']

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
  const moving = asked.filter((word) => MOVING_STATES.some((s) => s === word))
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
