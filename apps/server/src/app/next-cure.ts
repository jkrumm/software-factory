import {
  CURE_OTHERS,
  type CureLimit,
  curesLimit,
  isCureLimit,
  isPaused,
  LIMIT_NOW_STALE_MS,
  type LimitNowReply,
  UNSTARTED_ISSUE_STATES,
  whenWords,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import {
  chooseCure,
  type Cure,
  type CureIssue,
  findingCure,
  JUDGED_HOURS,
  shownCure,
  standingLimits,
} from '../domains/improve/next-cure.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import {
  type CureIssueRow,
  type CureRows,
  type QueueDrain,
  readCureFacts,
  readCureIssues,
  readProjectNames,
  readQueueDrains,
} from '../read/limit-cure.ts'
import { projectOf } from '../kernel/project-of.ts'
import { drainPasses } from '../domains/capacity/admission.ts'
import { WHOLE_QUEUE } from '../domains/capacity/queue-state.ts'
import { isUrgent } from '../domains/planning/queue.ts'
import type { CureLines } from '../read/packet-throughput-manager.ts'
import { readWaitingRepairs } from '../read/team-wake-facts.ts'
import type { PlanningDeps } from './planning-deps.ts'
import { putNext } from './queue-next.ts'
import { namedChange } from '../read/short-name.ts'

/** A shipped cure is named this long while its limit still holds. */
const LIVE_MS = 7 * 86_400_000

const curesOf = ({ said, found }: CureRows): Cure[] => [
  ...said.flatMap(({ issue, kind, project }) => (isCureLimit(kind) ? [{ issue, kind, project }] : [])),
  ...found.flatMap(({ issue, kpi, subject }) => {
    const cure = findingCure(kpi, subject)
    return cure ? [{ issue, ...cure }] : []
  }),
]

/** A hold of the queue on an unstarted Issue: its project's pause or drain, or the whole queue's drain. */
type QueueHold = 'paused' | 'draining'

const HELD_WORDS: Record<QueueHold, string> = {
  paused: 'is paused with its project',
  draining: 'waits for a drain',
}

/**
 * Why the queue holds back an unstarted Issue of `project` at this minute: the whole queue's drain holds everything, a
 * project's drain holds unless `drainPasses` lets the Issue through. Null: nothing holds it.
 */
function queueHoldOf(
  row: Pick<CureIssueRow, 'state' | 'kind' | 'security'>,
  project: string | null,
  drains: readonly QueueDrain[],
): QueueHold | null {
  if (!(UNSTARTED_ISSUE_STATES as readonly string[]).includes(row.state)) return null
  if (drains.some((drain) => drain.project === WHOLE_QUEUE)) return 'draining'
  const own = drains.find((drain) => drain.project === project)
  if (!own) return null
  const paused = isPaused({ state: 'drain', ...own })
  const passes = drainPasses({ project, paused, urgent: isUrgent({ kind: row.kind ?? '' }), securityFix: row.security })
  if (passes) return null
  return paused ? 'paused' : 'draining'
}

/** The queue hold of each cure Issue that has one, by the name of its project (`projectOf`, as admission names it). */
async function holdsOf(sql: SQL, rows: readonly CureIssueRow[], now: Date): Promise<ReadonlyMap<IssueId, QueueHold>> {
  const projects = await readProjectNames(sql)
  const drains = await readQueueDrains(sql, now)
  const holds = new Map<IssueId, QueueHold>()
  for (const row of rows) {
    const hold = queueHoldOf(row, projectOf(projects, row.repo)?.name ?? null, drains)
    if (hold) holds.set(row.id, hold)
  }
  return holds
}

/** What the open Issues cure, as said or as their finding's figure says. An unstarted one its queue holds is no repair at work. */
export async function openCures(sql: SQL, now: Date): Promise<CureLimit[]> {
  const cures = curesOf(await readCureFacts(sql, 0))
  // nothing shipped after `now`: only the open ones come back
  const rows = await readCureIssues(sql, [...new Set(cures.map((cure) => cure.issue))], now)
  const open = new Set(rows.map((row) => row.id))
  const holds = await holdsOf(sql, rows, now)
  return cures.flatMap(({ issue, kind, project }) => (open.has(issue) && !holds.has(issue) ? [{ kind, project }] : []))
}

export interface NextCureDeps extends PlanningDeps {
  sql: SQL
  /** the queued Issues nothing but capacity holds (`capacity-admit.ts`) */
  freeButForCapacity: () => Promise<Result<readonly IssueId[], PortError>>
}

/** The Issues that cure this limit: of its project or of the kind everywhere. */
export async function cureIssuesOf(sql: SQL, limit: CureLimit): Promise<ReadonlySet<IssueId>> {
  const facts = await readCureFacts(sql, JUDGED_HOURS)
  return new Set(curesOf(facts).flatMap((cure) => (curesLimit(cure, limit) ? [cure.issue] : [])))
}

/**
 * What cures each limit: the open Issues a person tied to it or whose finding says so. When the only ones are held by their
 * queue, the line says why: no repair at work. A limit whose young repair has no verdict ends with that repair.
 */
