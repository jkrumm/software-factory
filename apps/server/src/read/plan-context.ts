import {
  PLAN_CONTEXT_BYTES,
  PLAN_CONTEXT_DAYS,
  PLAN_CONTEXT_LIST,
  PLAN_CONTEXT_ROWS,
  type ChainNode,
  type PlanContext,
  type PlanContextHold,
  type PlanContextIssue,
  type PlanContextRow,
  type PlanContextRoot,
  type ProjectMerge,
  type ProjectPlanModel,
  type PulseHold,
} from '@software-factory/contract'
import { budgetsOf, DEFAULT_SLOT_RUN_MS, durationMs } from '@software-factory/contract/project'
import type { SQL } from 'bun'
import * as z from 'zod'
import { projectOf } from '../kernel/project-of.ts'
import { COUNTED_RUN, newestAttempt } from './ci-attempts.ts'
import { readChain } from './chain.ts'
import { holdsOf, nodeName, rootsOf } from './holds.ts'
import { readMergeWindows } from './merge-windows.ts'
import { type Project, loadProjects } from './project-page.ts'
import { readPulse, type PulseHost, type SlotsReading } from './pulse.ts'
import type { QueueReasons } from './flow.ts'

/**
 * The packet a planning sitting reads before its first question (`GET /v1/planning/context`): the repo's merge price, its
 * open and unfiled work with the root of each wait, and the holds. The facts are read once by `readPlanContext`;
 * `planContextOf` is pure, so a fixture answers it. Only what the factory knows: library pins, consumers, users and
 * telemetry are the sitting's own reads.
 */

const WORD_MAX = 200
const TITLE_MAX = 120
const ROOTS_PER_ITEM = 3
const ROOTS_PER_HOLD = 3
/** The caps tried in turn until the packet fits its entries and bytes: the standard first, then fewer. */
const CAPS = [PLAN_CONTEXT_LIST, 6, 3, 1] as const

/** One line, cut with `…` when longer than `max`. */
const cut = (text: string, max: number): string => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length <= max ? one : `${one.slice(0, max - 1).trimEnd()}…`
}

/** What the CI ledger says of the repo over the days: runs counted once each, every attempt that did not succeed. */
export interface CiRuns {
  runs: number
  failedRuns: number
}

export interface PlanContextFacts {
  now: Date
  project: Project
  /** the project's plan as `plan show` gives it, masked for the reader */
  plan: ProjectPlanModel
  chain: Pick<Parameters<typeof rootsOf>[0], 'edges'> & { nodes: readonly ChainNode[] }
  /** the Pulse's holds, every repo's */
  holds: readonly PulseHold[]
  /** the stored projects, to tell which project an Issue's repo text belongs to */
  projects: readonly { name: string; repo: string }[]
  ci: CiRuns
  /** the merge window over the same days; null: none was held */
  window: ProjectMerge | null
}

const Budgets = z.object({
  budgets: z
    .object({ fast: z.string().optional(), peak: z.string().optional(), fail: z.string().optional() })
    .prefault({}),
})

const count = (values: Iterable<string>): Record<string, number> => {
  const counts: Record<string, number> = {}
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1
  return counts
}

const capped = <T>(all: readonly T[], cap: number) => ({
  total: all.length,
  cut: Math.max(0, all.length - cap),
  items: all.slice(0, cap),
})

/** The entries a packet shows over all its lists, the held Issues of each hold included. */
const entriesOf = (context: PlanContext): number =>
  context.work.issues.list.items.length +
  context.work.rows.filable.items.length +
  context.work.rows.waiting.items.length +
  context.holds.items.length +
  context.holds.items.reduce((sum, hold) => sum + hold.held.items.length, 0)

export const bytesOf = (context: PlanContext): number => new TextEncoder().encode(JSON.stringify(context)).length

/** The Issue's own word for where it stands. */
const wordOf = (node: ChainNode): string => cut(node.stands?.reason ?? node.state, 60)

