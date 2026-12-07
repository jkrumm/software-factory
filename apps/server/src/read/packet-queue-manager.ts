import type { MachineEntry, NeedItem, PulseModel, SinceModel, StaleWaitsModel } from '@software-factory/contract'
import { YOURS_KINDS } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { readChain } from './chain.ts'
import type { QueueReasons } from './flow.ts'
import { readMachines, type StepHostReading } from './machines.ts'
import { needsModel, readNeeds } from './needs.ts'
import { chainSection, staleSection } from './packet-chain.ts'
import type { PacketSection } from './packet.ts'
import { type PulseHost, readPulse, type SlotsReading } from './pulse.ts'
import type { SeatTable } from './seats.ts'
import { readSince } from './since.ts'
import { isWorkRepo, loadOpenProjects, REDACTED_REPO } from './work.ts'
import { plain } from './words.ts'

/**
 * The Queue Manager's packet: twelve sections, facts only, from the reads the factory has. A work repo contributes counts
 * and ids and none of its words, whoever reads: its name is `private`. Read-only SQL.
 */

/** The caps in tokens, in section order; they add up to the packet's. */
const CAPS = [
  ['Wake', 300],
  ['Since your last shift', 1_000],
  ['Flow now', 600],
  ['Stale holds and waits', 600],
  ["The owner's list", 800],
  ['Repeated Errands (raised twice or more in 48 hours)', 300],
  ['Blocked chain', 1_500],
  ['Horizon', 400],
  ['Capacity', 300],
  ['Team', 800],
  ['Your acts, 24 hours (stood: its Issue closed; pending: still open)', 500],
  ['Owner notes since your last shift', 300],
] as const

/** The graph track's `read horizon` is the one horizon (D6): section 8 calls it once it is on master. */
const NO_HORIZON = ['- horizon read not built']

const REPEAT_MS = 48 * 3_600_000

/** The friction loop's rule for which Errands are one need (`domains/errands/match.ts`), handed in: `read/` imports no domain code. */
export type ErrandGroupKey = (errand: {
  matchKey: string | null
  repo: string | null
  summary: string
}) => string | null

/** The team record's part of the packet, folded by `app/team-packet.ts`. */
export interface PacketTeamFacts {
  shift: string
  /** where "since your last shift" begins */
  since: Date
  wakes: readonly { key: string; reason: string; kind: string; at: Date }[]
  shiftsToday: number
  /** shifts a member may begin in a day */
  cap: number
  wakesToday: { queued: number; folded: number; capped: number }
  /** list dollars of the week against the member's weekly budget; null: unread, or no budget */
  budget: { week: number; of: number } | null
  /** open referrals to the member */
  referrals: readonly { key: string; from: string; about: string; ask: string; by: Date; overdue: boolean }[]
  /** each other member's last closing line */
  others: readonly PacketLine[]
  /** the member's own closing lines, newest first */
  own: readonly PacketLine[]
  /** the member's acts of 24 hours, newest first */
  acts: readonly { issue: string; act: string; at: Date; reversed: { by: string; at: Date } | null }[]
  /** notes of the owner and of his planning sessions, newest first */
  notes: readonly { at: Date; by: string; text: string }[]
}

interface PacketLine {
  member: string
  at: Date
  endState: string
  line: string
  issues: readonly string[]
}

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

const stamp = (at: Date | string): string =>
  (typeof at === 'string' ? at : at.toISOString()).slice(5, 16).replace('T', ' ')

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** `aim 30, spec 2`, largest first; empty when nothing is counted. */
const tally = (of: Readonly<Record<string, number>>): string =>
  Object.entries(of)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([key, n]) => `${key} ${n}`)
    .join(', ')

const bracketed = (of: Readonly<Record<string, number>>): string => (tally(of) ? ` (${tally(of)})` : '')

interface Repos {
  /** the repo's name as the packet may print it; null: no repo */
  name(repo: string | null): string
  /** whether words of this repo may be printed; a thing with no repo may be about a work repo */
  open(repo: string | null): boolean
}

function wakeSection(team: PacketTeamFacts): string[] {
  const { queued, folded, capped } = team.wakesToday
  const budget = team.budget
    ? `${team.budget.week.toFixed(2)} of ${team.budget.of} list dollars this week`
    : 'not measured'
  return [
    `- shift ${team.shift}; shifts today ${team.shiftsToday} of ${team.cap}; wakes today ${queued} queued, ${folded} folded, ${capped} capped; budget used: ${budget}`,
    ...team.wakes.map((wake) => `- ${oneLine(wake.reason)} (\`${wake.key}\`, ${wake.kind} ${stamp(wake.at)})`),
  ]
}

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

