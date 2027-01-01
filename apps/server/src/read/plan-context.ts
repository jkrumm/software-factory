import {
  HOST_WAIT_WORDS,
  PLAN_CONTEXT_BYTES,
  PLAN_CONTEXT_CLOSE_DAYS,
  PLAN_CONTEXT_DAYS,
  PLAN_CONTEXT_FOLLOW_UPS,
  PLAN_CONTEXT_HANDOVERS,
  PLAN_CONTEXT_LINES,
  PLAN_CONTEXT_LIST,
  PLAN_CONTEXT_RECENT_DAYS,
  PLAN_CONTEXT_RECENT_MERGES,
  PLAN_CONTEXT_ROWS,
  ciWorkflowAmong,
  PLAN_CONTEXT_TEXT,
  type ChainNode,
  type PlanContext,
  type PlanContextHold,
  type PlanContextIssue,
  type PlanContextRow,
  type PlanContextRoot,
  type ProjectMerge,
  type ProjectPlanModel,
  type PulseHold,
  whenWords,
} from '@software-factory/contract'
import { budgetsOf, DEFAULT_LEADS, DEFAULT_SLOT_RUN_MS, durationMs } from '@software-factory/contract/project'
import type { SQL } from 'bun'
import * as z from 'zod'
import { projectOf } from '../kernel/project-of.ts'
import { placesOf } from '../kernel/places.ts'
import { COUNTED_RUN, newestAttempt } from './ci-attempts.ts'
import { readChain } from './chain.ts'
import { holdsOf, nodeName, rootsOf } from './holds.ts'
import { readMergeWindows } from './merge-windows.ts'
import { type PlanContextRecord, readPlanContextRecord } from './plan-context-record.ts'
import { laterOf, projectOfRef, readInitiatives, readLaterPlans, type InitiativeFacts } from './later-plans.ts'
import { readLater } from './plan-later.ts'
import { duplicateChainsOf, type PlanRowIn } from './plan-overlaps.ts'
import { productsOf } from './products.ts'
import { type Project, loadProjects } from './project-page.ts'
import { readPulse, type PulseHost, type SlotsReading } from './pulse.ts'
import type { QueueReasons } from './flow.ts'

/**
 * The packet a planning sitting reads before its first question (`GET /v1/planning/context`): the repo's merge price, its
 * open and unfiled work with the root of each wait, the queue, the holds and the record of how its work went
 * (`plan-context-record.ts`). The facts are read once by `readPlanContext`;
 * `planContextOf` is pure, so a fixture answers it. Only what the factory knows: library pins, consumers, users and
 * telemetry are the sitting's own reads.
 */

const WORD_MAX = 200
const TITLE_MAX = 120
const ROOTS_PER_ITEM = 3
const ROOTS_PER_HOLD = 3
/** The rows of a side, and the shared paths, an overlap names. */
const OVERLAP_NAMES = 4
/** The caps tried in turn until the packet fits its entries and bytes: the standard first, then fewer. */
const CAPS = [PLAN_CONTEXT_LIST, 6, 3, 1] as const

/**
 * How much of the record the packet shows, from the standard down: a Decided or Idea line is clipped before one is
 * dropped. The last step is the floor under the smallest work lists.
 */
const RECORD_CAPS = [
  { lines: PLAN_CONTEXT_LINES, items: PLAN_CONTEXT_HANDOVERS, text: PLAN_CONTEXT_TEXT },
  { lines: PLAN_CONTEXT_LINES, items: PLAN_CONTEXT_HANDOVERS, text: 200 },
  { lines: PLAN_CONTEXT_LINES, items: PLAN_CONTEXT_HANDOVERS, text: 140 },
  { lines: 12, items: 8, text: 140 },
  { lines: 6, items: 5, text: 140 },
] as const
const RECORD_FLOOR = { lines: 2, items: 2, text: 100 } as const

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
  /** other projects' plan rows, each with the plan it is in; a work project's, for the read token, is left out */
  foreign: readonly PlanRowIn[]
  /** the plans in phase later, as `<project>/<folder>`: their rows are no duplicate hint */
  later: ReadonlySet<string>
  /** those of them that are of this repo or build it, placed in their initiatives (`laterOf`) */
  laterPlans: ReturnType<typeof laterOf>
  /** the initiatives that name one of `laterPlans` */
  initiatives: readonly InitiativeFacts[]
  chain: Pick<Parameters<typeof rootsOf>[0], 'edges'> & { nodes: readonly ChainNode[] }
  /** the Pulse's holds, every repo's */
  holds: readonly PulseHold[]
  /** the stored projects, to tell which project an Issue's repo text belongs to */
  projects: readonly { name: string; repo: string }[]
  ci: CiRuns
  /** the Issues closed per day over `PLAN_CONTEXT_CLOSE_DAYS`, oldest first, across the whole factory */
  closes: readonly number[]
  /** the merge window over the days the merge price reads; null: none was held */
  window: ProjectMerge | null
  /** the days the merge price reads: `PLAN_CONTEXT_RECENT_DAYS`, or `PLAN_CONTEXT_DAYS` when those hold too few merges */
  days: number
  /** the repo's places count in force (`placesOf`); null: the repo has none */
  places: number | null
  /** the Issues the repo closed done over `PLAN_CONTEXT_RECENT_DAYS` */
  landed: number
  record: PlanContextRecord
}