export function planContextOf(facts: PlanContextFacts): PlanContext {
  const { project, plan, chain } = facts
  const roots = rootsOf(chain)
  const behind = holdsOf(chain)
  const nodes = new Map(chain.nodes.map((node) => [node.id, node]))

  const rootOf = (id: string): PlanContextRoot => {
    const node = nodes.get(id)
    if (!node) return { id: nodeName(id), kind: id.startsWith('row:') ? 'row' : 'issue', why: 'unknown' }
    if (node.kind === 'row') return { id: nodeName(id), kind: 'row', why: node.planned ?? node.state }
    return { id, kind: 'issue', why: wordOf(node) }
  }

  // -- the project's open Issues ------------------------------------------------------------------------------------
  const mine = chain.nodes.filter(
    (node) =>
      node.kind === 'issue' &&
      node.state !== 'closed' &&
      node.repo !== null &&
      projectOf(facts.projects, node.repo)?.name === project.name,
  )
  const holdOf = new Map(facts.holds.map((hold) => [hold.issue, hold]))
  const waits = (node: ChainNode): boolean => node.state === 'waiting' || holdOf.has(node.id)
  const sinceOf = (node: ChainNode): string | null => holdOf.get(node.id)?.since ?? node.since
  const issueOf = (node: ChainNode): PlanContextIssue => ({
    issue: node.id,
    title: cut(node.title, TITLE_MAX),
    state: node.state,
    word: wordOf(node),
    since: sinceOf(node),
    roots: roots(node.id).slice(0, ROOTS_PER_ITEM).map(rootOf),
  })
  const rank = (node: ChainNode): number => (waits(node) ? 0 : node.state === 'queued' ? 1 : 2)
  const oldest = (a: ChainNode, b: ChainNode): number =>
    (sinceOf(a) ?? '').localeCompare(sinceOf(b) ?? '') || a.id.localeCompare(b.id, 'en', { numeric: true })
  const issues = [...mine].sort((a, b) => rank(a) - rank(b) || oldest(a, b))
  const oldestWait = mine.filter(waits).sort(oldest)[0]

  // -- the plan's rows ------------------------------------------------------------------------------------------------
  const rowNode = (key: string): ChainNode | undefined => nodes.get(`row:${project.name}:${key}`)
  const rowOf = (row: ProjectPlanModel['rows'][number]): PlanContextRow => {
    const node = rowNode(row.key)
    const own = node ? roots(node.id).slice(0, ROOTS_PER_ITEM).map(rootOf) : []
    return {
      key: row.key,
      title: row.title === null ? null : cut(row.title, TITLE_MAX),
      state: row.state,
      reason: row.reason === null ? null : cut(row.reason, WORD_MAX),
      after: row.after.slice(0, 6),
      what: row.what === null ? null : cut(row.what, TITLE_MAX),
      // a row that waits for a date or for a closed-without-shipping blocker is its own root
      roots: own.length > 0 || !node || row.state !== 'waiting' ? own : [rootOf(node.id)],
    }
  }
  const filable = plan.rows.filter((row) => row.state === 'filable').map(rowOf)
  const waiting = plan.rows.filter((row) => row.state === 'waiting').map(rowOf)

  // -- the holds: a drain, a date and a Spec are set (or not) by someone; a chain wait is the root's, not a hold ---------
  const groups = new Map<string, PulseHold[]>()
  for (const hold of facts.holds) {
    const node = nodes.get(hold.issue)
    if (hold.kind === 'chain' || !node || !mine.includes(node)) continue
    const key = [hold.kind, hold.project ?? '', hold.setBy ?? '', hold.until ?? ''].join('|')
    groups.set(key, [...(groups.get(key) ?? []), hold])
  }
  const holdsOut = [...groups.values()].map((held): PlanContextHold => {
    const first = held[0] as PulseHold
    const members = new Set(held.map((hold) => hold.issue))
    const downstream = held.map((hold) => ({ head: hold.issue, ...behind(hold.issue) }))
    const issuesBehind = new Set(downstream.flatMap((d) => d.issues.map((i) => i.issue)).filter((i) => !members.has(i)))
    const rowsBehind = new Set(downstream.flatMap((d) => d.rows.map((r) => r.row)))
    const subject =
      first.kind === 'drain'
        ? first.project === null
          ? 'the whole queue'
          : `project ${first.project}`
        : first.kind === 'date'
          ? `not before ${first.until ?? 'a filed date'}`
          : first.kind === 'gate'
            ? `a gate outside the chain, read next at ${first.until ?? 'the next pass'}`
            : "a Spec's verdict"
    const endsBy =
      first.kind === 'drain'
        ? first.until !== null
          ? `its end at ${first.until}`
          : first.release
            ? `only a word: ${first.release}`
            : 'only a word'
        : first.kind === 'date'
          ? `the clock at ${first.until ?? 'its date'}`
          : first.kind === 'gate'
            ? 'the planning pass reading the gate'
            : "the owner's verdict on its Spec"
    return {
      kind: first.kind,
      subject,
      setBy: first.setBy,
      since: held.map((hold) => hold.since).sort()[0] ?? first.since,
      reason: first.reason === null ? null : cut(first.reason, WORD_MAX),
      endsBy: cut(endsBy, WORD_MAX),
      until: first.until,
      held: { total: held.length, cut: 0, items: held.map((hold) => hold.issue) },
      behind: {
        issues: issuesBehind.size,
        rows: rowsBehind.size,
        roots: downstream
          .map((d) => ({
            id: d.head,
            issues: d.issues.filter((i) => !members.has(i.issue)).length,
            rows: d.rows.length,
          }))
          .filter((d) => d.issues + d.rows > 0)
          .sort((a, b) => b.issues + b.rows - (a.issues + a.rows) || a.id.localeCompare(b.id, 'en', { numeric: true }))
          .slice(0, ROOTS_PER_HOLD),
      },
    }
  })
  // the holds with the most waiting behind them first; one nobody dated or set before the rest
  const weight = (hold: PlanContextHold): number => hold.behind.issues + hold.behind.rows + hold.held.total
  const undated = (hold: PlanContextHold): number => (hold.kind === 'drain' && hold.until === null ? 1 : 0)
  holdsOut.sort((a, b) => undated(b) - undated(a) || weight(b) - weight(a) || a.subject.localeCompare(b.subject))

  // -- the project and its merge price ---------------------------------------------------------------------------------
  const stored = project.stored
  const budgetFile = Budgets.parse(project.raw).budgets
  const budgets = budgetsOf({ budgets: budgetFile, checks: stored.checks ?? null })
  const shipVia = stored.ship.some((rule) => rule.via === 'pr') ? 'pr' : 'push'
  const lanes = Object.fromEntries(Object.entries(stored.lanes).map(([lane, { leads }]) => [lane, leads]))
  const slotMs = (stored.slots.run === undefined ? undefined : durationMs(stored.slots.run)) ?? DEFAULT_SLOT_RUN_MS
  const merges = facts.window?.merges ?? 0

  const build = (cap: number): PlanContext => ({
    at: facts.now.toISOString(),
    project: {
      name: project.name,
      source: project.source,
      work: project.work,
      leads: stored.leads,
      ship: stored.ship.map((rule) => rule.via),
      checks: stored.checks ?? null,
      ciAfterPush: stored.checks?.ci === true && shipVia !== 'pr',
      deploy: {
        mode: stored.deploy.mode,
        hold: stored.deploy.hold,
        targets: stored.deploy.targets.slice(0, 6).map(({ name, verify }) => ({ name, verify })),
        probes: stored.deploy.probes.length,
      },
      lanes,
      slotRun: stored.slots.run ?? null,
      budgets: { fastMs: budgets.fastMs, peakMib: budgets.peakMib, failShare: budgets.failShare },
      signals: Object.keys(stored.signals),
      projectError: project.error === null ? null : cut(project.error, WORD_MAX),
      planError: plan.error === null ? null : cut(plan.error, WORD_MAX),
    },
    mergePrice: {
      shipVia,
      fastCheck: budgets.fastTarget,
      fastBudgetMs: budgets.fastMs,
      slotRunMinutes: Math.round((slotMs / 60_000) * 10) / 10,
      lanes,
      ci: {
        days: PLAN_CONTEXT_DAYS,
        runs: facts.ci.runs,
        failedRuns: facts.ci.failedRuns,
        merges,
        runsPerMerge: merges === 0 ? null : Math.round((facts.ci.runs / merges) * 10) / 10,
      },
      window: facts.window,
    },
    work: {
      issues: {
        open: mine.length,
        byState: count(mine.map((node) => node.state)),
        oldestWait: oldestWait ? issueOf(oldestWait) : null,
        list: { ...capped(issues, cap), items: issues.slice(0, cap).map(issueOf) },
      },
      rows: {
        byState: count(plan.rows.map((row) => row.state)),
        filable: capped(filable, cap),
        waiting: capped(waiting, cap),
      },
    },
    holds: {
      ...capped(holdsOut, cap),
      items: holdsOut.slice(0, cap).map((hold) => ({ ...hold, held: capped(hold.held.items, cap) })),
    },
  })
  // the largest caps that keep the packet inside its entries and bytes; one entry a list is the floor
  for (const cap of CAPS) {
    const context = build(cap)
    if (entriesOf(context) <= PLAN_CONTEXT_ROWS && bytesOf(context) <= PLAN_CONTEXT_BYTES) return context
  }
  return build(1)
}