function flowSection(pulse: Omit<PulseModel, 'headline'>, staleWaits: StaleWaitsModel | null): string[] {
  const { states, flow, limit, runway } = pulse
  return [
    `- running ${states.running.count}; ready ${states.ready.count}${bracketed(states.ready.reasons)}; waiting ${states.waiting.count}${bracketed(states.waiting.reasons)}; held ${states.held.count}${bracketed(states.held.reasons)}`,
    `- pace: ${flow.line}; ${flow.shippedLast24h} shipped in 24 h`,
    ...(staleWaits ? [`- stale waits: ${staleWaits.count}${staleWaits.queueRead ? '' : ' (held Issues unread)'}`] : []),
    ...(limit ? [`- limit: ${limit.reasons.join(' and ')} holds ${limit.issues} of ${limit.ready} ready`] : []),
    ...(flow.trend ? [`- ${flow.trend.words}`] : []),
    `- runway: ${runway.hours === null ? 'nothing shipped to measure by' : `${runway.hours} h of ready work`}`,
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

const IssueRow = z.object({ id: z.string(), repo: z.string(), state: z.string() })

/**
 * Every number in a member's words, read as an Issue: no list of spellings (`#35`, `issue-35`, `35`) can be complete, so a
 * count or a date that happens to be a work Issue's number withholds the words too. It fails closed.
 */
const numberedIn = (text: string): string[] => (text.match(/[0-9]+/g) ?? []).map((digits) => `issue_${Number(digits)}`)

/** The Issues the team record names, each with its repo and state. */
async function namedIssues(sql: SQL, team: PacketTeamFacts): Promise<Map<string, z.infer<typeof IssueRow>>> {
  const ids = [
    ...new Set([
      ...team.acts.map((act) => act.issue),
      ...[...team.own, ...team.others].flatMap((line) => numberedIn(`${line.line} ${line.issues.join(' ')}`)),
      ...team.referrals.flatMap((referral) => numberedIn(`${referral.about} ${referral.ask}`)),
    ]),
  ]
  if (ids.length === 0) return new Map()
  const rows: unknown[] = await sql`SELECT id, repo, state FROM factory.issues WHERE id IN ${sql(ids)}`
  return new Map(rows.map((raw) => IssueRow.parse(raw)).map((row) => [row.id, row] as const))
}

const RepoName = z.object({ repo: z.string() })

/**
 * The names of the work repos the factory knows, as a member could write one: the name, and a path's last part. A work
 * repo named like a common word withholds more lines than it must: it fails closed.
 */
async function workNames(sql: SQL, repos: Repos): Promise<RegExp | null> {
  const rows: unknown[] = await sql`
    SELECT name AS repo FROM factory.planning_projects
    UNION SELECT repo FROM factory.planning_projects
    UNION SELECT repo FROM factory.issues`
  const names = rows.flatMap((raw) => {
    const { repo } = RepoName.parse(raw)
    if (repos.open(repo)) return []
    return [repo, repo.split('/').at(-1) ?? '']
      .filter((name) => name !== '')
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  })
  return names.length > 0 ? new RegExp(`(?<![\\w-])(?:${names.join('|')})(?![\\w-])`, 'i') : null
}

const WITHHELD = '(words withheld: it names work in a private repository)'

function teamSections(
  team: PacketTeamFacts,
  issues: ReadonlyMap<string, z.infer<typeof IssueRow>>,
  repos: Repos,
  named: RegExp | null,
): { team: string[]; acts: string[]; notes: string[] } {
  /** A member's words about a work Issue or a work repo stay out: they may repeat what is said there. */
  const words = (text: string): string | null => {
    const hidden = numberedIn(text).some((id) => {
      const issue = issues.get(id)
      return issue !== undefined && !repos.open(issue.repo)
    })
    return hidden || named?.test(text) ? WITHHELD : null
  }
  const line = (of: PacketLine): string => {
    const listed = of.issues.flatMap(numberedIn).filter((id) => issues.has(id))
    return `${stamp(of.at)} ${of.endState}: ${words(`${of.line} ${of.issues.join(' ')}`) ?? oneLine(of.line)}${listed.length > 0 ? ` [${listed.join(', ')}]` : ''}`
  }
  return {
    team: [
      ...team.referrals.map((referral) => {
        const said = words(`${referral.about} ${referral.ask}`)
        return `- referral \`${referral.key}\` from ${referral.from}, by ${stamp(referral.by)}${referral.overdue ? ' (overdue)' : ''}: ${said ?? `${oneLine(referral.about)}: ${oneLine(referral.ask)}`}`
      }),
      ...team.others.map((other) => `- ${other.member}, last: ${line(other)}`),
      ...team.own.map((own) => `- you: ${line(own)}`),
    ],
    acts: team.acts.map((act) => {
      const issue = issues.get(act.issue)
      const outcome = act.reversed
        ? `reversed by ${act.reversed.by} ${stamp(act.reversed.at)}`
        : issue?.state === 'closed'
          ? 'stood'
          : 'pending'
      return `- ${stamp(act.at)} ${act.act} ${act.issue}${issue ? ` ${repos.name(issue.repo)}` : ''}: ${outcome}`
    }),
    notes: team.notes.map((note) => `- ${stamp(note.at)} ${note.by}:\n  ${note.text.replaceAll('\n', '\n  ')}`),
  }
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
  },
): Promise<PacketSection[]> {
  const { now, team, facts } = input
  const open = await loadOpenProjects(sql)
  const repos: Repos = {
    name: (repo) => (repo === null ? 'no repo' : isWorkRepo(repo, open) ? REDACTED_REPO : repo),
    open: (repo) => repo !== null && !isWorkRepo(repo, open),
  }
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
  const entries: readonly (readonly string[])[] = [
    wakeSection(team),
    sinceSection(since, repos),
    flowSection(pulse, input.staleWaits),
    staleSection(input.staleWaits),
    ownerSection(needs.items, repos),
    await repeatedErrands(sql, now, repos, input.groupKeyOf),
    chainSection(chain, now),
    NO_HORIZON,
    capacitySection(facts, machines.machines, repos),
    record.team,
    record.acts,
    record.notes,
  ]
  return CAPS.map(([title, cap], index) => ({ n: index + 1, title, cap, entries: entries[index] ?? [] }))
}
