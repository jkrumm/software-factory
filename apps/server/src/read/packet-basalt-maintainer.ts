import type { TeamFigure } from '@software-factory/contract'
import { namedPaths } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { Pin } from '../domains/basalt/bumps.ts'
import type { Change, Diff, DriftParts } from '../domains/basalt/drift.ts'
import { meaningfulPaths } from '../kernel/edge-need.ts'
import { countedFrom } from '../kernel/epoch.ts'
import { readWaitingEdges } from './open-edges.ts'
import type { PacketSection } from './packet.ts'
import {
  namedIssues,
  type PacketTeamFacts,
  type Repos,
  reposOf,
  stamp,
  teamSections,
  wakeSection,
  WITHHELD,
  workNames,
} from './packet-team.ts'
import { plain } from './words.ts'
import { REPO_OF_STEP } from './retro-build.ts'
import { readLeadSeats, type SeatTable } from './seats.ts'
import { issueNumberOf, leadKeyOf } from './sessions.ts'
import { loadUsage } from './usage.ts'
import { loadOpenProjects } from './work.ts'

/**
 * The Basalt Maintainer's packet: nine sections, facts only, from the drift job's stored runs and the factory's reads. The
 * drift job reads no work repo; one that became a work repo since a run was stored is left out here too. Read-only SQL.
 */

/** The caps in tokens, in section order; they add up to the packet's. */
const CAPS = [
  ['Wake and drift', 800],
  ['Libraries', 600],
  ['Open library Issues, oldest first', 1_500],
  ['Pins, and the major ports for the weekly Decision batch', 1_300],
  ['Consumers whose basalt paths changed', 400],
  ['Waivers by consumer: untagged, tagged, no-gap', 300],
  ['Test slots and red runs of the libraries, 24 hours', 200],
  ['Team', 600],
  ['Your acts, 24 hours (stood: its Issue closed; pending: still open)', 300],
] as const

const SLOT_WINDOW_MS = 24 * 3_600_000
const ASK_WINDOW_DAYS = 7
const ASK_USAGE_TIMEOUT_MS = 5_000
/** Cluster hints before the Issues: more than this is no hint. */
const MAX_CLUSTERS = 8

/** A library's publishing project, where its asks are filed, and its commits past the release tag (null: unread). */
export interface Unreleased {
  project: string
  past: readonly string[] | null
}

/** Consumer asks named per library; the rest are counted. */
const MAX_UNRELEASED = 20

/** The drift job's part, folded by the composer from the stored runs (`domains/basalt/`). */
export interface BasaltDriftFacts {
  /** the newest stored run */
  at: Date
  libraries: Extract<TeamFigure, { kind: 'basalt_drift' }>['libraries']
  /** what moved since the member's last shift */
  moved: Diff
  pins: readonly { project: string; pins: readonly Pin[] }[]
  majors: readonly { project: string; line: string }[]
  waivers: DriftParts['waivers']
}

/** The mark of a consumer the shift sends an explorer into, and the line that says what it means (row tm-bm-live). */
const EXPLORE = '; explore'
const EXPLORERS =
  '- explorers: one Explore subagent on Haiku (model haiku) for each consumer marked explore, in ~/SourceRoot/<name>, with the question of your charter; wait for all before your line'

const DiffKey = /^(npm|pin|head|waivers|library|issue|handoff)\/([^/]*)\/?(.*)$/

/** The project a changed part belongs to, when it is a consumer's. */
const consumerOf = (change: Change): string | null => {
  const [, kind, name = ''] = DiffKey.exec(change.at) ?? []
  return kind === 'pin' || kind === 'head' || kind === 'waivers' ? name : null
}

const short = (value: string | null): string => value?.slice(0, 7) ?? 'nothing'

