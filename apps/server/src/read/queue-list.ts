import {
  isQueueKind,
  limitName,
  OTHER_WORK,
  queueEndsWords,
  type QueueListEntry,
  type QueueListModel,
  type QueueListQuery,
  REASONS,
  type WaitCause,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { liveQueueRows, QueueRow, type QueueReasons, readOpenIssueRows } from './flow.ts'
import { holdsOf, queueOf, readProductRows } from './now.ts'
import { changeTitle } from './plain.ts'
import { issueNames, shortOf } from './short-name.ts'
import { isWorkRepo, loadOpenProjects } from './work.ts'

/** A look older than this is shown as old. */
const OLD_LOOK_MS = 10 * 60_000

/** One entry of a look, as admission left it (`app/capacity-admit.ts`, `QueueEntry`). */
export interface LookEntry {
  issue: string
  project: string | null
  kind: string
  landing?: boolean
  size?: 'small' | 'medium' | 'large' | null | undefined
  plan?: string | null
  reason: LookReason | null
  reasons?: readonly LookReason[]
}

export interface LookReason {
  kind: string
  message: string
  opensAt: Date | null
  /** a wait for a time, as fields */
  cause?: WaitCause
  /** a wait on other changes: which, the first first */
  waitsFor?: readonly string[]
  /** a plan's hold: who set it, since when */
  by?: string
  since?: string
}

export interface QueueListSources {
  sql: SQL
  productsFile: string
  /** the newest look and its reasons by Issue; null: none since the server started */
  look: { at: Date; queue: readonly LookEntry[]; reasons: QueueReasons } | null
}

const NextRow = z.object({ issue_id: z.string(), at: z.date(), why: z.string(), auto: z.boolean() })
const UNSTARTED: ReadonlySet<string> = new Set(['queued', 'settling'])

const endsOf = (kind: string): { by: (typeof REASONS)['claim']['ends']; words: string } => ({
  by: isQueueKind(kind) || kind === 'settling' ? REASONS[kind].ends : 'machine',
  words: queueEndsWords(kind),
})

export async function readQueueList(
  sources: QueueListSources,
  options: { now: Date; query: QueueListQuery; names: boolean },
): Promise<QueueListModel> {
  const { sql, look } = sources
  const { now, query, names } = options
  const at = now.toISOString()
  if (!look) {
    const unread = { state: 'unread', readAt: null } as const
    return { at, look: unread, counts: null, products: [], groups: [], matched: 0, entries: null }
  }
  const [open, rows, openProjects, nextRows, switchRows] = await Promise.all([
    readOpenIssueRows(sql),
    readProductRows(sql, sources.productsFile),
    loadOpenProjects(sql),
    sql`SELECT issue_id, at, why, auto FROM factory.queue_next WHERE ended_at IS NULL`,
    sql`SELECT project, state, prio, set_at, set_by, reason, until, paused FROM factory.capacity_queue_states`,
  ])
  const next = new Map((nextRows as unknown[]).map((raw) => NextRow.parse(raw)).map((row) => [row.issue_id, row]))
  const paused = new Map(
    liveQueueRows(
      (switchRows as unknown[]).map((raw) => QueueRow.parse(raw)),
      now,
    ).flatMap((row) => (row.paused && row.set_by ? [[row.project, { by: row.set_by, since: row.set_at }]] : [])),
  )
  const byId = new Map(open.map((issue) => [issue.id, issue]))
  const waiting = new Map(open.filter((issue) => UNSTARTED.has(issue.state)).map((issue) => [issue.id, issue]))
  const looked = look.queue.filter((entry) => waiting.has(entry.issue))
  const seen = new Set(looked.map((entry) => entry.issue))
  // filed since the look: at the end, with no reason yet, as the counts have them
  const unlooked = [...waiting.values()]
    .filter((issue) => !seen.has(issue.id))
    .map((issue): LookEntry => ({ issue: issue.id, project: null, kind: issue.kind ?? 'chore', reason: null }))
  const hidden = (repo: string): boolean => !names && isWorkRepo(repo, openProjects)
  const given = await issueNames(sql, byId.keys())

  const all = [...looked, ...unlooked].flatMap((entry, i): QueueListEntry[] => {
    const issue = waiting.get(entry.issue)
    if (!issue) return []
    const secret = hidden(issue.repo)
    const holds = holdsOf(issue.state, look.reasons, issue.id)
    const settling = issue.state === 'settling'
    const found: readonly LookReason[] = settling
      ? [{ kind: 'settling', message: '', opensAt: null }]
      : (entry.reasons ?? (entry.reason ? [entry.reason] : []))
    // the one the counts name it by stands first, whatever admission looked at first
    const reasons = [...found].sort((a, b) => Number(b.kind === holds[0]) - Number(a.kind === holds[0]))
    const first = reasons[0]
    const blocker = first?.kind === 'chain' ? byId.get(first.waitsFor?.[0] ?? '') : undefined
    const held =
      first?.kind === 'drain'
        ? paused.get(entry.project ?? '')
        : first?.by !== undefined && first.since !== undefined && first.kind === 'plan_paused'
          ? { by: first.by, since: new Date(first.since) }
          : undefined
    const entryNext = next.get(issue.id)
    return [
      {
        place: i + 1,
        issue: issue.id,
        title: secret ? OTHER_WORK : changeTitle(issue.title),
        short: secret ? OTHER_WORK : shortOf(given.get(issue.id), issue.title, issue.repo),
        product: rows.rowOf(issue.repo) || OTHER_WORK,
        plan: secret || !entry.plan ? null : entry.plan.slice(entry.plan.indexOf('/') + 1),
        size: entry.size ?? null,
        since: issue.since.toISOString(),
        canStart: holds.length === 0,
        first: entry.kind === 'incident' ? 'fix' : entry.landing ? 'landing' : null,
        next: entryNext
          ? { at: entryNext.at.toISOString(), auto: entryNext.auto, why: secret ? '' : entryNext.why }
          : null,
        reasons: reasons.map((reason) => ({
          kind: reason.kind,
          words: limitName(reason.kind),
          message: secret ? '' : reason.message,
          opensAt: reason.opensAt?.toISOString() ?? null,
          ...(reason.cause && !secret ? { cause: reason.cause } : {}),
        })),
        ends: first ? endsOf(first.kind) : null,
        waitsOn:
          blocker && !hidden(blocker.repo)
            ? {
                issue: blocker.id,
                title: changeTitle(blocker.title),
                short: shortOf(given.get(blocker.id), blocker.title, blocker.repo),
              }
            : null,
        pause: held && !secret ? { by: held.by, since: held.since.toISOString() } : null,
      },
    ]
  })

  const split = queueOf(open, rows, look.reasons)
  const sum = (counts: ReadonlyMap<string, number>): number => [...counts.values()].reduce((a, b) => a + b, 0)
  const wanted = all.filter(
    (entry) =>
      (query.product === undefined || entry.product === query.product) &&
      (query.reason === undefined || entry.reasons[0]?.kind === query.reason),
  )
  const groups = new Map<string, number>()
  for (const entry of wanted) {
    const kind = entry.canStart ? undefined : entry.reasons[0]?.kind
    if (kind !== undefined) groups.set(kind, (groups.get(kind) ?? 0) + 1)
  }
  const canStart = sum(split.canStart)
  const cannotYet = sum(split.cannotYet)
  return {
    at,
    look: {
      state: now.getTime() - look.at.getTime() > OLD_LOOK_MS ? 'old' : 'ok',
      readAt: look.at.toISOString(),
    },
    counts: { queued: canStart + cannotYet, canStart, cannotYet },
    products: [...new Set(all.map((entry) => entry.product))].sort((a, b) => a.localeCompare(b)),
    groups: [...groups]
      .map(([kind, n]) => ({ kind, words: limitName(kind), ends: endsOf(kind), count: n }))
      .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind)),
    matched: wanted.length,
    entries: query.limit === undefined ? wanted : wanted.slice(0, query.limit),
  }
}