/** The record's part of the packet at one step of its caps. */
function recordOf(record: PlanContextRecord, caps: { lines: number; items: number; text: number }) {
  const list = <T>(total: number, items: T[]) => ({ total, cut: total - items.length, items })
  const lines = ({ total, entries }: PlanContextRecord['decided']) =>
    list(
      total,
      entries.slice(0, caps.lines).map((entry) => ({
        issue: entry.issue,
        planRow: entry.planRow,
        shippedAt: entry.shippedAt,
        text: cut(entry.text, caps.text),
      })),
    )
  const { summary, entries } = record.followUps
  return {
    seats: record.seats,
    handovers: list(
      record.handovers.total,
      record.handovers.items.slice(0, caps.items).map((handover) => ({
        ...handover,
        title: handover.title,
        reason: cut(handover.reason, caps.text),
      })),
    ),
    redSteps: record.redSteps,
    fixFollow: record.fixFollow,
    followUps: {
      days: PLAN_CONTEXT_DAYS,
      ships: summary.ships,
      per100Ships: summary.per100Ships,
      onPlanRows: summary.onPlanRows,
      list: list(
        summary.followUps,
        entries.slice(0, Math.min(caps.items, PLAN_CONTEXT_FOLLOW_UPS)).map((entry) => ({
          issue: entry.followUp.issue,
          act: entry.followUp.act,
          at: entry.followUp.at,
          title: entry.followUp.title,
          short: entry.followUp.short,
          followed: entry.followed.issue,
          hoursSinceShip: entry.hoursSinceShip,
          planRow: entry.planRow,
        })),
      ),
    },
    decided: lines(record.decided),
    ideas: lines(record.ideas),
  }
}

