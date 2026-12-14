import type { SQL } from 'bun'
import {
  type ChainModel,
  type NeedItem,
  type NeedNext,
  type NeedNextKind,
  NEED_NEXT_KINDS,
  NEEDS_NEXT_MAX,
  reasonOf,
  type RoadmapModel,
  type SetByYou,
  YOURS_KINDS,
} from '@software-factory/contract'
import { projectOf } from '../kernel/project-of.ts'
import { queueKindOf, type QueueReasons, readOpenIssueRows } from './flow.ts'
import { holdsOf } from './holds.ts'
import { loadProjects } from './project-page.ts'
import { gateWords, plural } from './roadmap-roots.ts'
import type { ScopedSetting } from './set-by-you.ts'

/** `next` of the owner's list: his acts and holds by what they free, then the planning he owes. */

export type HeldCounts = NeedNext['holds']

/** The product that runs dry first, as one line. The roadmap has no work repo on it, so every caller may read it. */
export interface Planning {
  product: string
  words: string
}

/** An open referral to planning, with the words only a caller other than the read token sees. */
export interface PlanningAsk {
  referral: string
  from: string
  about: string
  ask: string
  by: string
}

/** How many referrals to planning get a line of their own; the last says how many more wait. */
const PLANNING_ASKS_MAX = 2

function askLines(asks: readonly PlanningAsk[], redact: boolean): NeedNext[] {
  const shown = asks.slice(0, PLANNING_ASKS_MAX)
  const more = asks.length - shown.length
  return shown.map((ask, i) => ({
    kind: 'planning',
    ref: ask.referral,
    words: `${ask.from} asks planning${redact ? '' : `: ${ask.ask} (${ask.about})`}, by ${dayOf(ask.by)}${
      more > 0 && i === shown.length - 1 ? `; ${more} more` : ''
    }`,
    holds: { rows: 0, issues: 0 },
    since: null,
    tried: null,
  }))
}

/** An unknown stored kind is no reason to fail the whole read: it names no drain. */
function keptByDrain(state: string, waitReason: string | null, queueKind: string | null): boolean {
  try {
    return reasonOf({ state, waitReason, queueKind })?.kind === 'drain'
  } catch {
    return false
  }
}

/**
 * What each of his settings holds, by its id. A live drain holds the Issues it keeps out and everything behind them; a
 * pause holds its Issue and everything behind it; a drain past its end holds nothing. Read-only SQL.
 */
export async function readSettingHolds(
  sql: SQL,
  settings: readonly ScopedSetting[],
  input: { now: Date; chain: ChainModel; queue?: QueueReasons | null },
): Promise<Map<string, HeldCounts>> {
  if (settings.length === 0) return new Map()
  const behind = holdsOf(input.chain)
  const queueKind = queueKindOf(input.queue ?? undefined)
  const projects = await loadProjects(sql)
  const drained = (await readOpenIssueRows(sql))
    .filter((issue) => keptByDrain(issue.state, issue.wait_reason, queueKind(issue.id)))
    // a stored repo may still be a path, which a switch's project name does not equal
    .map((issue) => ({ id: issue.id, project: projectOf(projects, issue.repo)?.name ?? issue.repo }))
  const countsOf = (heads: readonly string[]): HeldCounts => {
    const issues = new Set(heads)
    const rows = new Set<string>()
    for (const head of heads) {
      const held = behind(head)
      for (const { issue } of held.issues) issues.add(issue)
      for (const { row } of held.rows) rows.add(row)
    }
    return { rows: rows.size, issues: issues.size }
  }
  return new Map(
    settings.map((setting) => {
      if (setting.issue !== null) return [setting.id, countsOf([setting.issue])]
      const over = setting.until !== null && Date.parse(setting.until) <= input.now.getTime()
      const kept = over ? [] : drained.filter((issue) => setting.repo === null || issue.project === setting.repo)
      return [setting.id, countsOf(kept.map((issue) => issue.id))]
    }),
  )
}