function driftSection(team: PacketTeamFacts, drift: BasaltDriftFacts | null, repos: Repos, hide: Hide): string[] {
  const wake = wakeSection({ ...team, wakes: team.wakes.map((w) => ({ ...w, reason: hide(w.reason) ?? w.reason })) })
  if (!drift) return [...wake, '- the drift job has stored no run yet']
  const { moved } = drift
  const reasons = moved.reasons.filter(
    (reason) => (reason.kind !== 'pin_changed' && reason.kind !== 'consumer_basalt_diff') || repos.open(reason.subject),
  )
  const rest = moved.changes.filter((change) => {
    const consumer = consumerOf(change)
    return consumer === null && /^(npm|library|handoff)\//.test(change.at)
  })
  return [
    ...wake,
    `- drift run ${stamp(drift.at)}: ${moved.first ? 'first run, the baseline' : `${reasons.length} wake reason(s) since your last shift`}`,
    ...reasons.map((reason) => `- ${reason.line}`),
    ...(moved.first
      ? []
      : rest.map((change) => `- ${change.at}: ${change.from ?? 'nothing'} -> ${change.to ?? 'nothing'}`)),
  ]
}

const librarySection = (drift: BasaltDriftFacts | null): string[] =>
  (drift?.libraries ?? []).map(
    (library) =>
      `- ${library.library}: npm ${library.npm ?? 'unread'}, tag ${library.tag ?? 'none'}, ${library.commitsPast} commits ahead, ${library.fragments} changie fragments, release lag ${library.lagDays} d`,
  )

const ClosedAsk = z.object({ id: z.string(), repo: z.string(), source: z.string(), evidence: z.unknown() })
const LandedShas = z.object({ commits: z.array(z.string()).default([]), mergedSha: z.string().nullish() })

/**
 * Per library, the consumer asks closed as done whose landed commit is past the release tag: npm does not have them, however
 * short the lag the drift job's last run counted.
 */
async function unreleasedSection(
  sql: SQL,
  input: { unreleased: ReadonlyMap<string, Unreleased>; drift: BasaltDriftFacts | null; repos: Repos },
): Promise<string[]> {
  const { drift, repos } = input
  const libraries = [...input.unreleased].filter(([, { project }]) => repos.open(project))
  if (!drift || libraries.length === 0) return []
  const consumers = new Set(drift.pins.map((row) => row.project).filter((project) => repos.open(project)))
  const raw: unknown[] = await sql`
    SELECT i.id, i.repo, s.source, q.payload AS evidence
    FROM factory.issues i
    JOIN factory.quality_evidence q ON q.issue_id = i.id AND q.kind = 'commits'
    JOIN LATERAL (SELECT source FROM factory.intake_signals WHERE issue_id = i.id AND state IN ('filed', 'promoted')
      ORDER BY received_at, id LIMIT 1) s ON s.source LIKE 'agent:%'
    WHERE i.repo IN ${sql(libraries.map(([, { project }]) => project))} AND i.state = 'closed' AND i.outcome = 'done'`
  const asks = raw
    .map((row) => ClosedAsk.parse(row))
    .map((row) => ({ ...row, consumer: row.source.slice('agent:'.length) }))
    .filter((row) => row.consumer !== row.repo && consumers.has(row.consumer))
  return libraries.flatMap(([library, { project, past }]) => {
    const head = `- ${library}, consumer asks closed and not released:`
    if (!past) return [`${head} unread`]
    const unreleased = new Set(past)
    const named = new Map(
      asks
        .filter((ask) => ask.repo === project)
        .filter((ask) => {
          const landed = LandedShas.parse(jsonOf(ask.evidence))
          return [...landed.commits, landed.mergedSha ?? ''].some((sha) => unreleased.has(sha))
        })
        .map((ask) => [ask.id, ask.consumer] as const),
    )
    const all = [...named].sort(([a], [b]) => issueNumberOf(a) - issueNumberOf(b))
    if (all.length === 0) return []
    const more = all.length > MAX_UNRELEASED ? `, +${all.length - MAX_UNRELEASED} more` : ''
    const list = all.slice(0, MAX_UNRELEASED).map(([id, consumer]) => `${id} (${consumer})`)
    return [`${head} ${list.join(', ')}${more}`]
  })
}

