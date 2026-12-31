import {
  AT_WORK_STATIONS,
  type AtWork,
  FLOW_LIST_MOST,
  FLOW_MAP_STATIONS,
  FLOW_SOURCES,
  type FlowListKey,
  type FlowListModel,
  type FlowMapModel,
  type FlowMapStationKey,
  type FlowMapWindow,
  type FlowSourceKey,
  JUDGING_LOOPS,
  type LoopView,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import type { MergeStandings } from '../domains/improve/ports.ts'
import { projectOf } from '../kernel/project-of.ts'
import { reportLine, requestPart } from '../kernel/telemetry.ts'
import { readAtWork, readStationSamples, stationFigures } from './at-work.ts'
import { boundedRead } from './bounded.ts'
import { rollbacksIn } from './deploy-log.ts'
import { type QueueReasons, readOpenIssueRows } from './flow.ts'
import { holdsOf } from './now.ts'
import { readProductRows } from './product-rows.ts'
import { loadProjects } from './project-page.ts'
import type { SeatTable } from './seats.ts'
import { countedShipped } from './ship-split.ts'
import { plain } from './words.ts'
import { namedChange, namedChanges, shortOf } from './short-name.ts'

/**
 * How work comes in, where it stands and who acts on it (`GET /v1/flow-map`), all from the record by code. A work repo
 * is in the counts alone: no move, and no line that names it. Read-only SQL; the host is asked outside the transaction.
 */

const TIMEOUT_MS = 5_000
const HOUR_MS = 3_600_000
const WINDOW_MS = { '24h': 24 * HOUR_MS, '7d': 7 * 24 * HOUR_MS } as const satisfies Record<FlowMapWindow, number>
const MOVES = 50
/** The newest rows each source of moves is read back, enough for the last fifty. */
const MOVE_ROWS = 400

export const CHARTER_DIR = join(import.meta.dir, '../../../../team')

const SOURCE_NAMES: Record<FlowSourceKey, string> = {
  chats: 'Your chats and filings',
  plans: 'Plans',
  alerts: 'Alerts and signals',
  upkeep: 'Upkeep loops',
  marks: 'Marks and comments',
  agents: 'Other agents',
  other: 'Other',
}

/** Where `factory mark doctor` puts its probe marks (`apps/cli/src/mark-doctor.ts`): no input of anyone's. */
const MARK_PROBE_PATH = '/factory-mark-probe'

const OWNERS: ReadonlySet<string> = new Set(['owner', 'orchestrator', 'owner:hermes'])

const Flag = z.boolean()
const Filing = z.object({
  state: z.string().nullable(),
  outcome: z.string().nullable(),
  led: Flag,
  loop: z.string().nullable(),
  found: Flag,
})
/** What an input is called in the list behind its count. */
const Named = z.object({
  issue_id: z.string().nullable(),
  title: z.string().nullable(),
  repo: z.string().nullable(),
  at: z.coerce.date(),
})
const SignalRow = Filing.extend({ ...Named.shape, trust: z.string(), signal_state: z.string() })
const DirectRow = Filing.extend({
  ...Named.shape,
  actor: z.string(),
  origin: z.string().nullable(),
  plan: z.string().nullable(),
  filer_plan: z.string().nullable(),
  filer_folder: z.string().nullable(),
  filer_message: z.string().nullable(),
  filer_session: z.string().nullable(),
})
const BatchRow = Named.extend({ taken: Flag, declined: Flag })
const EntryRow = z.object({
  issue_id: z.string(),
  repo: z.string(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  kind: z.string(),
  note: z.string().nullable(),
  since: z.coerce.date().nullable(),
  at: z.coerce.date(),
  from_state: z.string().nullable(),
  to_state: z.string(),
  outcome: z.string().nullable(),
})
const StepRow = z.object({
  issue_id: z.string(),
  repo: z.string(),
  title: z.string().nullable(),
  name: z.string(),
  short_name: z.string().nullable(),
  exit_code: z.coerce.number().nullable(),
  at: z.coerce.date(),
  ms: z.coerce.number(),
})
const LandRow = z.object({
  issue_id: z.string(),
  repo: z.string(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  step: z.string().nullable(),
  requested_at: z.coerce.date(),
  released_at: z.coerce.date(),
  exit_code: z.coerce.number().nullable(),
})
const BackRow = z.object({ red: z.coerce.number(), regressed: z.coerce.number(), repairs: z.coerce.number() })
const ActRow = z.object({ loop: z.string(), n: z.coerce.number() })

type Judged = { source: FlowSourceKey; fate: 'became' | 'without' | 'waiting' }
type Came = Judged & { named: z.infer<typeof Named> }

/** An Issue closed before any lead started led to no work. */
const fateOf = (row: z.infer<typeof Filing>): Came['fate'] =>
  row.state === 'closed' && !row.led && row.outcome !== 'done' ? 'without' : 'became'

const isUpkeep = (row: z.infer<typeof Filing>): boolean => row.found || row.loop !== null

function signalCame(row: z.infer<typeof SignalRow>): Judged {
  const source: FlowSourceKey =
    row.trust === 'owner'
      ? 'chats'
      : row.trust === 'machine' || row.trust === 'outside'
        ? 'alerts'
        : row.trust === 'agent'
          ? isUpkeep(row)
            ? 'upkeep'
            : 'agents'
          : 'other'
  if (row.signal_state === 'held') return { source, fate: 'waiting' }
  if (row.signal_state === 'dismissed') return { source, fate: 'without' }
  // a signal that joined an Issue shares its work; one that filed it shares its end
  const joined = row.signal_state === 'amended' || row.signal_state === 'incident'
  return { source, fate: joined ? 'became' : fateOf(row) }
}

function directSource(row: z.infer<typeof DirectRow>): FlowSourceKey {
  if (isUpkeep(row)) return 'upkeep'
  if (row.filer_plan !== null || row.actor === 'plan-steward' || row.actor.startsWith('plan:')) return 'plans'
  if (row.actor.startsWith('team:')) return 'agents'
  if (OWNERS.has(row.actor) || row.filer_message !== null) return 'chats'
  if (row.origin !== null && row.origin !== 'you' && row.origin !== 'factory') return 'alerts'
  // the agent token is shared: a lead's worktree is another agent's filing, any other session a chat of his
  if (row.filer_folder !== null && /^factory-[0-9]+-/.test(row.filer_folder)) return 'agents'
  if (row.filer_session !== null) return 'chats'
  return row.actor === 'factory' || row.actor === 'lead' ? 'agents' : 'other'
}

async function readCame(tx: SQL, from: Date): Promise<Came[]> {
  const filing = tx`i.state, i.outcome, f.payload->>'loop' AS loop,
    EXISTS (SELECT 1 FROM factory.lead_attempts a WHERE a.issue_id = i.id) AS led,
    EXISTS (SELECT 1 FROM factory.loop_findings g WHERE g.issue_id = i.id) AS found`
  // a send of marks is one input of its own: what it filed is not counted twice
  const signals: unknown[] = await tx`
    SELECT s.trust, s.state AS signal_state, s.issue_id, s.title, coalesce(i.repo, s.repo) AS repo, s.received_at AS at,
      ${filing}
    FROM factory.intake_signals s
    LEFT JOIN factory.issues i ON i.id = s.issue_id
    LEFT JOIN factory.issue_events f ON f.issue_id = i.id AND f.version = 1
    WHERE s.received_at >= ${from}
      AND NOT EXISTS (SELECT 1 FROM factory.marks m WHERE m.issue_id = s.issue_id)`
  const direct: unknown[] = await tx`
    SELECT f.issue_id, coalesce(i.title, f.payload->>'title') AS title, i.repo, f.at, f.actor,
      f.payload->>'origin' AS origin, f.payload->>'plan' AS plan,
      f.payload->'filer'->>'plan' AS filer_plan, f.payload->'filer'->>'folder' AS filer_folder,
      f.payload->'filer'->>'message' AS filer_message, f.payload->'filer'->>'session' AS filer_session, ${filing}
    FROM factory.issue_events f
    JOIN factory.issues i ON i.id = f.issue_id
    WHERE f.kind = 'filed' AND f.version = 1 AND f.at >= ${from}
      AND NOT EXISTS (SELECT 1 FROM factory.intake_signals s
        WHERE s.issue_id = i.id AND s.state IN ('filed', 'promoted'))
      AND NOT EXISTS (SELECT 1 FROM factory.marks m WHERE m.issue_id = i.id)`
  const batches: unknown[] = await tx`
    SELECT max(issue_id) AS issue_id, min(comment) AS title, min(repo) AS repo, min(sent_at) AS at, bool_or(holder IS NOT NULL OR thread IS NOT NULL) AS taken,
      bool_and(disposition IS NOT DISTINCT FROM 'declined') AS declined
    FROM factory.marks
    WHERE sent_at >= ${from} AND pathname <> ${MARK_PROBE_PATH}
    GROUP BY coalesce(batch, n::text)`
  return [
    ...signals.map((raw): Came => {
      const row = SignalRow.parse(raw)
      return { ...signalCame(row), named: row }
    }),
    ...direct.map((raw): Came => {
      const row = DirectRow.parse(raw)
      return { source: directSource(row), fate: fateOf(row), named: row }
    }),
    ...batches.map((raw): Came => {
      const row = BatchRow.parse(raw)
      const fate = row.declined ? 'without' : row.issue_id !== null || row.taken ? 'became' : 'waiting'
      return { source: 'marks', fate, named: row }
    }),
  ]
}

function sourcesOf(came: readonly Came[]): FlowMapModel['sources'] {
  return FLOW_SOURCES.map((source) => {
    const mine = came.filter((item) => item.source === source)
    const of = (fate: Came['fate']) => mine.filter((item) => item.fate === fate).length
    return {
      source,
      name: SOURCE_NAMES[source],
      came: mine.length,
      became: of('became'),
      without: of('without'),
      waiting: of('waiting'),
    }
  })
}

const STATE_STATION: Record<string, string> = {
  settling: 'queued',
  queued: 'queued',
  working: 'building',
  waiting: 'aside',
  watching: 'proving',
}
const stationOfState = (state: string, outcome: string | null): string =>
  state === 'closed'
    ? outcome === 'done' || outcome === 'healed'
      ? 'live'
      : 'dropped'
    : (STATE_STATION[state] ?? state)

interface Entry {
  issue: string
  repo: string
  at: Date
  /** the station before it, where the record says one and no earlier entry does */
  from: string | null
  to: string
  title: string | null
  /** the short name it was given */
  given: string | null
  /** why the step left `from`, told only where it went back */
  why: string | null
  /** when the record says it came to `from`, where no earlier entry does */
  since?: Date | null
}

/** What an event that sends a change back is called before its own words. */
const BACK_WORDS: Record<string, string> = {
  regressed: 'it broke something: ',
  reopened: 'reopened: ',
  lead_gone: 'its agent ended: ',
  moved_host: 'moved to another machine: ',
  moved_up: 'moved to a stronger agent: ',
}

/**
 * The steps between stations since `from`: the Issue's state changes, its slot steps (checking, then building again)
 * and its merge windows (landing, back to building when it ends red). A running review and a deploy are not recorded.
 */
async function readEntries(tx: SQL, from: Date): Promise<Entry[]> {
  const events: unknown[] = await tx`
    SELECT e.issue_id, i.repo, i.title, i.name, e.at, e.from_state, e.to_state, e.outcome, e.kind,
      coalesce(e.payload->>'detail', e.payload->>'why', e.payload->>'reason') AS note,
      (SELECT p.at FROM factory.issue_events p
        WHERE p.issue_id = e.issue_id AND p.version < e.version AND p.to_state IS DISTINCT FROM p.from_state
        ORDER BY p.version DESC LIMIT 1) AS since
    FROM factory.issue_events e JOIN factory.issues i ON i.id = e.issue_id
    WHERE e.result = 'applied' AND e.at >= ${from} AND e.to_state IS DISTINCT FROM e.from_state
    ORDER BY e.at DESC, e.version DESC LIMIT ${MOVE_ROWS}`
  const steps: unknown[] = await tx`
    SELECT i.id AS issue_id, i.repo, i.title, i.name AS short_name, c.name, c.exit_code, c.at, c.duration_ms AS ms
    FROM factory.step_costs c
    JOIN factory.issues i ON i.id = 'issue_' || substring(c.cwd FROM '/\\.claude/worktrees/factory-([0-9]+)-')
    WHERE c.at >= ${from}
    ORDER BY c.at DESC LIMIT ${MOVE_ROWS}`
  const lands: unknown[] = await tx`
    SELECT i.id AS issue_id, i.repo, i.title, i.name, w.step, w.requested_at, w.released_at, w.exit_code
    FROM factory.merge_windows w
    JOIN factory.issues i ON i.id = 'issue_' || substring(w.cwd FROM '/\\.claude/worktrees/factory-([0-9]+)-')
    WHERE w.released_at >= ${from} AND w.acquired_at IS NOT NULL
    ORDER BY w.released_at DESC LIMIT ${MOVE_ROWS}`
  return [
    ...events.map((raw): Entry => {
      const row = EntryRow.parse(raw)
      return {
        issue: row.issue_id,
        repo: row.repo,
        title: row.title,
        given: row.name,
        why: row.note === null ? null : `${BACK_WORDS[row.kind] ?? ''}${row.note}`,
        since: row.since,
        at: row.at,
        from: row.from_state === null ? null : stationOfState(row.from_state, null),
        to: stationOfState(row.to_state, row.outcome),
      }
    }),
    ...steps.flatMap((raw): Entry[] => {
      const row = StepRow.parse(raw)
      const at = { issue: row.issue_id, repo: row.repo, title: row.title, given: row.short_name }
      const red = row.exit_code !== null && row.exit_code !== 0
      return [
        { ...at, at: new Date(row.at.getTime() - row.ms), from: 'building', to: 'checking', why: null },
        { ...at, at: row.at, from: 'checking', to: 'building', why: red ? `the check "${row.name}" failed` : null },
      ]
    }),
    ...lands.flatMap((raw): Entry[] => {
      const row = LandRow.parse(raw)
      const at = { issue: row.issue_id, repo: row.repo, title: row.title, given: row.name }
      const landing: Entry = { ...at, at: row.requested_at, from: 'building', to: 'landing', why: null }
      const refused = row.step === null ? 'the landing ended red' : `the landing was refused at ${row.step}`
      return row.exit_code === 0
        ? [landing]
        : [landing, { ...at, at: row.released_at, from: 'landing', to: 'building', why: refused }]
    }),
  ]
}

/** The stations in the order of the way; `aside` and `dropped` are no place on it. */
const WAY_ORDER = ['queued', 'building', 'checking', 'reviewing', 'landing', 'going_live', 'proving', 'live']

const wentBack = (from: string, to: string): boolean =>
  WAY_ORDER.includes(to) && WAY_ORDER.indexOf(from) > WAY_ORDER.indexOf(to)

type Move = FlowMapModel['moves'][number]

/** A step between Building and Checking that says nothing: an agent runs a check and goes on. */
const isCheckStep = (move: Move): boolean => {
  const pair = [move.from, move.to]
  return move.why === null && pair.includes('building') && pair.includes('checking')
}

/**
 * One change's moves, oldest first, with every run of check steps as its newest one: it counts the checks and the time
 * since the first of the run. A move to any other station, or one with a reason, stays and ends the run.
 */
export function foldChecks(own: readonly Move[]): Move[] {
  const runs: Move[][] = []
  for (const move of own) {
    const run = runs.at(-1)
    if (run?.[0] && isCheckStep(run[0]) && isCheckStep(move)) run.push(move)
    else runs.push([move])
  }
  return runs.flatMap((run) => {
    const first = run[0]
    const last = run.at(-1)
    if (!first || !last || run.length === 1) return run
    // a run that begins on the way back holds a check that started before it
    const count = run.filter((move) => move.to === 'checking').length + (first.from === 'checking' ? 1 : 0)
    const over = minutes(Date.parse(last.at) - Date.parse(first.at))
    return [{ ...last, checked: { count, minutes: over } }]
  })
}

function movesOf(
  entries: readonly Entry[],
  productOf: (repo: string) => string | null,
  words: (text: string) => string | null,
): FlowMapModel['moves'] {
  const moves = [...Map.groupBy(entries, (entry) => entry.issue).values()].flatMap((own) => {
    let at: string | null = null
    let arrived: Date | null = null
    const steps = own
      .toSorted((a, b) => a.at.getTime() - b.at.getTime())
      .flatMap((entry): Move[] => {
        const from = at ?? entry.from
        const came = arrived ?? entry.since ?? null
        at = entry.to
        if (from !== entry.to) arrived = entry.at
        const product = productOf(entry.repo)
        // no product: a work repo, or one of no known project
        if (!product || from === null || from === entry.to) return []
        const why = entry.why !== null && wentBack(from, entry.to) ? words(plain(entry.why, 200)) : null
        return [
          {
            issue: entry.issue,
            product,
            at: entry.at.toISOString(),
            from,
            to: entry.to,
            name: words(shortOf(entry.given, entry.title ?? 'No title', entry.repo)),
            minutes: came === null ? null : minutes(entry.at.getTime() - came.getTime()),
            why,
          },
        ]
      })
    // folded before the cut, so the checks of one change push no other move off the list
    return foldChecks(steps)
  })
  return moves.toSorted((a, b) => a.at.localeCompare(b.at) || a.issue.localeCompare(b.issue)).slice(-MOVES)
}

async function readBack(tx: SQL, from: Date) {
  const rows: unknown[] = await tx`
    SELECT
      (SELECT count(*) FROM factory.merge_windows
        WHERE released_at >= ${from} AND acquired_at IS NOT NULL AND exit_code IS DISTINCT FROM 0) AS red,
      (SELECT count(*) FROM factory.issue_events
        WHERE kind = 'regressed' AND result = 'applied' AND at >= ${from}) AS regressed,
      (SELECT count(*) FROM factory.issue_events
        WHERE kind = 'filed' AND version = 1 AND at >= ${from} AND payload->>'kind' IN ('bug', 'incident')) AS repairs`
  return BackRow.parse(rows[0])
}

/** The names a call or a filing is stored under, where they differ from the loop's. */
const LOOP_ALIASES: Record<string, string> = { 'throughput-review': 'throughput', telemetry: 'telemetry-review' }

/** What each judging loop did since `from`: its asks, the Issues it filed, the signals the screen read. */
async function readLoopActs(tx: SQL, from: Date): Promise<Map<string, number>> {
  const rows: unknown[] = await tx`
    SELECT loop, count(*) AS n FROM factory.loop_calls WHERE finished_at >= ${from} GROUP BY loop
    UNION ALL
    SELECT payload->>'loop', count(*) FROM factory.issue_events
      WHERE kind = 'filed' AND version = 1 AND at >= ${from} AND payload ? 'loop' GROUP BY 1
    UNION ALL
    SELECT 'screen', count(*) FROM factory.intake_signals WHERE screened_at >= ${from}
    UNION ALL
    SELECT 'errands', count(*) FROM factory.errands
      WHERE needed_at >= ${from} OR (done_at >= ${from} AND closed_kind = 'not_needed' AND closed_by IN ('check', 'judge'))`
  const acts = new Map<string, number>()
  for (const raw of rows) {
    const row = ActRow.parse(raw)
    const loop = LOOP_ALIASES[row.loop] ?? row.loop
    acts.set(loop, (acts.get(loop) ?? 0) + row.n)
  }
  return acts
}

export interface Charter {
  id: string
  name: string
  does: string
  actsOn: string | null
  /** the whole of it below its title */
  text: string
}

/** A charter as the map shows it: its title, the first sentence under it and its `Acts on:` line. */
function charterOf(id: string, text: string): Charter {
  const lines = text.split('\n')
  const title = lines.find((line) => line.startsWith('# '))
  const first = lines.find((line) => line.trim() !== '' && !line.startsWith('#')) ?? ''
  const sentence = first.split(/(?<=\.)\s/)[0] ?? ''
  const does = sentence.replace(/^The charter of the member that /, '')
  return {
    id,
    name: title?.slice(2).trim() ?? id,
    does: does.charAt(0).toUpperCase() + does.slice(1),
    actsOn: /^Acts on: `?([a-z_]+)/m.exec(text)?.[1] ?? null,
    text: (title ? text.replace(title, '') : text).trim(),
  }
}

export async function readCharters(dir: string): Promise<Charter[]> {
  const files = (await readdir(dir)).filter((file) => file.endsWith('.md')).toSorted()
  return Promise.all(files.map(async (file) => charterOf(file.slice(0, -3), await readFile(join(dir, file), 'utf8'))))
}

function loopStanding(
  loops: readonly LoopView[],
  acts: ReadonlyMap<string, number>,
  words: (text: string) => string | null,
): FlowMapModel['standing'] {
  return Object.entries(JUDGING_LOOPS).flatMap(([id, about]) => {
    const loop = loops.find((view) => view.name === id)
    if (!loop) return []
    const off = loop.intervalMs === 0
    const last = loop.lastPassAt
    return [
      {
        id,
        kind: 'loop' as const,
        ...about,
        state: off ? ('off' as const) : loop.running ? ('awake' as const) : ('asleep' as const),
        reason: off ? 'runs only when asked' : loop.lastError === null ? null : 'its last pass failed',
        lastLine: last ? { at: last, text: loop.lastSummary === null ? null : words(loop.lastSummary) } : null,
        nextAt: off || !last ? null : new Date(Date.parse(last) + loop.intervalMs).toISOString(),
        acts: acts.get(id) ?? 0,
      },
    ]
  })
}

const minutes = (ms: number): number => Math.max(0, Math.round(ms / 6000) / 10)

interface StationFacts {
  now: Date
  atWork: AtWork
  /** the unstarted Issues with what holds each; null: the queue's reasons were not read */
  queued: readonly { since: Date; held: boolean }[] | null
  usual: ReadonlyMap<string, number>
  /** the minutes nine of ten finished changes' longest stay stayed under */
  stay: ReadonlyMap<string, number>
  live: number
}

function stationsOf(facts: StationFacts): FlowMapModel['stations'] {
  const age = (since: string | Date) => facts.now.getTime() - new Date(since).getTime()
  const oldest = (ages: readonly number[]) => (ages.length === 0 ? null : minutes(Math.max(...ages)))
  // an agent is aged by its time since it last arrived at its station, as its usual visit is counted; a proving or queued one by its time since
  const spentOf = (change: { since: string | null; hereMinutes?: number | null }): number[] => {
    if (change.hereMinutes !== undefined && change.hereMinutes !== null) return [change.hereMinutes * 60_000]
    return change.since === null ? [] : [age(change.since)]
  }
  const at = (station: FlowMapStationKey): FlowMapModel['stations'][number] => {
    if (station === 'live') return { station, count: facts.live, longestMinutes: null, usualMinutes: null, over: 0 }
    if (station === 'can_start' || station === 'cannot_yet') {
      const mine = facts.queued?.filter((issue) => issue.held === (station === 'cannot_yet'))
      return {
        station,
        count: mine?.length ?? null,
        longestMinutes: mine ? oldest(mine.map((issue) => age(issue.since))) : null,
        usualMinutes: null,
        over: 0,
      }
    }
    const mine =
      station === 'proving' ? facts.atWork.proving : facts.atWork.agents.filter((agent) => agent.station === station)
    const spent = mine.flatMap((change) => spentOf(change))
    const usual = facts.usual.get(station) ?? null
    const stay = facts.stay.get(station)
    return {
      ...(stay === undefined ? {} : { stayMinutes: stay }),
      station,
      count: mine.length,
      longestMinutes: oldest(spent),
      usualMinutes: usual,
      // the at-work read's own `stuck`: one bar for a change and for a jam
      over: facts.atWork.agents.filter((agent) => agent.station === station && agent.stuck).length,
    }
  }
  return FLOW_MAP_STATIONS.map(at)
}

/** A jam needs this many stuck changes at one station: one slow change is not a jam. */
const JAM_CHANGES = 3

/** The station with the most stuck changes, of `JAM_CHANGES` or more; of equals, the one furthest past it. */
export function jamOf(stations: FlowMapModel['stations']): FlowMapModel['jam'] {
  const past = stations.flatMap((s) =>
    (s.over ?? 0) >= JAM_CHANGES
      ? [{ station: s.station, over: s.over ?? 0, ratio: (s.longestMinutes ?? 0) / (s.usualMinutes || 1) }]
      : [],
  )
  return past.toSorted((a, b) => b.over - a.over || b.ratio - a.ratio)[0]?.station ?? null
}

/** The members' part of `standing`, made by the caller: a member's state is the team record's rules. */
type Members = (
  window: { from: Date; now: Date },
  words: (text: string) => string | null,
) => Promise<FlowMapModel['standing']>

export interface FlowMapOptions {
  members: Members
  now: Date
  window: FlowMapWindow
  productsFile: string
  queueReasons?: (() => Promise<QueueReasons | null>) | undefined
  seatTable?: SeatTable | undefined
  epoch?: Date | null | undefined
  mergeLine?: MergeStandings | undefined
  /** `runner.view()` */
  loops: () => readonly LoopView[]
  dataDir?: string | undefined
  samples?: (() => ReturnType<typeof readStationSamples>) | undefined
  /** the agents at work as the caller already has them; null or absent: read here */
  atWork?: (() => Promise<AtWork | null>) | undefined
}

async function readRollbacks(dataDir: string | undefined, window: { from: Date; to: Date }): Promise<Date[] | null> {
  if (!dataDir) return null
  try {
    return rollbacksIn(await readFile(join(dataDir, 'deploys.log'), 'utf8'), window)
  } catch (error) {
    reportLine('warn', `the flow map has no deploy log: ${String(error)}`, 'read.flow_map_log_failed')
    return null
  }
}

/** A line that names a work repo, or its project, is not shown. */
function wordsOf(projects: Awaited<ReturnType<typeof loadProjects>>): (text: string) => string | null {
  const work = projects.filter((project) => project.work)
  const names = work.flatMap((p) => [
    p.name,
    projectOf([p], p.repo)?.name ?? p.name,
    p.repo.split('/').at(-1) ?? p.repo,
  ])
  const hidden = [...new Set(names)].map((name) => name.toLowerCase())
  return (text) => (hidden.some((name) => text.toLowerCase().includes(name)) ? null : text)
}

/** `words` for a read of one standing agent. */
export const readWordsFilter = async (sql: SQL) => wordsOf(await loadProjects(sql))

/** What came back since `from`, by the same rules as its counts (`readBack`). */
async function readReturned(tx: SQL, of: FlowListKey, from: Date): Promise<z.infer<typeof Named>[]> {
  const rows: unknown[] =
    of === 'red_landings'
      ? await tx`
          SELECT i.id AS issue_id, coalesce(i.title, 'A landing outside an Issue') AS title, i.repo, w.released_at AS at
          FROM factory.merge_windows w
          LEFT JOIN factory.issues i ON i.id = 'issue_' || substring(w.cwd FROM '/\\.claude/worktrees/factory-([0-9]+)-')
          WHERE w.released_at >= ${from} AND w.acquired_at IS NOT NULL AND w.exit_code IS DISTINCT FROM 0`
      : of === 'regressions'
        ? await tx`
            SELECT e.issue_id, i.title, i.repo, e.at
            FROM factory.issue_events e JOIN factory.issues i ON i.id = e.issue_id
            WHERE e.kind = 'regressed' AND e.result = 'applied' AND e.at >= ${from}`
        : await tx`
            SELECT f.issue_id, coalesce(i.title, f.payload->>'title') AS title, i.repo, f.at
            FROM factory.issue_events f JOIN factory.issues i ON i.id = f.issue_id
            WHERE f.kind = 'filed' AND f.version = 1 AND f.at >= ${from} AND f.payload->>'kind' IN ('bug', 'incident')`
  return rows.map((raw) => Named.parse(raw))
}

type Listed = { named: z.infer<typeof Named>; fate: Came['fate'] | null }

/** The list behind one count of the map: every row the count counted, a work repo's in `otherWork` alone. */
export async function readFlowList(
  sql: SQL,
  options: Pick<FlowMapOptions, 'now' | 'window' | 'productsFile' | 'dataDir'> & { of: FlowListKey },
): Promise<FlowListModel> {
  const { now, window, of } = options
  const from = new Date(now.getTime() - WINDOW_MS[window])
  const head = { at: now.toISOString(), window, of }
  if (of === 'rollbacks') {
    const ended = await readRollbacks(options.dataDir, { from, to: now })
    const entries = (ended ?? []).toReversed().map((at) => ({
      at: at.toISOString(),
      title: 'A deploy of the factory that failed and was put back',
      short: 'A deploy of the factory that failed and was put back',
      issue: null,
      product: null,
      fate: null,
    }))
    return { ...head, total: ended?.length ?? null, otherWork: 0, entries: entries.slice(0, FLOW_LIST_MOST) }
  }
  const source = of === 'all' ? null : FLOW_SOURCES.find((key) => key === of)
  const [products, listed] = await Promise.all([
    readProductRows(sql, options.productsFile),
    boundedRead(sql, TIMEOUT_MS, async (tx): Promise<Listed[]> => {
      if (source === undefined) return (await readReturned(tx, of, from)).map((named) => ({ named, fate: null }))
      return (await readCame(tx, from)).filter((item) => source === null || item.source === source)
    }),
  ])
  const given = await namedChanges(
    sql,
    listed.flatMap(({ named }) => named.issue_id ?? []),
  )
  const shown = listed.flatMap(({ named, fate }) => {
    const product = named.repo === null ? null : products.rowOf(named.repo) || null
    // a landing outside an Issue names nothing
    if (product === null && (named.repo !== null || named.issue_id !== null || of !== 'red_landings')) return []
    const title = named.title ?? 'No title'
    const names =
      (named.issue_id === null ? undefined : given.get(named.issue_id)) ?? namedChange(null, title, named.repo)
    return [{ at: named.at.toISOString(), ...names, issue: named.issue_id, product, fate }]
  })
  return {
    ...head,
    total: listed.length,
    otherWork: listed.length - shown.length,
    entries: shown.toSorted((a, b) => b.at.localeCompare(a.at)).slice(0, FLOW_LIST_MOST),
  }
}

export async function readFlowMap(sql: SQL, options: FlowMapOptions): Promise<FlowMapModel> {
  const { now, window } = options
  const from = new Date(now.getTime() - WINDOW_MS[window])
  const samples = options.samples ? options.samples() : readStationSamples(sql, options)
  const [rows, projects, open, queue, atWork, usual, shipped, record, rollbacks] = await Promise.all([
    readProductRows(sql, options.productsFile),
    loadProjects(sql),
    readOpenIssueRows(sql),
    options.queueReasons?.().catch(() => null) ?? null,
    requestPart(
      'flow-map.at_work',
      async () => (await options.atWork?.()) ?? readAtWork(sql, { ...options, samples: () => samples }),
    ),
    requestPart('flow-map.samples', () => samples),
    countedShipped(sql, from),
    requestPart('flow-map.record', () =>
      boundedRead(sql, TIMEOUT_MS, async (tx) => ({
        came: await readCame(tx, from),
        entries: await readEntries(tx, from),
        back: await readBack(tx, from),
        acts: await readLoopActs(tx, from),
      })),
    ),
    readRollbacks(options.dataDir, { from, to: now }),
  ])

  const words = wordsOf(projects)

  const queued = queue
    ? open
        .filter((issue) => issue.state === 'queued' || issue.state === 'settling')
        .map((issue) => ({ since: issue.since, held: holdsOf(issue.state, queue, issue.id).length > 0 }))
    : null
  const stations = stationsOf({
    now,
    atWork,
    queued,
    usual: new Map(
      AT_WORK_STATIONS.flatMap((station) => {
        const figure = stationFigures(usual.get(station)).usual
        return figure === null ? [] : [[station, figure] as const]
      }),
    ),
    stay: new Map(
      AT_WORK_STATIONS.flatMap((station) => {
        const figure = stationFigures(usual.get(station)).stay
        return figure === null ? [] : [[station, figure] as const]
      }),
    ),
    live: shipped.length,
  })
  return {
    at: now.toISOString(),
    window,
    cameIn: record.came.length,
    sources: sourcesOf(record.came),
    stations,
    jam: jamOf(stations),
    moves: movesOf(record.entries, (repo) => rows.rowOf(repo) || null, words),
    back: {
      redLandings: record.back.red,
      regressions: record.back.regressed,
      rollbacks: rollbacks?.length ?? null,
      repairs: record.back.repairs,
    },
    standing: [...(await options.members({ from, now }, words)), ...loopStanding(options.loops(), record.acts, words)],
  }
}