const Budgets = z.object({
  budgets: z
    .object({ fast: z.string().optional(), peak: z.string().optional(), fail: z.string().optional() })
    .prefault({}),
  checks: z.object({ quick: z.string().optional() }).nullable().prefault(null),
  batch: z.unknown().optional(),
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
  context.work.overlaps.items.length +
  context.later.items.length +
  context.initiatives.items.length +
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
    title: node.title,
    short: node.short,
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
  const rowOf = (holder: string, row: ProjectPlanModel['rows'][number]): PlanContextRow => {
    const node = nodes.get(`row:${holder}:${row.key}`)
    const own = node ? roots(node.id).slice(0, ROOTS_PER_ITEM).map(rootOf) : []
    return {
      plan: holder,
      key: row.key,
      title: row.title,
      short: row.short,
      state: row.state,
      reason: row.reason ? cut(row.reason, WORD_MAX) : null,
      after: row.after.slice(0, 6),
      what: row.what === null ? null : cut(row.what, TITLE_MAX),
      // a row that waits for a date or for a closed-without-shipping blocker is its own root
      roots: own.length > 0 || !node || row.state !== 'waiting' ? own : [rootOf(node.id)],
    }
  }
  // the project's own rows first, then the rows other plans file into this repo
  const listed = (state: 'filable' | 'waiting'): PlanContextRow[] => [
    ...plan.rows.filter((row) => row.state === state).map((row) => rowOf(project.name, row)),
    ...facts.foreign
      .filter(({ row }) => row.target === project.name && row.state === state)
      .map(({ plan: holder, row }) => rowOf(holder, row)),
  ]
  const filable = listed('filable')
  const waiting = listed('waiting')
  const overlaps = duplicateChainsOf(
    [...plan.rows.map((row) => ({ plan: project.name, row })), ...facts.foreign].filter(
      (entry) => !facts.later.has(`${entry.plan}/${entry.row.plan}`),
    ),
    project.name,
  )

  // -- the holds: a drain and a date are set (or not) by someone; a chain wait is the root's, not a hold ---------
  const groups = new Map<string, PulseHold[]>()
  for (const hold of facts.holds) {
    const node = nodes.get(hold.issue)
    if (hold.kind === 'chain' || !node || !mine.includes(node)) continue
    const key = [hold.kind, hold.project ?? '', hold.setBy ?? '', hold.until ?? '', hold.release ?? ''].join('|')
    groups.set(key, [...(groups.get(key) ?? []), hold])
  }
  const holdsOut = [...groups.values()].map((held): PlanContextHold => {
    const first = held[0] as PulseHold
    const members = new Set(held.map((hold) => hold.issue))
    const downstream = held.map((hold) => ({ head: hold.issue, ...behind(hold.issue) }))
    const issuesBehind = new Set(downstream.flatMap((d) => d.issues.map((i) => i.issue)).filter((i) => !members.has(i)))
    const rowsBehind = new Set(downstream.flatMap((d) => d.rows.map((r) => r.row)))
    const heldPlan =
      first.kind === 'plan_paused' ? 'a paused plan' : first.kind === 'plan_later' ? 'a later plan' : null
    const subject =
      heldPlan ??
      (first.kind === 'drain'
        ? first.project === null
          ? 'the whole queue'
          : `project ${first.project}`
        : first.kind === 'date'
          ? `not before ${first.until === null ? 'a filed date' : whenWords(first.until)}`
          : first.release
            ? 'an owner gate'
            : `a gate outside the chain, read next at ${first.until === null ? 'the next pass' : whenWords(first.until)}`)
    const endsBy = heldPlan
      ? first.release
        ? `only a word: ${first.release}`
        : 'only a word'
      : first.kind === 'drain'
        ? first.until !== null
          ? `its end at ${whenWords(first.until)}`
          : first.release
            ? `only a word: ${first.release}`
            : 'only a word'
        : first.kind === 'date'
          ? `the clock at ${first.until === null ? 'its date' : whenWords(first.until)}`
          : first.release
            ? `${first.until ? `its default at ${whenWords(first.until)}, or an answer` : 'only an answer'}: ${first.release}`
            : 'the planning pass reading the gate'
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

  // -- the queue: the Issues the host holds back, by repo, and the closes of the week ----------------------------------
  const onHost = chain.nodes.flatMap((node) =>
    node.kind === 'issue' &&
    node.state !== 'closed' &&
    node.repo !== null &&
    HOST_WAIT_WORDS.has(node.stands?.reason ?? '')
      ? [node.repo]
      : [],
  )
  const hostByRepo = Object.entries(count(onHost))
    .map(([repo, issues]) => ({ repo, issues }))
    .sort((a, b) => b.issues - a.issues || a.repo.localeCompare(b.repo, 'en'))

  // -- the project and its merge price ---------------------------------------------------------------------------------
  const stored = project.stored
  const raw = Budgets.parse(project.raw)
  const budgets = budgetsOf({
    budgets: raw.budgets,
    checks: stored.checks === null ? null : { ...stored.checks, quick: raw.checks?.quick },
    batch: raw.batch,
  })
  const shipVia = stored.ship.some((rule) => rule.via === 'pr') ? 'pr' : 'push'
  const lanes = Object.fromEntries(Object.entries(stored.lanes).map(([lane, { leads }]) => [lane, leads]))
  const slotMs = (stored.slots.run === undefined ? undefined : durationMs(stored.slots.run)) ?? DEFAULT_SLOT_RUN_MS
  const merges = facts.window?.merges ?? 0
  // a queued or working Issue that waits on a date, on the owner, or on a later or paused plan is not ahead of the repo's landings
  const waitsOnDateOrOwner = (node: ChainNode): boolean => {
    if (node.notBefore !== null && Date.parse(node.notBefore) > facts.now.getTime()) return true
    const hold = holdOf.get(node.id)
    return (
      hold !== undefined &&
      (hold.kind === 'date' ||
        hold.kind === 'plan_paused' ||
        hold.kind === 'plan_later' ||
        hold.setBy === 'owner' ||
        hold.setBy === 'owner:hermes' ||
        (hold.kind === 'gate' && hold.release !== null))
    )
  }
  const ahead = mine.filter(
    (node) => (node.state === 'queued' || node.state === 'working') && !waitsOnDateOrOwner(node),
  ).length
  const landedPerDay = Math.round((facts.landed / PLAN_CONTEXT_RECENT_DAYS) * 10) / 10
  const daysAhead =
    facts.landed === 0 ? null : Math.round(((ahead * PLAN_CONTEXT_RECENT_DAYS) / facts.landed) * 10) / 10

  const build = (cap: number, record: Parameters<typeof recordOf>[1]): PlanContext => ({
    ...recordOf(facts.record, record),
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
        days: facts.days,
        runs: facts.ci.runs,
        failedRuns: facts.ci.failedRuns,
        merges,
        runsPerMerge: merges === 0 ? null : Math.round((facts.ci.runs / merges) * 10) / 10,
      },
      window: facts.window,
      places: facts.places,
      ahead,
      landedPerDay,
      daysAhead,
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
      overlaps: {
        ...capped(overlaps, cap),
        items: overlaps.slice(0, cap).map(({ repo, left, right, paths }) => ({
          repo,
          left: capped(left, OVERLAP_NAMES),
          right: capped(right, OVERLAP_NAMES),
          paths: capped(paths, OVERLAP_NAMES),
        })),
      },
    },
    queue: {
      waitingOnHost: { issues: onHost.length, repos: capped(hostByRepo, cap) },
      closeDays: PLAN_CONTEXT_CLOSE_DAYS,
      closesPerDay: [...facts.closes],
    },
    holds: {
      ...capped(holdsOut, cap),
      items: holdsOut.slice(0, cap).map((hold) => ({ ...hold, held: capped(hold.held.items, cap) })),
    },
    later: capped(
      facts.laterPlans.map(({ plan: id, name, outcome, window, when, after, releasedBy, rows, initiative }) => ({
        plan: id,
        name: cut(name, TITLE_MAX),
        outcome: outcome === null ? null : cut(outcome, PLAN_CONTEXT_TEXT),
        window,
        when: when === null ? null : cut(when, PLAN_CONTEXT_TEXT),
        after: after.slice(0, 6),
        releasedBy,
        rows,
        initiative,
      })),
      cap,
    ),
    initiatives: capped(
      facts.initiatives.map(({ id, name, outcome, window, plans }) => ({
        id,
        name: cut(name, TITLE_MAX),
        outcome: cut(outcome, PLAN_CONTEXT_TEXT),
        window,
        plans: [...plans],
      })),
      cap,
    ),
  })
  // the largest caps that keep the packet inside its entries and bytes: the record gives way before the work lists do
  for (const cap of CAPS) {
    for (const record of RECORD_CAPS) {
      const context = build(cap, record)
      if (entriesOf(context) > PLAN_CONTEXT_ROWS) break
      if (bytesOf(context) <= PLAN_CONTEXT_BYTES) return context
    }
  }
  return build(1, RECORD_FLOOR)
}

/** The Issues closed per day over `PLAN_CONTEXT_CLOSE_DAYS` before `to`, oldest day first; a day with none is 0. */
async function readCloses(sql: SQL, to: Date): Promise<number[]> {
  const from = new Date(to.getTime() - PLAN_CONTEXT_CLOSE_DAYS * 86_400_000)
  const rows = (await sql`
    SELECT floor(extract(epoch FROM (at - ${from})) / 86400)::int AS day, count(*)::int AS closes
    FROM factory.issue_events
    WHERE result = 'applied' AND to_state = 'closed' AND from_state IS DISTINCT FROM 'closed' AND at >= ${from} AND at < ${to}
    GROUP BY 1`) as { day: number; closes: number }[]
  const perDay = Array.from({ length: PLAN_CONTEXT_CLOSE_DAYS }, () => 0)
  for (const row of rows) if (row.day >= 0 && row.day < PLAN_CONTEXT_CLOSE_DAYS) perDay[row.day] = row.closes
  return perDay
}

const CiRow = z.object({ runs: z.coerce.number(), failed: z.coerce.number() })

/** The CI ledger's counted runs of a repo's CI workflow on pull requests over the days before `to`: each run once as its newest attempt, every non-green attempt as a failure. */
async function readCiRuns(sql: SQL, options: { repo: string; named: string; days: number; to: Date }): Promise<CiRuns> {
  const { repo, named, days, to } = options
  const from = new Date(to.getTime() - days * 86_400_000)
  // the ledger names a run by its display name and keeps its workflow file: the file is the CI `ciWorkflowAmong` resolves
  // from the files the repo's pull requests ran, as land resolves it from the checkout
  const filed = (await sql`
    SELECT DISTINCT workflow_file FROM factory.ci_runs
    WHERE repo = ${repo} AND event = 'pull_request' AND workflow_file IS NOT NULL AND finished_at >= ${from} AND finished_at < ${to}`) as {
    workflow_file: string
  }[]
  const workflow = ciWorkflowAmong(
    filed.map((row) => row.workflow_file),
    named,
  )
  const [row] = (await sql`
    WITH counted AS (
      SELECT conclusion, ${sql.unsafe(newestAttempt('ci_runs'))} AS newest
      FROM factory.ci_runs
      WHERE repo = ${repo} AND workflow_file = ${workflow} AND event = 'pull_request' AND ${sql.unsafe(COUNTED_RUN)} AND finished_at >= ${from} AND finished_at < ${to})
    SELECT count(*) FILTER (WHERE newest) AS runs, count(*) FILTER (WHERE conclusion <> 'success') AS failed FROM counted`) as unknown[]
  const parsed = CiRow.parse(row)
  return { runs: parsed.runs, failedRuns: parsed.failed }
}

const PlacesRow = z.object({ places: z.coerce.number() })

/** The places count in force for the repo: the smaller of `leads:` and its stored count; null: the repo has none. */
async function readPlaces(sql: SQL, project: Project): Promise<number | null> {
  const rows: unknown[] = await sql`SELECT places FROM factory.repo_places WHERE project = ${project.name}`
  const row = rows[0] === undefined ? undefined : PlacesRow.parse(rows[0])
  const { ship, leads } = project.stored
  return placesOf({ ship, leads: leads || DEFAULT_LEADS }, row ? { count: row.places } : undefined)
}

const LandedRow = z.object({ landed: z.coerce.number() })

/** The Issues the repo closed done over the days before `to`, each once: a close that reopened and closed again counts once. */
async function readLanded(sql: SQL, repo: string, to: Date): Promise<number> {
  const from = new Date(to.getTime() - PLAN_CONTEXT_RECENT_DAYS * 86_400_000)
  const [row] = (await sql`
    SELECT count(DISTINCT e.issue_id)::int AS landed
    FROM factory.issue_events e JOIN factory.issues i ON i.id = e.issue_id
    WHERE i.repo = ${repo} AND i.outcome = 'done' AND e.result = 'applied' AND e.to_state = 'closed'
      AND e.from_state IS DISTINCT FROM 'closed' AND e.at >= ${from} AND e.at < ${to}`) as unknown[]
  return LandedRow.parse(row).landed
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
  // the merge price reads the recent days when they hold enough merges, else the standard days
  const recent = await readMergeWindows(sql, { project: project.name, to: options.now, days: PLAN_CONTEXT_RECENT_DAYS })
  const days = (recent?.merges ?? 0) >= PLAN_CONTEXT_RECENT_MERGES ? PLAN_CONTEXT_RECENT_DAYS : PLAN_CONTEXT_DAYS
  // a work project's plans and initiatives stay with its reader (NL18)
  const open = new Set(projects.filter((other) => !(options.redact && other.work)).map((other) => other.name))
  // no product is read from a later plan here, so no product list is
  const products = productsOf(undefined, { order: [], of: () => 'Other' }, projects)
  const [chain, pulse, ci, window, record, closes, later, places, landed, laterFacts, initiativeFacts] =
    await Promise.all([
      readChain(sql, options.now, { redact: options.redact, queue: options.queue ?? undefined }),
      readPulse(sql, {
        now: options.now,
        queue: options.queue,
        host: options.host,
        slots: options.slots,
        redact: options.redact,
      }),
      readCiRuns(sql, { repo: project.name, named: project.stored.ciWorkflow, days, to: options.now }),
      days === PLAN_CONTEXT_RECENT_DAYS
        ? recent
        : readMergeWindows(sql, { project: project.name, to: options.now, days }),
      readPlanContextRecord(sql, { now: options.now, project, projects, redact: options.redact }),
      readCloses(sql, options.now),
      readLater(sql),
      readPlaces(sql, project),
      readLanded(sql, project.name, options.now),
      readLaterPlans(sql, { now: options.now, products, open }),
      readInitiatives(sql),
    ])
  const laterHere = laterFacts.filter(
    (one) => projectOfRef(one.plan) === project.name || one.about.includes(project.name),
  )
  const named = initiativeFacts
    .filter((one) => open.has(one.project) && one.plans.some((ref) => laterHere.some((plan) => plan.plan === ref)))
    .map((one) => ({ ...one, plans: one.plans.filter((ref) => open.has(projectOfRef(ref))) }))
  // the other projects' rows; a work project's stay with its reader (NL18)
  const foreign = projects
    .filter((other) => other.name !== project.name && !(options.redact && other.work))
    .flatMap((other) => options.plan(other).rows.map((row) => ({ plan: other.name, row })))
  return planContextOf({
    now: options.now,
    project,
    plan: options.plan(project),
    foreign,
    later: new Set(later.keys()),
    laterPlans: laterOf(laterHere, named),
    initiatives: named,
    chain,
    holds: pulse.holds,
    projects,
    ci,
    window,
    days,
    places,
    landed,
    record,
    closes,
  })
}
