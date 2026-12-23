import type { HorizonModel, MachineEntry, NeedItem, SinceModel, StaleWaitsModel } from '@software-factory/contract'
import { YOURS_KINDS } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { readChain } from './chain.ts'
import type { QueueReasons } from './flow.ts'
import { readHorizonDated } from './horizon.ts'
import { type LaterPlanFacts, namedLater, readLaterPlans } from './later-plans.ts'
import { readMachines, type StepHostReading } from './machines.ts'
import { needsModel, readNeeds } from './needs.ts'
import { chainSection, staleSection } from './packet-chain.ts'
import type { PacketSection } from './packet.ts'
import { type PulseHost, type PulseReading, readPulse, type SlotsReading } from './pulse.ts'
import type { SeatTable } from './seats.ts'
import { readSince } from './since.ts'
import {
  namedIssues,
  oneLine,
  type PacketTeamFacts,
  type Repos,
  reposOf,
  stamp,
  teamSections,
  wakeSection,
  workNames,
} from './packet-team.ts'
import { queuedSection, readQueued } from './packet-queued.ts'
import { loadOpenProjects } from './work.ts'
import { plain } from './words.ts'

/**
 * The Queue Manager's packet: thirteen sections, facts only, from the reads the factory has. A work repo contributes counts
 * and ids and none of its words, whoever reads: its name is `private`. Read-only SQL.
 */

/** The caps in tokens, in section order; they add up to the packet's. */
const CAPS = [
  ['Wake', 300],
  ['Since your last shift', 700],
  ['Flow now', 600],
  ['Stale holds and waits', 600],
  ["The owner's list", 700],
  ['Repeated Errands (raised twice or more in 48 hours)', 300],
  ['Blocked chain', 1_000],
  ['Horizon', 400],
  ['Capacity', 300],
  ['Team', 800],
  ['Your acts, 24 hours (stood: its Issue closed; pending: still open)', 500],
  ['Owner notes since your last shift', 300],
  ['Queued: superseded, duplicate, shelved, old', 900],
] as const

const REPEAT_MS = 48 * 3_600_000

/** The friction loop's rule for which Errands are one need (`domains/errands/match.ts`), handed in: `read/` imports no domain code. */
export type ErrandGroupKey = (errand: {
  matchKey: string | null
  repo: string | null
  summary: string
}) => string | null

/** What the capacity use case holds now, as the packet prints it. */
export interface PacketCapacity {
  leads: number
  accounts: readonly { account: string; open: boolean; why: string | null; leads: number }[]
  /** the scopes that drain; `project` null: the whole queue */
  drains: readonly {
    project: string | null
    by: string | null
    since: Date | null
    until: Date | null
    reason: string | null
  }[]
}

/** What only the running process can say; each is null or empty when it could not be read. */
export interface PacketHostFacts {
  queue: QueueReasons | null
  host: PulseHost | null
  slots: SlotsReading | null
  capacity: PacketCapacity | null
  stepHosts: readonly StepHostReading[]
  miniSlots: number | null
}

/** `aim 30, spec 2`, largest first; empty when nothing is counted. */
const tally = (of: Readonly<Record<string, number>>): string =>
  Object.entries(of)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([key, n]) => `${key} ${n}`)
    .join(', ')

const bracketed = (of: Readonly<Record<string, number>>): string => (tally(of) ? ` (${tally(of)})` : '')

const SINCE_LABELS = {
  failed: 'regressed',
  incidents: 'incidents opened',
  shipped: 'shipped',
  dropped: 'dropped',
  filed: 'filed',
  screen: 'screened off',
  errands: 'requests closed without the owner',
} as const

function sinceSection(since: SinceModel, repos: Repos): string[] {
  const keys = Object.keys(SINCE_LABELS) as (keyof typeof SINCE_LABELS)[]
  const total = keys.map((key) => `${SINCE_LABELS[key]} ${since.categories[key].count}`).join(', ')
  const items = keys.flatMap((key) =>
    since.categories[key].items.flatMap((item) =>
      repos.open(item.repo)
        ? [
            `- ${SINCE_LABELS[key]} ${stamp(item.at)} ${item.issue ?? '-'} ${repos.name(item.repo)}: ${oneLine(item.title)}`,
          ]
        : item.issue === null
          ? []
          : [`- ${SINCE_LABELS[key]} ${stamp(item.at)} ${item.issue} ${repos.name(item.repo)}`],
    ),
  )
  return [`- ${total}`, ...items]
}