const pinSection = (drift: BasaltDriftFacts | null, repos: Repos): string[] => {
  if (!drift) return []
  const consumers = drift.pins.filter((row) => repos.open(row.project))
  return [
    ...consumers.map(
      (row) => `- ${row.project}: ${row.pins.map((p) => `${p.library} ${p.pin} (${p.lag})`).join(', ')}`,
    ),
    ...drift.majors.filter((major) => repos.open(major.project)).map((major) => `- major: ${major.line}`),
  ]
}

function changedSection(drift: BasaltDriftFacts | null, repos: Repos): string[] {
  if (!drift || drift.moved.first) return []
  const byConsumer = Map.groupBy(drift.moved.changes, consumerOf)
  const lines = [...byConsumer].flatMap(([project, changes]) => {
    if (project === null || !repos.open(project) || !changes.some((c) => c.at.startsWith('head/'))) return []
    const parts = changes.map((change) => {
      const [, kind, , library] = DiffKey.exec(change.at) ?? []
      if (kind === 'head') return `head ${short(change.from)} -> ${short(change.to)}`
      return `${kind === 'pin' ? `pin ${library}` : 'waivers'} ${change.from ?? 'nothing'} -> ${change.to ?? 'nothing'}`
    })
    // a basalt diff with commits to read: a consumer seen for the first time or gone has none
    const explore = changes.some((c) => c.at.startsWith('head/') && c.from !== null && c.to !== null)
    return [`- ${project}: ${parts.join('; ')}${explore ? EXPLORE : ''}`]
  })
  return lines.some((line) => line.endsWith(EXPLORE)) ? [EXPLORERS, ...lines] : lines
}

/** A consumer's waivers split three ways: tagged with an upstream Issue, named no gap, or untagged (the rest). */
function waiverSection(drift: BasaltDriftFacts | null, repos: Repos): string[] {
  const rows = Object.entries(drift?.waivers ?? {})
    .filter(([project, w]) => repos.open(project) && w.total > 0)
    .map(([project, w]) => {
      const noGap = w.noGap ?? 0
      return { project, tagged: w.withUpstream, noGap, untagged: Math.max(0, w.total - w.withUpstream - noGap) }
    })
    .sort((a, b) => b.untagged - a.untagged || a.project.localeCompare(b.project))
  if (rows.length === 0) return []
  const count = (key: 'untagged' | 'tagged' | 'noGap') => rows.reduce((n, row) => n + row[key], 0)
  return [
    `- ${count('untagged')} untagged, ${count('tagged')} tagged, ${count('noGap')} no-gap, in ${rows.length} consumers`,
    ...rows.map((row) => `- ${row.project}: ${row.untagged} untagged, ${row.tagged} tagged, ${row.noGap} no-gap`),
  ]
}

/** Words that name a work repo, replaced; null: the words may be printed. */
type Hide = (text: string) => string | null

const IssueRow = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.string(),
  wait_reason: z.string().nullable(),
  title: z.string(),
  actor: z.string(),
  filed_at: z.date(),
  filed: z.unknown(),
  prio: z.number().nullable(),
  source: z.string().nullable(),
})
const NodeRow = z.object({ id: z.string(), repo: z.string(), state: z.string() })
const TextRow = z.object({ issue_id: z.string(), text: z.unknown() })

/** The driver hands jsonb back as text; a parsed value passes. */
const jsonOf = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)

/**
 * The module a named path belongs to: the first part under `src/`, else the file without its extension. A document or a
 * test names no module.
 */
export function moduleOf(path: string): string | null {
  if (/\.mdx?$|(^|\/)(docs|tests?|fixtures)\/|\.(test|spec|e2e)\./.test(path)) return null
  const under = /^(.*?(?:^|\/)src\/[^/]+)/.exec(path)?.[1] ?? path
  return under.replace(/\.[A-Za-z0-9]+$/, '')
}

