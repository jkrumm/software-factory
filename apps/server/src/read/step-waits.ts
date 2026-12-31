import {
  HOST_WAIT_WORDS,
  hasAgent,
  holdKindOf,
  pulseStateOf,
  queueEndsWords,
  reasonOf,
  whenWords,
} from '@software-factory/contract'
import type { PlanGraphNode } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { QueueReasons } from './flow.ts'
import { plain } from './words.ts'

/**
 * What an open step of a plan waits for, as a chat's agent is told it (`thread-state.ts`). A graph root speaks for chains,
 * gates and pauses; a capacity hold has none, so a queued Issue without one is named from the queue reasons.
 */

export interface StepWait {
  waits: string
  /** it waits on something else: its title is cut before any line is */
  blocked: boolean
  /** nothing holds it */
  free: boolean
  since: Date | null
  /** the queue kind that holds it */
  kind: string | null
}

/** What a root names, as a person reads it: `#12`, or the row's key. */
const refOf = (ref: string): string =>
  ref.startsWith('issue_') ? `#${ref.slice('issue_'.length)}` : ref.replace(/^row:[^:]+:/, '')

/** Whether a queue reason can name what holds the node: no lead has it and it has not ended. */
export const isUnstarted = (node: Pick<PlanGraphNode, 'issue' | 'state' | 'closed'>): boolean =>
  node.issue !== null && !node.closed && (node.state === 'queued' || node.state === 'settling')

/** The word of a queue kind; what waits on the machine says the host. */
export function holdWords(kind: string): string {
  const word = reasonOf({ state: 'queued', queueKind: kind })?.word ?? kind
  return HOST_WAIT_WORDS.has(word) ? `held by the host (${word})` : `held by ${word}`
}

/** A queue kind whose word is a clause of its own: a step reads it with no `held by` before it. */
const CLAUSE_HOLD_KINDS: ReadonlySet<string> = new Set(['tests'])

/** A step's hold: a clause or a pace reads as its own sentence, every other kind as `holdWords` names it. */
export function stepHoldWords(kind: string): string {
  // a pace, not a host or a place: `starts` alone after `held by` names no holder
  if (kind === 'aim') return 'held back by the pace of starts'
  if (CLAUSE_HOLD_KINDS.has(kind)) return reasonOf({ state: 'queued', queueKind: kind })?.word ?? kind
  return holdWords(kind)
}

const step = (waits: string, rest: Partial<StepWait> = {}): StepWait => ({
  waits,
  blocked: false,
  free: false,
  since: null,
  kind: null,
  ...rest,
})

export function waitsOf(node: PlanGraphNode, queue: QueueReasons | null, since: ReadonlyMap<string, Date>): StepWait {
  if (node.issue !== null && hasAgent(pulseStateOf({ state: node.state, queueKind: null }))) return step('in work')
  const root = node.root
  // a hold with no chain behind it leaves no root, or one that only names the node itself
  if (isUnstarted(node) && (root === null || (root.class === 'work' && root.ref === node.id))) {
    if (queue === null) return step('queued, reason unread')
    const kind = holdKindOf(queue.get(node.id))
    if (kind === null) return step('next in line', { free: true })
    const at = since.get(node.id) ?? null
    const ready = at === null ? '' : `ready since ${whenWords(at)}, `
    return step(`${ready}${stepHoldWords(kind)}, ${queueEndsWords(kind)}`, { blocked: true, since: at, kind })
  }
  if (root === null) {
    return node.state === 'waiting' ? step('waits', { blocked: true }) : step('free to start', { free: true })
  }
  const from = root.since === null ? '' : `, since ${root.since.slice(0, 10)}`
  const behind = root.ref === node.id || root.ref === 'hidden' ? '' : ` behind ${refOf(root.ref)}`
  return step(`waits${behind}: ${plain(root.why, 140)}${from}`, {
    blocked: true,
    since: root.since === null ? null : new Date(root.since),
  })
}

const SinceRow = z.object({ id: z.string(), since: z.date().nullable() })

/** Since when each Issue could start: its last entry into the queue, or its last edge released or blocker closed. */
export async function readReadySince(sql: SQL, ids: readonly string[]): Promise<Map<string, Date>> {
  if (ids.length === 0) return new Map()
  const rows: unknown[] = await sql`
    SELECT i.id, greatest(
      (SELECT max(e.at) FROM factory.issue_events e
        WHERE e.issue_id = i.id AND e.result = 'applied' AND e.to_state = 'queued'
          AND e.from_state IS DISTINCT FROM 'queued'),
      (SELECT max(p.satisfied_at) FROM factory.planning_edges p WHERE p.issue_id = i.id),
      (SELECT max(b.closed_at) FROM factory.planning_edges p JOIN factory.issues b ON b.id = p.after_issue
        WHERE p.issue_id = i.id AND b.state = 'closed')
    ) AS since
    FROM factory.issues i WHERE i.id IN ${sql(ids)}`
  return new Map(
    rows.map((raw) => SinceRow.parse(raw)).flatMap((row) => (row.since ? [[row.id, row.since] as const] : [])),
  )
}