/** Days per product, the driest first among those with a plan, then those with a later plan and the rest with none. */
export function horizonSection(horizon: HorizonModel, later: readonly LaterPlanFacts[]): string[] {
  const { all } = horizon
  const planned = horizon.products.filter((p) => p.why !== 'no plan').sort((a, b) => a.days - b.days)
  const unplanned = horizon.products.filter((p) => p.why === 'no plan').map((p) => p.product)
  const waiting = Map.groupBy(later, (plan) => plan.product)
  const bare = unplanned.filter((product) => !waiting.has(product))
  const [first] = planned
  return [
    `- in all ${all.days} d: ${all.supply} supply, ${all.shipped7d} shipped in 7 days`,
    first ? `- first to run dry: ${first.product}, ${first.days} d` : '- no product has a plan',
    ...planned.map((p) => `- ${p.product} ${p.days} d (${p.supply} supply)`),
    ...unplanned.flatMap((product) => {
      const next = namedLater(waiting.get(product) ?? [])
      return next ? [`- later: ${product} (${next.name}, promote with factory plan promote ${next.plan})`] : []
    }),
    ...(bare.length > 0 ? [`- no plan: ${bare.join(', ')}`] : []),
    ...(horizon.queueRead ? [] : ['- queue reasons unread: a held Issue may count as ready']),
  ]
}

function flowSection(pulse: PulseReading, staleWaits: StaleWaitsModel | null): string[] {
  const { states, flow, limit } = pulse
  return [
    `- running ${states.running.count}; ready ${states.ready.count}${bracketed(states.ready.reasons)}; waiting ${states.waiting.count}${bracketed(states.waiting.reasons)}; held ${states.held.count}${bracketed(states.held.reasons)}`,
    `- pace: ${flow.line}; ${flow.shippedLast24h} shipped in 24 h`,
    ...(staleWaits ? [`- stale waits: ${staleWaits.count}${staleWaits.queueRead ? '' : ' (held Issues unread)'}`] : []),
    ...(limit ? [`- limit: ${limit.reasons.join(' and ')} holds ${limit.issues} of ${limit.ready} ready`] : []),
    ...(flow.trend ? [`- ${flow.trend.words}`] : []),
    ...(pulse.stale ? ['- the host reading or the queue read is old: these figures are not current'] : []),
    ...pulse.exceptions.map((exception) => `- ${exception.issue ? `${exception.issue}: ` : ''}${exception.words}`),
  ]
}

function needLine(item: NeedItem, repos: Repos): string {
  const parts = [`- ${item.kind} ${item.id}`, item.issue ?? '', item.repo ? repos.name(item.repo) : '']
    .filter(Boolean)
    .join(' ')
  const facts = [
    `since ${stamp(item.since)}`,
    item.defaultAt ? `default at ${stamp(item.defaultAt)}` : null,
    item.joined > 0 ? `joined ${item.joined}: ${item.joinedIssues.join(', ')}` : null,
    item.tried ? `tried: ${oneLine(item.tried)}` : null,
  ].filter(Boolean)
  // a quarantined signal with no repo is not marked redacted, yet may be about a work repo
  const words = !item.redacted && repos.open(item.repo)
  return `${parts}, ${facts.join('; ')}${words ? `: ${oneLine(item.title)}` : ''}`
}

function ownerSection(items: readonly NeedItem[], repos: Repos): string[] {
  const yours = items.filter((item) => (YOURS_KINDS as readonly string[]).includes(item.kind))
  const rest = items.filter((item) => !yours.includes(item))
  return [
    `- ${yours.length} wait on the owner, ${rest.length} in intake`,
    ...[...yours, ...rest].map((item) => needLine(item, repos)),
  ]
}

const ErrandRow = z.object({
  id: z.string(),
  summary: z.string(),
  match_key: z.string().nullable(),
  repo: z.string().nullable(),
  raised_at: z.date(),
  done_at: z.date().nullable(),
})