/** A date as the line says it: `11 Dec`. */
const dayOf = (iso: string): string =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

/**
 * The product that runs dry first, as one line: its runnable days, then the rows that wait on dates, apart, with the next
 * date. Of those that run dry, the one with the fewest runnable days; with none, the first one the roadmap says has no open row.
 */
export function planningOf(roadmap: Pick<RoadmapModel, 'groups' | 'toPlan'>): Planning | null {
  const products = new Map(roadmap.groups.flatMap((group) => group.products.map((p) => [p.name, p] as const)))
  const runnableOf = (product: string): number => products.get(product)?.horizon.days ?? 0
  const [driest] = roadmap.toPlan
    .filter((entry) => entry.health === 'runsDry')
    .sort((a, b) => runnableOf(a.product) - runnableOf(b.product))
  const entry = driest ?? roadmap.toPlan[0]
  if (!entry) return null
  if (!driest) return { product: entry.product, words: `plan ${entry.product}, no open row, ${entry.start}` }
  const dated = products.get(entry.product)?.dated
  const waiting =
    dated && dated.rows > 0 && dated.next !== null
      ? `; ${dated.rows} ${dated.rows === 1 ? 'row waits' : 'rows wait'} on their dates, next ${dayOf(dated.next)}`
      : ''
  return {
    product: entry.product,
    words: `plan ${entry.product}, ${plural(runnableOf(entry.product), 'day')} runnable${waiting}, ${entry.start}`,
  }
}

const yours: ReadonlySet<string> = new Set(YOURS_KINDS)
const weightOf = (line: NeedNext): number => line.holds.rows + line.holds.issues
const rankOf = (kind: NeedNextKind): number => NEED_NEXT_KINDS.indexOf(kind)

/**
 * The list, from the items and settings as the caller may read them (redacted already). An act of his is listed whatever
 * it holds; a setting only when lifting it frees something.
 */
export function nextOf(input: {
  items: readonly NeedItem[]
  setByYou: readonly SetByYou[]
  settingHolds: ReadonlyMap<string, HeldCounts>
  planning: Planning | null
  /** open referrals to planning, oldest first */
  asks?: readonly PlanningAsk[]
  redact?: boolean
}): NeedNext[] {
  const acts = input.items.flatMap((item): NeedNext[] => {
    if (!yours.has(item.kind)) return []
    const holds = { rows: item.holds.rows, issues: item.holds.issues.length }
    // a gate's title is its question: the line adds what tells him what answering frees and when it answers itself
    const words =
      item.kind === 'gate'
        ? gateWords({
            question: item.title,
            id: item.id,
            ageMs: item.ageMs,
            holdsRows: holds.rows,
            holdsIssues: holds.issues,
            defaultAt: item.defaultAt,
          })
        : item.title
    return [
      {
        kind: item.kind as NeedNextKind,
        ref: item.id,
        words,
        holds,
        since: item.since,
        tried: item.tried,
      },
    ]
  })
  const settings = input.setByYou.flatMap((setting): NeedNext[] => {
    const holds = input.settingHolds.get(setting.id)
    if (!holds || holds.rows + holds.issues === 0) return []
    return [
      {
        kind: setting.kind,
        ref: setting.id,
        words: setting.kind === 'pause' ? `Paused: ${setting.title}` : setting.title,
        holds,
        since: setting.since,
        tried: null,
      },
    ]
  })
  const ranked = [...acts, ...settings].sort(
    (a, b) =>
      weightOf(b) - weightOf(a) || rankOf(a.kind) - rankOf(b.kind) || (a.since ?? '').localeCompare(b.since ?? ''),
  )
  const owed = askLines(input.asks ?? [], input.redact ?? false)
  if (input.planning) {
    owed.push({
      kind: 'planning',
      ref: input.planning.product,
      words: input.planning.words,
      holds: { rows: 0, issues: 0 },
      since: null,
      tried: null,
    })
  }
  return [...ranked.slice(0, NEEDS_NEXT_MAX - owed.length), ...owed]
}