const age = (from: Date, now: Date): string => {
  const hours = Math.max(0, Math.floor((now.getTime() - from.getTime()) / 3_600_000))
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} d`
}

async function issueSection(
  sql: SQL,
  input: { now: Date; libraries: readonly string[]; seatTable?: SeatTable; repos: Repos; hide: Hide },
): Promise<string[]> {
  const { now, repos, hide } = input
  const libraries = input.libraries.filter((library) => repos.open(library))
  if (libraries.length === 0) return []
  const raw: unknown[] = await sql`
    SELECT i.id, i.repo, i.state, i.wait_reason, COALESCE(f.payload->>'title', '') AS title, f.actor, f.at AS filed_at,
      f.payload AS filed,
      (SELECT p.value FROM factory.planning_prios p WHERE p.issue_id = i.id ORDER BY p.at DESC, p.id DESC LIMIT 1) AS prio,
      (SELECT s.source FROM factory.intake_signals s WHERE s.issue_id = i.id AND s.state IN ('filed', 'promoted')
        ORDER BY s.received_at, s.id LIMIT 1) AS source
    FROM factory.issues i
    JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
    WHERE i.repo IN ${sql([...libraries])} AND i.state <> 'closed'
    ORDER BY f.at, i.id`
  const issues = raw.map((row) => IssueRow.parse(row))
  if (issues.length === 0) return []
  const ids = issues.map((issue) => issue.id)
  const all = await readWaitingEdges(sql)
  const near = all.filter((edge) => ids.includes(edge.issue) || ids.includes(edge.after))
  const ends = [...new Set(near.flatMap((edge) => [edge.issue, edge.after]))]
  const nodeRows: unknown[] =
    ends.length === 0
      ? []
      : await sql`SELECT id, repo, state FROM factory.issues WHERE id IN ${sql(ends)} AND state <> 'closed'`
  const nodes = new Map(nodeRows.map((raw) => NodeRow.parse(raw)).map((node) => [node.id, node] as const))
  const edges = near.filter((edge) => nodes.has(edge.issue) && nodes.has(edge.after))
  // in one order: `namedPaths` keeps the first paths it meets, so the hints must not depend on the rows' order
  const textRows: unknown[] = await sql`
    SELECT issue_id, text FROM (
      SELECT issue_id, 0 AS part, version AS n, '' AS key, jsonb_build_object('payload', payload) AS text
      FROM factory.issue_events
      WHERE issue_id IN ${sql(ids)} AND result = 'applied' AND kind IN ('filed', 'noted', 'amended')
      UNION ALL
      SELECT issue_id, 1, 0, id, jsonb_build_object('signal', title || chr(10) || text)
      FROM factory.intake_signals WHERE issue_id IN ${sql(ids)}
    ) t ORDER BY issue_id, part, n, key`
  const texts = textRows.map((row) => TextRow.parse(row))
  const seats = await readLeadSeats(sql, ids, input.seatTable)

  const modules = new Map<string, string[]>()
  for (const issue of issues) {
    const paths = namedPaths(texts.filter((t) => t.issue_id === issue.id).map((t) => jsonOf(t.text)))
    const own = new Set(meaningfulPaths(paths).flatMap((path) => moduleOf(path) ?? []))
    for (const module of own) {
      const at = `${issue.repo} ${module}`
      modules.set(at, [...(modules.get(at) ?? []), issue.id])
    }
  }
  const clusters = [...modules]
    .filter(([at, named]) => named.length > 1 && hide(at) === null)
    .sort(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b))
    .slice(0, MAX_CLUSTERS)
    .map(([at, named]) => `- same module, ${at}: ${named.join(', ')}`)

  const filer = (issue: z.infer<typeof IssueRow>): string => {
    const from = issue.source ?? issue.actor
    return from.startsWith('agent:') ? `agent:${repos.name(from.slice('agent:'.length))}` : from
  }
  return [
    `- ${issues.length} open`,
    ...clusters,
    ...issues.map((issue) => {
      const seat = seats.get(issue.id)
      const after = edges.filter((e) => e.issue === issue.id).map((e) => e.after)
      const blocks = edges
        .filter((e) => e.after === issue.id)
        .map((e) => `${e.issue} (${repos.name(nodes.get(e.issue)?.repo ?? null)}, ${nodes.get(e.issue)?.state})`)
      const facts = [
        `${issue.state}${issue.wait_reason ? ` on ${issue.wait_reason}` : ''}`,
        `${age(issue.filed_at, now)} old`,
        `prio ${issue.prio ?? 0}`,
        seat ? `${seat.tier} ${seat.effort}` : 'no seat',
        `by ${filer(issue)}`,
        ...(after.length > 0 ? [`after ${after.join(', ')}`] : []),
        ...(blocks.length > 0 ? [`blocks ${blocks.join(', ')}`] : []),
      ]
      return `- ${issue.id} ${issue.repo}: ${facts.join(', ')}: ${hide(issue.title) ?? plain(issue.title, 80)}`
    }),
  ]
}

const SpentRow = z.object({ id: z.string(), source: z.string().nullable() })
const AttemptRow = z.object({ issue_id: z.string(), attempt: z.coerce.number(), claude: z.string().nullable() })

/**
 * Of the list dollars spent on the libraries' Issues in the window, the share on Issues a consumer's signal filed. A
 * signal that only joined an Issue names no filer. Unread when the usage record or the consumers cannot be read.
 */
async function askShareLine(
  sql: SQL,
  input: { now: Date; epoch: Date | null; libraries: readonly string[]; drift: BasaltDriftFacts | null; repos: Repos },
): Promise<string> {
  const from = countedFrom(new Date(input.now.getTime() - ASK_WINDOW_DAYS * 86_400_000), input.epoch)
  const line = (share: string, sums = ''): string =>
    `- consumer asks: ${share} of library dollars${sums}, ${ASK_WINDOW_DAYS} days from ${stamp(from)}`
  const libraries = input.libraries.filter((library) => input.repos.open(library))
  if (!input.drift || libraries.length === 0) return line('unread')
  const consumers = new Set(
    input.drift.pins
      .map((row) => row.project)
      .filter((project) => input.repos.open(project) && !input.libraries.includes(project)),
  )
  // an Issue closed before the window spent nothing in it
  const raw: unknown[] = await sql`
    SELECT i.id,
      (SELECT s.source FROM factory.intake_signals s WHERE s.issue_id = i.id AND s.state IN ('filed', 'promoted')
        ORDER BY s.received_at, s.id LIMIT 1) AS source
    FROM factory.issues i
    WHERE i.repo IN ${sql([...libraries])} AND (i.state <> 'closed'
      OR EXISTS (SELECT 1 FROM factory.issue_events e WHERE e.issue_id = i.id AND e.at >= ${from}))`
  const issues = raw.map((row) => SpentRow.parse(row))
  const attemptRows: unknown[] =
    issues.length === 0
      ? []
      : await sql`
          SELECT a.issue_id, a.attempt, h.payload->>'claudeSessionId' AS claude
          FROM factory.lead_attempts a
          LEFT JOIN factory.lead_hook_events h ON h.issue_id = a.issue_id AND h.attempt = a.attempt
          WHERE a.issue_id IN ${sql(issues.map((issue) => issue.id))}
          GROUP BY 1, 2, 3`
  const attempts = attemptRows.map((row) => AttemptRow.parse(row))
  const usage = await loadUsage(sql, {
    issues: issues.map((issue) => ({
      number: issueNumberOf(issue.id),
      attempts: [
        ...Map.groupBy(
          attempts.filter((a) => a.issue_id === issue.id),
          (a) => a.attempt,
        ),
      ].map(([attempt, rows]) => ({
        key: leadKeyOf(issue.id, attempt),
        claudeSessions: rows.flatMap((row) => row.claude ?? []),
      })),
    })),
    listSince: from,
    timeoutMs: ASK_USAGE_TIMEOUT_MS,
  })
  if (!usage) return line('unread')
  let all = 0
  let asked = 0
  for (const issue of issues) {
    const cost = usage.get(issueNumberOf(issue.id))?.total?.cost ?? 0
    all += cost
    if (issue.source?.startsWith('agent:') && consumers.has(issue.source.slice('agent:'.length))) asked += cost
  }
  const sums = ` ($${asked.toFixed(2)} of $${all.toFixed(2)} list)`
  return line(all === 0 ? 'no share' : percent(asked, all), sums)
}

const StepRow = z.object({ repo: z.string(), runs: z.coerce.number(), red: z.coerce.number(), ms: z.coerce.number() })

const percent = (part: number, whole: number): string => (whole === 0 ? '0%' : `${Math.round((part / whole) * 100)}%`)

async function slotSection(
  sql: SQL,
  input: { now: Date; epoch: Date | null; libraries: readonly string[] },
): Promise<string[]> {
  const from = countedFrom(new Date(input.now.getTime() - SLOT_WINDOW_MS), input.epoch)
  const raw: unknown[] = await sql`
    SELECT ${sql.unsafe(REPO_OF_STEP)} AS repo, count(*) AS runs,
      count(*) FILTER (WHERE exit_code IS NOT NULL AND exit_code <> 0) AS red, sum(duration_ms) AS ms
    FROM factory.step_costs WHERE repo IS NOT NULL AND at >= ${from} AND at < ${input.now} GROUP BY 1`
  const rows = raw.map((row) => StepRow.parse(row))
  const total = rows.reduce((sum, row) => sum + row.ms, 0)
  return input.libraries.map((library) => {
    const row = rows.find((r) => r.repo === library) ?? { runs: 0, red: 0, ms: 0 }
    return `- ${library}: ${percent(row.ms, total)} of slot time (${Math.round(row.ms / 60_000)} min), ${row.red} of ${row.runs} runs red (${percent(row.red, row.runs)})`
  })
}

export async function readBasaltMaintainerPacket(
  sql: SQL,
  input: {
    now: Date
    team: PacketTeamFacts
    drift: BasaltDriftFacts | null
    libraries: readonly string[]
    unreleased?: ReadonlyMap<string, Unreleased>
    seatTable?: SeatTable
    epoch?: Date | null
  },
): Promise<PacketSection[]> {
  const { now, drift, libraries } = input
  const repos = reposOf(await loadOpenProjects(sql))
  const named = await workNames(sql, repos)
  const hide: Hide = (text) => (named?.test(text) ? WITHHELD : null)
  // the section prints the member's own lines and the referrals to it, not the other members'
  const team = { ...input.team, others: [] }
  const record = teamSections(team, await namedIssues(sql, team), repos, named)
  const entries: readonly (readonly string[])[] = [
    driftSection(team, drift, repos, hide),
    [
      ...librarySection(drift),
      ...(await unreleasedSection(sql, { unreleased: input.unreleased ?? new Map(), drift, repos })),
      await askShareLine(sql, { now, epoch: input.epoch ?? null, libraries, drift, repos }),
    ],
    await issueSection(sql, { now, libraries, seatTable: input.seatTable, repos, hide }),
    pinSection(drift, repos),
    changedSection(drift, repos),
    waiverSection(drift, repos),
    await slotSection(sql, { now, epoch: input.epoch ?? null, libraries }),
    record.team,
    record.acts,
  ]
  return CAPS.map(([title, cap], index) => ({ n: index + 1, title, cap, entries: entries[index] ?? [] }))
}