/** A need is raised again as a new Errand, or, while one is open, as a join to it: both count. */
async function repeatedErrands(sql: SQL, now: Date, repos: Repos, groupKeyOf: ErrandGroupKey): Promise<string[]> {
  const from = new Date(now.getTime() - REPEAT_MS)
  const rows: unknown[] = await sql`
    SELECT e.id, e.summary, e.match_key, i.repo, r.at AS raised_at, e.done_at
    FROM (
      SELECT id AS errand_id, raised_at AS at FROM factory.errands
      UNION ALL SELECT errand_id, joined_at FROM factory.errand_joins
    ) r
    JOIN factory.errands e ON e.id = r.errand_id
    LEFT JOIN factory.issues i ON i.id = e.issue_id
    WHERE r.at > ${from} AND r.at <= ${now}
    ORDER BY r.at, e.id`
  const groups = new Map<string, z.infer<typeof ErrandRow>[]>()
  for (const raw of rows) {
    const row = ErrandRow.parse(raw)
    const key = groupKeyOf({ matchKey: row.match_key, repo: row.repo, summary: row.summary }) ?? row.id
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  return [...groups.values()]
    .filter((group) => group.length > 1)
    .sort((a, b) => b.length - a.length || (a[0]?.id ?? '').localeCompare(b[0]?.id ?? ''))
    .map((group) => {
      const newest = group.at(-1)
      const ids = [...new Set(group.map((row) => row.id))]
      const open = new Set(group.filter((row) => row.done_at === null).map((row) => row.id)).size
      const words = group.findLast((row) => repos.open(row.repo))?.summary
      return `- x${group.length} since ${stamp(group[0]?.raised_at ?? now)}, ${open} open, ${repos.name(newest?.repo ?? null)}: ${ids.join(', ')}${words ? `: ${plain(words, 120)}` : ''}`
    })
}

function capacitySection(facts: PacketHostFacts, machines: readonly MachineEntry[], repos: Repos): string[] {
  const { capacity, queue } = facts
  const waits: Record<string, number> = {}
  let aim: string | null = null
  for (const reason of queue?.values() ?? []) {
    waits[reason.kind] = (waits[reason.kind] ?? 0) + 1
    // the lead aim's own sentence names the cap and what runs, and no repo
    if (reason.kind === 'aim') aim ??= reason.message
  }
  return [
    `- running leads: ${capacity ? capacity.leads : 'unread'}`,
    `- admission waits: ${queue === null ? 'unread' : tally(waits) || 'nothing'}`,
    ...(aim ? [`- ${aim}`] : []),
    ...(capacity?.drains ?? []).map(
      (drain) =>
        `- drain: ${drain.project === null ? 'the whole queue' : repos.name(drain.project)} by ${drain.by ?? 'no setter recorded'}${drain.since ? ` since ${stamp(drain.since)}` : ''}${drain.until ? ` until ${stamp(drain.until)}` : ''}${drain.reason && (drain.project === null || repos.open(drain.project)) ? `: ${plain(drain.reason, 100)}` : ''}`,
    ),
    ...(capacity?.accounts ?? []).map(
      (account) =>
        `- account ${account.account}: ${account.open ? 'open' : `closed, ${account.why ?? 'no reason given'}`}, ${account.leads} leads`,
    ),
    ...machines.map(
      (machine) =>
        `- ${machine.name}: ${machine.state}${machine.reason ? ` (${machine.reason})` : ''}, load ${machine.load ?? '-'} of ${machine.loadCeiling ?? '-'}, ${machine.steps.running.length} test steps running, ${machine.steps.waiting.length} waiting`,
    ),
  ]
}

export async function readQueueManagerPacket(
  sql: SQL,
  input: {
    now: Date
    team: PacketTeamFacts
    facts: PacketHostFacts
    groupKeyOf: ErrandGroupKey
    staleWaits: StaleWaitsModel | null
    longWaitMs?: number
    seatTable?: SeatTable
    epoch?: Date | null
    /** `config/products.json` as read */
    productsFile?: unknown
  },
): Promise<PacketSection[]> {
  const { now, team, facts } = input
  const open = await loadOpenProjects(sql)
  const repos = reposOf(open)
  const since = await readSince(sql, { now, since: team.since, redact: true })
  const pulse = await readPulse(sql, {
    now,
    queue: facts.queue,
    host: facts.host,
    slots: facts.slots,
    redact: true,
  })
  const needs = needsModel(
    await readNeeds(sql, now, { longWaitMs: input.longWaitMs, seatTable: input.seatTable, epoch: input.epoch }),
    { redact: true },
  )
  const machines = await readMachines(sql, {
    now,
    mini: { load: facts.host?.load ?? null, loadCeiling: facts.host?.loadCeiling ?? null, slots: facts.miniSlots },
    hosts: facts.stepHosts,
  })
  const chain = await readChain(sql, now, { redact: true, queue: facts.queue ?? undefined })
  const record = teamSections(team, await namedIssues(sql, team), repos, await workNames(sql, repos))
  const horizon = await readHorizonDated(sql, {
    now,
    queue: facts.queue,
    productsFile: input.productsFile,
    seatTable: input.seatTable,
  })
  const later = await readLaterPlans(sql, { products: horizon.products, open: new Set(open.map((p) => p.name)) })
  const entries: readonly (readonly string[])[] = [
    wakeSection(team),
    sinceSection(since, repos),
    flowSection(pulse, input.staleWaits),
    staleSection(input.staleWaits),
    ownerSection(needs.items, repos),
    await repeatedErrands(sql, now, repos, input.groupKeyOf),
    chainSection(chain, now),
    horizonSection(horizon.model, later),
    capacitySection(facts, machines.machines, repos),
    record.team,
    record.acts,
    record.notes,
    queuedSection(await readQueued(sql), repos, now),
  ]
  return CAPS.map(([title, cap], index) => ({ n: index + 1, title, cap, entries: entries[index] ?? [] }))
}