const CiRow = z.object({ runs: z.coerce.number(), failed: z.coerce.number() })

/** The CI ledger's counted runs of a repo over the days before `to`: each run once as its newest attempt, every non-green attempt as a failure. */
async function readCiRuns(sql: SQL, repo: string, to: Date): Promise<CiRuns> {
  const from = new Date(to.getTime() - PLAN_CONTEXT_DAYS * 86_400_000)
  const [row] = (await sql`
    WITH counted AS (
      SELECT conclusion, ${sql.unsafe(newestAttempt('ci_runs'))} AS newest
      FROM factory.ci_runs
      WHERE repo = ${repo} AND ${sql.unsafe(COUNTED_RUN)} AND finished_at >= ${from} AND finished_at < ${to})
    SELECT count(*) FILTER (WHERE newest) AS runs, count(*) FILTER (WHERE conclusion <> 'success') AS failed FROM counted`) as unknown[]
  const parsed = CiRow.parse(row)
  return { runs: parsed.runs, failedRuns: parsed.failed }
}

/**
 * One project's packet over the database: the stored project, its merge window and CI runs, the chain and the Pulse's holds.
 * The plan comes in as `plan show` gives it (masked for the reader); null: no project has the name, or it is a work
 * project and the reader is the read token. Read-only SQL.
 */
export async function readPlanContext(
  sql: SQL,
  options: {
    now: Date
    name: string
    plan: (project: Project) => ProjectPlanModel
    queue?: QueueReasons | null
    host?: PulseHost | null
    slots?: SlotsReading | null
    /** the read token: a work project is not found, and a work repo's words go */
    redact?: boolean
  },
): Promise<PlanContext | null> {
  const projects = await loadProjects(sql)
  const project = projectOf(projects, options.name)
  if (!project || (options.redact && project.work)) return null
  const [chain, pulse, ci, window] = await Promise.all([
    readChain(sql, options.now, { redact: options.redact, queue: options.queue ?? undefined }),
    readPulse(sql, {
      now: options.now,
      queue: options.queue,
      host: options.host,
      slots: options.slots,
      redact: options.redact,
    }),
    readCiRuns(sql, project.name, options.now),
    readMergeWindows(sql, { project: project.name, to: options.now, days: PLAN_CONTEXT_DAYS }),
  ])
  return planContextOf({
    now: options.now,
    project,
    plan: options.plan(project),
    chain,
    holds: pulse.holds,
    projects,
    ci,
    window,
  })
}