export async function cureLines(sql: SQL, now: Date): Promise<CureLines> {
  const facts = await readCureFacts(sql, JUDGED_HOURS)
  const cures = curesOf(facts)
  const rows = await readCureIssues(sql, [...new Set(cures.map((cure) => cure.issue))], now)
  const holds = await holdsOf(sql, rows, now)
  const byId = new Map(rows.map((row) => [row.id, row]))
  const waiting = await readWaitingRepairs(sql, now)
  const openWords = (limit: CureLimit): string => {
    const ids = [...new Set(cures.flatMap((cure) => (curesLimit(cure, limit) ? [cure.issue] : [])))]
    const tied = ids.flatMap((id) => {
      const row = byId.get(id)
      return row ? [row] : []
    })
    const working = tied.filter((row) => !holds.has(row.id))
    if (working.length > 0) return `, cured by ${working.map((row) => `${row.id} (${row.state})`).join(', ')}`
    const held = tied.flatMap((row) => {
      const why = holds.get(row.id)
      return why ? [`${row.id} ${HELD_WORDS[why]}`] : []
    })
    return held.length > 0 ? `, no repair at work; ${held.join(', ')}` : ''
  }
  return ({ kind, project }) => {
    if (kind === 'quiet' || kind === 'idle') return ''
    if (!isCureLimit(kind)) return ', no repair'
    const limit: CureLimit = { kind, project }
    // the newest one, which holds the limit longest
    const young = waiting.findLast((one) => curesLimit(one, limit))
    const judged = young ? `, repair ${young.repair}, judged from ${whenWords(young.from)}` : ''
    return `${openWords(limit)}${judged}` || ', no repair'
  }
}

/** One look for the cure of a standing limit; its line says which Issue it put first, empty when none. */
export async function nextCure(deps: NextCureDeps): Promise<Result<string, PortError>> {
  const now = deps.clock.now()
  const facts = await readCureFacts(deps.sql, JUDGED_HOURS)
  const limits = standingLimits({ now, present: facts.present, hours: facts.hours })
  const cures = curesOf(facts)
  if (limits.length === 0 || cures.length === 0) return ok('')
  const free = await deps.freeButForCapacity()
  if (!free.ok) return free
  return deps.uow.run(async (stores) => {
    await stores.capacity.lock()
    const open = await stores.capacity.nextEntries()
    const chosen = chooseCure({
      limits,
      cures,
      undone: facts.undone,
      autoOpen: open.some((entry) => entry.auto),
      free: new Set(free.value.filter((issue) => !open.some((entry) => entry.issue === issue))),
    })
    if (!chosen) return ok('')
    const { kind, project } = chosen.limit
    const why = `cures ${project ? `${kind}:${project}` : kind}`
    const put = await putNext(stores, { issue: chosen.issue, why, by: 'factory', auto: true, now })
    // it closed or started since the queue was looked at: the next pass chooses again
    return ok(put.ok && put.value.stored ? `cure next: ${chosen.issue}` : '')
  })
}

function cureIssue(row: CureIssueRow, undone: ReadonlySet<IssueId>): CureIssue {
  const live = row.state === 'watching' || row.state === 'closed'
  const next = !live && row.next_at !== null
  const unstarted = (UNSTARTED_ISSUE_STATES as readonly string[]).includes(row.state)
  const state = live ? 'live' : next ? 'next' : unstarted ? 'waiting' : 'building'
  return {
    issue: row.id,
    state,
    since: live ? (row.shipped_at ?? row.closed_at) : next ? row.next_at : state === 'building' ? row.started_at : null,
    auto: next && (row.next_auto ?? false),
    undone: undone.has(row.id),
  }
}

/**
 * The cure of the present limit for `GET /v1/limit`, or of the limit `of` names. An Issue of a work repo or of no known
 * project is not named (`named`). A null `cure`: no look, a stale one, or a limit nothing can repair.
 */
export async function limitCure(
  sql: SQL,
  now: Date,
  named: (repo: string) => boolean,
  of?: { kind: string; project: string | null },
): Promise<Pick<LimitNowReply, 'cure' | 'others'>> {
  const facts = await readCureFacts(sql, JUDGED_HOURS)
  const { present } = facts
  const fresh = present && now.getTime() - present.seenAt.getTime() <= LIMIT_NOW_STALE_MS ? present : null
  const asked = of ?? fresh
  const kind = asked?.kind ?? null
  if (!asked || !kind || !isCureLimit(kind)) return { cure: null, others: [] }
  const limit = { kind, project: asked.project }
  const ids = [...new Set(curesOf(facts).flatMap((cure) => (curesLimit(cure, limit) ? [cure.issue] : [])))]
  const rows = new Map(
    (await readCureIssues(sql, ids, new Date(now.getTime() - LIVE_MS)))
      .filter((row) => named(row.repo))
      .map((row) => [row.id, row]),
  )
  const { cure, others } = shownCure([...rows.values()].map((row) => cureIssue(row, facts.undone)))
  const words = (issue: IssueId): { title: string; short: string } => {
    const row = rows.get(issue)
    if (row?.title) return namedChange(row.name, row.title, row.repo)
    const number = `Issue ${issueNumber(issue)}`
    return { title: number, short: number }
  }
  return {
    cure: cure ? { ...cure, ...words(cure.issue), since: cure.since?.toISOString() ?? null } : 'none',
    others: others.slice(0, CURE_OTHERS).map((one) => ({ issue: one.issue, ...words(one.issue), state: one.state })),
  }
}
