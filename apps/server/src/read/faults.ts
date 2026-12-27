import {
  FAULT_HITS,
  FAULT_KEPT_MS,
  FAULT_WORK_NAME,
  type Fault,
  type FaultHits,
  type FaultStation,
  type FaultsModel,
  type LoopView,
  PULSE_STALE_MS,
  type SeenBy,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { projectOf } from '../kernel/project-of.ts'
import { STEP_HOST_STATE_FRESH_MS } from '../kernel/host-lines.ts'
import { boundedRead } from './bounded.ts'
import { sameWindows } from './github-budget.ts'
import { loopHung } from './health.ts'
import { readProductRows } from './now.ts'
import { loadProjects } from './project-page.ts'
import { unreachable } from './production.ts'
import { cut, plainText } from './plain.ts'
import { issueNumberOf } from './sessions.ts'

/**
 * What is broken (`GET /v1/faults`): one entry per event, joined from what the factory already stores. Incidents that wait
 * on one another are one; the alerts of a host that is away are that host; while the server's own readings are old, what
 * they alone say is one fault. A work repo is counted and never named. Read-only SQL.
 */

export interface FaultSources {
  sql: SQL
  loops: () => readonly LoopView[]
  /** the products file (`config/products.json`) */
  productsFile: string
  /** the step hosts that are always there; a runner-mode host that sleeps is no fault */
  serverHosts: () => Promise<readonly string[]>
}

/** A refused request older than this is past. */
const REFUSED_FRESH_MS = 10 * 60_000
/** A step host unheard for less than this was a hiccup, not an outage. */
const HOST_OUTAGE_MIN_MS = 10 * 60_000
/** How far before a fault a ship is still "the change before it". */
const CHANGE_WINDOW_MS = 24 * 3_600_000
/** Who sees a repo's changes is read from the ships of this long. */
const SEEN_WINDOW_MS = 60 * 86_400_000
const QUERY_TIMEOUT_MS = 5_000
/** A title as a sentence of the card. */
const WHAT_MAX = 100

/** A fault before it has its order and its words: the repo decides what may be named. */
interface Found extends Omit<Fault, 'products' | 'projects' | 'since' | 'endedAt' | 'steps'> {
  repo: string | null
  /** the repos of every incident joined into it: each names its product and project */
  repos: string[]
  /** the repo of the Issue on it, where that is not `repo`: whose words its matter holds */
  onRepo: string | null
  since: Date
  endedAt: Date | null
  seen: Date | null
  repair: Date | null
  wayBack: Date | null
}

const iso = (date: Date | null | undefined): string | null => date?.toISOString() ?? null
const earliest = (a: Date, b: Date): Date => (a <= b ? a : b)
const latest = (a: Date, b: Date): Date => (a >= b ? a : b)

const base = (over: Pick<Found, 'id' | 'kind' | 'name' | 'what' | 'hits' | 'since'> & Partial<Found>): Found => ({
  repo: null,
  repos: [],
  onRepo: null,
  endedAt: null,
  change: null,
  onIt: null,
  lookAgainAt: null,
  matter: null,
  seen: null,
  repair: null,
  wayBack: null,
  ...over,
})

const stationOf = (state: string): FaultStation =>
  state === 'working' || state === 'waiting' || state === 'watching' || state === 'closed' ? state : 'unstarted'

/** Who a fault hits by who saw the repo's changes lately: others, else him, else only the agents. */
const hitsOfSeen = (seen: ReadonlySet<SeenBy> | undefined): FaultHits =>
  seen?.has('others') ? 'others' : seen?.has('him') ? 'him' : 'agents'

const strongest = (a: FaultHits, b: FaultHits): FaultHits => (FAULT_HITS.indexOf(a) <= FAULT_HITS.indexOf(b) ? a : b)

const IncidentRow = z.object({
  issue_id: z.string(),
  group_key: z.string().nullable(),
  opened_at: z.date().nullable(),
  repo: z.string(),
  state: z.string(),
  closed_at: z.date().nullable(),
  title: z.string().nullable(),
  subjects: z.number().int(),
  still_down: z.number().int(),
  down_at: z.date(),
  up_at: z.date().nullable(),
})

interface Incident {
  issue: string
  /** the host or dependency */
  group: string | null
  repo: string
  state: string
  title: string | null
  since: Date
  seen: Date
  endedAt: Date | null
}

/**
 * Outages open or ended in the last day: the alerts of monitors that could not reach something (`unreachable`). Ended when
 * each is up again, else when the Issue closed.
 */
async function readIncidentFaults(sql: SQL, now: Date): Promise<Incident[]> {
  const kept = new Date(now.getTime() - FAULT_KEPT_MS)
  const rows: unknown[] = await boundedRead(sql, QUERY_TIMEOUT_MS, async (tx) => {
    const found: unknown[] = await tx`
      SELECT i.id AS issue_id, n.group_key, n.opened_at, i.repo, i.state, i.closed_at, f.payload->>'title' AS title,
        s.subjects, s.still_down, s.down_at, s.up_at
      FROM factory.issues i
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS subjects, (count(*) FILTER (WHERE x.up_at IS NULL))::int AS still_down,
          min(x.filed_at) AS down_at, max(x.up_at) AS up_at
        FROM factory.intake_subjects x
        WHERE x.issue_id = i.id AND EXISTS (SELECT 1 FROM factory.intake_signals g
          WHERE g.issue_id = x.issue_id AND g.source = x.source AND g.alert->>'subject' = x.subject AND ${unreachable(tx)})) s
      -- an alert on no known host has no incident row, and is down all the same
      LEFT JOIN factory.intake_incidents n ON n.issue_id = i.id
      LEFT JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
      WHERE (i.state <> 'closed' OR i.closed_at >= ${kept})
        AND (i.outcome IS NULL OR i.outcome NOT IN ('dropped', 'cancelled'))
        AND s.subjects > 0`
    return found
  })
  return rows.map((raw) => {
    const row = IncidentRow.parse(raw)
    const up = row.still_down === 0 ? row.up_at : null
    return {
      issue: row.issue_id,
      group: row.group_key,
      repo: row.repo,
      state: row.state,
      title: row.title,
      since: row.opened_at ? earliest(row.down_at, row.opened_at) : row.down_at,
      seen: row.opened_at ?? row.down_at,
      endedAt: up ?? (row.state === 'closed' ? row.closed_at : null),
    }
  })
}

/** Incidents that wait on one another are one event: each goes to the end of its chain of open `after` edges. */
async function joinByRoot(sql: SQL, incidents: readonly Incident[]): Promise<Incident[][]> {
  if (incidents.length === 0) return []
  const ids = incidents.map((one) => one.issue)
  const rows: { issue_id: string; after_issue: string }[] = await sql`
    SELECT issue_id, after_issue FROM factory.planning_edges
    WHERE satisfied_at IS NULL AND kind = 'after' AND issue_id IN ${sql(ids)} AND after_issue IN ${sql(ids)}`
  const after = new Map(rows.map((row) => [row.issue_id, row.after_issue]))
  const rootOf = (id: string): string => {
    const walked = new Set<string>()
    let at = id
    while (!walked.has(at)) {
      walked.add(at)
      const next = after.get(at)
      if (next === undefined) return at
      at = next
    }
    // a cycle: its smallest id stands for it
    return [...walked].toSorted()[0] ?? id
  }
  const groups = new Map<string, Incident[]>()
  for (const one of incidents) {
    const root = rootOf(one.issue)
    const members = groups.get(root) ?? []
    // the root first: it names the event
    if (one.issue === root) members.unshift(one)
    else members.push(one)
    groups.set(root, members)
  }
  return [...groups.values()]
}

function incidentFault(members: readonly Incident[], hits: ReadonlyMap<string, FaultHits>): Found | null {
  const [root] = members
  if (!root) return null
  const open = members.filter((one) => one.endedAt === null)
  const endedAt = open.length > 0 ? null : new Date(Math.max(...members.map((one) => one.endedAt?.getTime() ?? 0)))
  const since = members.reduce((at, one) => earliest(at, one.since), root.since)
  return base({
    id: `issue:${root.issue}`,
    kind: 'product',
    name: '',
    what: cut(plainText(root.title ?? 'Something is down'), WHAT_MAX),
    hits: members.reduce<FaultHits>((all, one) => strongest(all, hits.get(one.repo) ?? 'agents'), 'agents'),
    repo: root.repo,
    repos: members.map((one) => one.repo),
    since,
    endedAt,
    seen: members.reduce((at, one) => earliest(at, one.seen), root.seen),
    onIt: { issue: issueNumberOf(root.issue), station: stationOf(root.state) },
  })
}

const HostRow = z.object({ host: z.string(), answered: z.boolean(), at: z.date() })

/** A host's spells of not answering in the last day, the one still running last; `live`: its newest state says so now. */
export function awaySpells(samples: readonly { at: Date; answered: boolean }[], now: Date, live: boolean) {
  const spells: { from: Date; to: Date | null }[] = []
  let from: Date | null = null
  let last: Date | null = null
  for (const sample of samples) {
    if (!sample.answered) from ??= last ?? sample.at
    else {
      if (from && sample.at.getTime() - from.getTime() >= HOST_OUTAGE_MIN_MS) spells.push({ from, to: sample.at })
      from = null
      last = sample.at
    }
  }
  const since = from ?? last ?? now
  // one unanswered probe is a hiccup here too
  if (live && now.getTime() - since.getTime() >= HOST_OUTAGE_MIN_MS) spells.push({ from: since, to: null })
  return spells
}

async function readHostFaults(sql: SQL, now: Date, hosts: readonly string[]): Promise<Found[]> {
  if (hosts.length === 0) return []
  const kept = new Date(now.getTime() - FAULT_KEPT_MS)
  const state: unknown[] = await sql`
    SELECT host, answered, at FROM factory.step_host_state
    WHERE host IN ${sql([...hosts])} AND at >= ${new Date(now.getTime() - STEP_HOST_STATE_FRESH_MS)}`
  const down = new Set(
    state
      .map((raw) => HostRow.parse(raw))
      .filter((row) => !row.answered)
      .map((row) => row.host),
  )
  const samples: unknown[] = await sql`
    SELECT host, answered, at FROM factory.step_host_samples
    WHERE host IN ${sql([...hosts])} AND at >= ${kept} AND at <= ${now} ORDER BY host, at`
  // how a spell that is older than the window began: the last answer before it, else the first silence kept
  const before: unknown[] = await sql`
    SELECT DISTINCT ON (host) host, at, answered FROM factory.step_host_samples
    WHERE host IN ${sql([...hosts])} AND at < ${kept}
    ORDER BY host, answered DESC, CASE WHEN answered THEN at END DESC, at`
  const rows = [...before, ...samples].map((raw) => HostRow.parse(raw))
  return hosts.flatMap((host) =>
    awaySpells(
      rows.filter((row) => row.host === host),
      now,
      down.has(host),
    ).map((spell) =>
      base({
        id: `host:${host}:${spell.from.toISOString()}`,
        kind: 'host',
        name: host,
        what: `The machine ${host} does not answer`,
        hits: 'agents',
        since: spell.from,
        endedAt: spell.to,
        seen: spell.from,
      }),
    ),
  )
}

/**
 * The alerts of a host that is away are that one event: its incidents go into the host's fault, which takes their Issue,
 * their repos and whom they hit. An incident elsewhere or outside the spell stays its own, and so does one that is still
 * open once the host is back.
 */
function joinHostAlerts(hosts: Found[], groups: Incident[][], hits: ReadonlyMap<string, FaultHits>): Incident[][] {
  return groups.filter((members) => {
    const root = members[0]
    const open = members.some((one) => one.endedAt === null)
    const host = hosts.find(
      (one) =>
        root?.group?.toLowerCase() === `host:${one.name.toLowerCase()}` &&
        (one.endedAt === null || (!open && root.since <= one.endedAt)) &&
        (root.endedAt === null || root.endedAt >= one.since),
    )
    if (!host || !root) return true
    host.hits = strongest(
      host.hits,
      members.reduce<FaultHits>((all, one) => strongest(all, hits.get(one.repo) ?? 'agents'), 'agents'),
    )
    host.repos.push(...members.map((one) => one.repo))
    if (!host.onIt) {
      host.onIt = { issue: issueNumberOf(root.issue), station: stationOf(root.state) }
      host.onRepo = root.repo
    }
    return false
  })
}

const BudgetRow = z.object({
  reset_at: z.date(),
  used_since: z.date().nullable(),
  refused_since: z.date().nullable(),
  refused_last: z.date().nullable(),
})

async function readGithubFaults(sql: SQL, now: Date): Promise<Found[]> {
  const rows: unknown[] = await sql`
    WITH seen AS (
      SELECT reset_at, at, used >= limit_total AS out,
        EXISTS (SELECT 1 FROM jsonb_each(calls) c WHERE (c.value->>'refused')::int > 0) AS refused
      FROM factory.github_budget WHERE reset_at >= ${new Date(now.getTime() - FAULT_KEPT_MS)} AND at <= ${now})
    SELECT reset_at, min(at) FILTER (WHERE out) AS used_since, min(at) FILTER (WHERE refused) AS refused_since,
      max(at) FILTER (WHERE refused) AS refused_last
    FROM seen GROUP BY reset_at ORDER BY reset_at`
  const min = (a: Date | null, b: Date | null) => (a && b ? earliest(a, b) : (a ?? b))
  const max = (a: Date | null, b: Date | null) => (a && b ? latest(a, b) : (a ?? b))
  const windows = sameWindows(rows.map((raw) => BudgetRow.parse(raw))).map(([first, ...rest]) =>
    rest.reduce(
      (all, next) => ({
        reset_at: all.reset_at,
        used_since: min(all.used_since, next.used_since),
        refused_since: min(all.refused_since, next.refused_since),
        refused_last: max(all.refused_last, next.refused_last),
      }),
      first,
    ),
  )
  const spells = windows.flatMap((row) => {
    const starts = [row.used_since, row.refused_since].filter((at) => at !== null)
    if (starts.length === 0) return []
    const open =
      row.reset_at > now &&
      (row.used_since !== null ||
        (row.refused_last !== null && now.getTime() - row.refused_last.getTime() < REFUSED_FRESH_MS))
    const endedAt = open ? null : row.used_since ? row.reset_at : row.refused_last
    const lookAgain = open ? row.reset_at : null
    return [{ window: row.reset_at, since: starts.reduce(earliest), endedAt, lookAgain, used: row.used_since !== null }]
  })
  // two budgets have windows of their own: refused over the same time, they are one event
  const events: typeof spells = []
  for (const spell of spells.sort((a, b) => a.since.getTime() - b.since.getTime())) {
    const last = events.at(-1)
    if (!last || (last.endedAt !== null && spell.since > last.endedAt)) events.push(spell)
    else
      events[events.length - 1] = {
        ...last,
        endedAt: last.endedAt && spell.endedAt ? latest(last.endedAt, spell.endedAt) : null,
        lookAgain: max(last.lookAgain, spell.lookAgain),
        used: last.used || spell.used,
      }
  }
  return events.map((event) =>
    base({
      id: `github:${event.window.toISOString()}`,
      kind: 'github',
      name: 'GitHub',
      what: event.used ? "GitHub's reads for this hour are used up" : 'GitHub refuses requests',
      hits: 'agents',
      since: event.since,
      endedAt: event.endedAt,
      seen: event.since,
      lookAgainAt: event.lookAgain?.toISOString() ?? null,
    }),
  )
}

const LoginRow = z.object({ account: z.string(), at: z.date(), auth_ok: z.boolean(), first: z.boolean() })
const MarkRow = z.object({
  account: z.string(),
  marked_at: z.date(),
  cleared_at: z.date().nullable(),
  errand_key: z.string(),
})

/** The stretches an account was signed out, from the turns of its readings; the one still running has no end. */
export function loginSpells(turns: readonly { at: Date; ok: boolean }[]) {
  const spells: { from: Date; to: Date | null }[] = []
  let from: Date | null = null
  for (const turn of turns) {
    if (!turn.ok) from ??= turn.at
    else if (from) {
      spells.push({ from, to: turn.at })
      from = null
    }
  }
  if (from) spells.push({ from, to: null })
  return spells
}

async function readLoginFaults(sql: SQL, now: Date): Promise<Found[]> {
  const kept = new Date(now.getTime() - FAULT_KEPT_MS)
  const turns: unknown[] = await sql`
    SELECT account, read_at AS at, auth_ok, before IS NULL AS first FROM (
      SELECT account, read_at, auth_ok, lag(auth_ok) OVER (PARTITION BY account ORDER BY id) AS before
      FROM factory.capacity_readings
      WHERE enabled AND read_at >= ${new Date(now.getTime() - 2 * FAULT_KEPT_MS)} AND read_at <= ${now}) r
    WHERE before IS DISTINCT FROM auth_ok ORDER BY account, read_at`
  const marks: unknown[] = await sql`
    SELECT account, marked_at, cleared_at, errand_key FROM factory.account_auth_marks
    WHERE cleared_at IS NULL OR cleared_at >= ${kept}`
  const readings = turns.map((raw) => LoginRow.parse(raw))
  // signed out at the window's first reading: the spell is dated from its real turn
  for (const turn of readings.filter((row) => row.first && !row.auth_ok)) {
    const [start]: unknown[] = await sql`
      SELECT min(read_at) AS at FROM factory.capacity_readings
      WHERE account = ${turn.account} AND enabled AND read_at <= ${turn.at} AND read_at > coalesce((
        SELECT max(read_at) FROM factory.capacity_readings
        WHERE account = ${turn.account} AND enabled AND auth_ok AND read_at < ${turn.at}), '-infinity')`
    turn.at = AtRow.parse(start).at ?? turn.at
  }
  const marked = marks.map((raw) => MarkRow.parse(raw))
  const accounts = [...new Set([...readings, ...marked].map((row) => row.account))]
  return accounts.flatMap((account): Found[] => {
    const mark = marked.find((one) => one.account === account)
    const spells = loginSpells(
      readings.filter((row) => row.account === account).map((row) => ({ at: row.at, ok: row.auth_ok })),
    )
    // a mark (a lead's turn ended on a 401) is one spell of its own, and the one that holds: the readings may say ok
    if (mark) {
      const own = { from: mark.marked_at, to: mark.cleared_at }
      const at = spells.findLastIndex(
        (one) => (own.to === null || one.from <= own.to) && (one.to === null || one.to >= own.from),
      )
      const met = spells[at]
      if (!met) spells.push(own)
      else
        spells[at] = {
          from: earliest(met.from, own.from),
          // readings that still say signed out keep it open
          to: met.to === null || own.to === null ? null : latest(met.to, own.to),
        }
    }
    return spells
      .filter((spell) => spell.to === null || spell.to >= kept)
      .map((spell) =>
        base({
          id: `login:${account}:${spell.from.toISOString()}`,
          kind: 'login',
          name: `account ${account}`,
          what: `The login of the account ${account} has ended`,
          hits: 'agents',
          since: spell.from,
          endedAt: spell.to,
          seen: spell.from,
        }),
      )
  })
}

const GapRow = z.object({ from_at: z.date(), to_at: z.date() })
const NewestRow = z.object({ at: z.date().nullable() })

/** The server's own readings: old now, or a gap in the last day. */
async function readReadingFaults(sql: SQL, now: Date): Promise<Found[]> {
  const kept = new Date(now.getTime() - FAULT_KEPT_MS)
  const [newest]: unknown[] = await sql`SELECT max(at) AS at FROM factory.host_samples WHERE at <= ${now}`
  const gaps: unknown[] = await sql`
    SELECT before AS from_at, at AS to_at FROM (
      SELECT at, lag(at) OVER (ORDER BY at) AS before FROM factory.host_samples
      -- from the last reading before the window, so a gap that began there counts
      WHERE at >= coalesce((SELECT max(at) FROM factory.host_samples WHERE at < ${kept}), ${kept}) AND at <= ${now}) s
    WHERE at - before > ${`${PULSE_STALE_MS} milliseconds`}::interval ORDER BY at`
  const last = NewestRow.parse(newest).at
  const spells: { from: Date; to: Date | null }[] = gaps.map((raw) => {
    const gap = GapRow.parse(raw)
    return { from: gap.from_at, to: gap.to_at }
  })
  if (last && now.getTime() - last.getTime() > PULSE_STALE_MS) spells.push({ from: last, to: null })
  return spells.map((spell) =>
    base({
      id: `readings:${spell.from.toISOString()}`,
      kind: 'factory',
      name: 'Factory',
      what: "The factory's figures stand still",
      hits: 'him',
      since: spell.from,
      endedAt: spell.to,
      seen: spell.from,
    }),
  )
}

function loopFaults(loops: readonly LoopView[]): Found[] {
  const hung = loops.filter((loop) => loop.passSince !== null && loopHung(loop))
  if (hung.length === 0) return []
  const since = hung.map((loop) => new Date(loop.passSince as string)).reduce(earliest)
  const what =
    hung.length === 1
      ? `The factory's ${hung[0]?.name} loop stands still`
      : `${hung.length} of the factory's loops stand still`
  return [base({ id: 'loops', kind: 'factory', name: 'Factory', what, hits: 'agents', since, seen: since })]
}

const ShipRow = z.object({ at: z.date(), issue_id: z.string(), title: z.string().nullable() })
const AtRow = z.object({ at: z.date().nullable() })
const ErrandRow = z.object({ id: z.string(), summary: z.string() })

/** The change before it, the lead's start, the fix going live, when it is looked at again and what is his. */
async function detailsOf(sql: SQL, fault: Found): Promise<Found> {
  const found = { ...fault }
  const issue = fault.onIt ? `issue_${fault.onIt.issue}` : null
  if (fault.repo !== null) {
    const [ship]: unknown[] = await sql`
      SELECT q.at, q.issue_id, f.payload->>'title' AS title
      FROM factory.quality_ships q
      JOIN factory.issues i ON i.id = q.issue_id
      LEFT JOIN factory.issue_events f ON f.issue_id = q.issue_id AND f.kind = 'filed' AND f.version = 1
      WHERE i.repo = ${fault.repo} AND q.result = 'accepted' AND q.at < ${fault.since}
        AND q.at >= ${new Date(fault.since.getTime() - CHANGE_WINDOW_MS)} AND q.issue_id <> ${issue ?? ''}
      ORDER BY q.at DESC LIMIT 1`
    if (ship) {
      const row = ShipRow.parse(ship)
      found.change = {
        at: row.at.toISOString(),
        issue: issueNumberOf(row.issue_id),
        title: row.title === null ? null : cut(plainText(row.title), WHAT_MAX),
      }
    }
  }
  if (issue === null) return found
  const [lead]: unknown[] = await sql`
    SELECT min(at) AS at FROM factory.issue_events
    WHERE issue_id = ${issue} AND kind = 'lead_started' AND result = 'applied' AND at >= ${new Date(fault.since.getTime() - 60_000)}`
  found.repair = AtRow.parse(lead).at
  const [live]: unknown[] = await sql`
    SELECT min(at) AS at FROM factory.quality_ships
    WHERE issue_id = ${issue} AND result = 'accepted' AND at >= ${fault.since}`
  found.wayBack = AtRow.parse(live).at
  if (fault.endedAt !== null) return found
  const [watch]: unknown[] = await sql`
    SELECT started_at + window_ms * interval '1 millisecond' AS at FROM factory.quality_watches
    WHERE issue_id = ${issue} AND answer IS NULL ORDER BY attempt DESC, watch DESC LIMIT 1`
  if (watch) found.lookAgainAt = iso(AtRow.parse(watch).at)
  const [errand]: unknown[] = await sql`
    SELECT id, summary FROM factory.errands
    WHERE issue_id = ${issue} AND done_at IS NULL AND reached_owner_at IS NOT NULL ORDER BY raised_at LIMIT 1`
  if (errand) {
    const row = ErrandRow.parse(errand)
    found.matter = { id: row.id, act: cut(plainText(row.summary), WHAT_MAX) }
  }
  return found
}

/** The login's Errand of his, by the key its mark holds. */
async function loginMatter(sql: SQL, fault: Found): Promise<Found> {
  if (fault.kind !== 'login' || fault.endedAt !== null) return fault
  const account = fault.name.replace(/^account /, '')
  const [errand]: unknown[] = await sql`
    SELECT e.id, e.summary FROM factory.errands e
    JOIN factory.account_auth_marks m ON m.errand_key = e.request_key
    WHERE m.account = ${account} AND e.done_at IS NULL LIMIT 1`
  if (!errand) return fault
  const row = ErrandRow.parse(errand)
  return { ...fault, matter: { id: row.id, act: cut(plainText(row.summary), WHAT_MAX) } }
}

const SeenRow = z.object({ repo: z.string(), seen: z.string() })

async function readHits(sql: SQL, now: Date, repos: readonly string[]): Promise<Map<string, FaultHits>> {
  if (repos.length === 0) return new Map()
  const rows: unknown[] = await sql`
    SELECT DISTINCT i.repo, e.payload->>'seenBy' AS seen
    FROM factory.issue_events e JOIN factory.issues i ON i.id = e.issue_id
    WHERE e.kind = 'shipped' AND e.result = 'applied' AND e.at >= ${new Date(now.getTime() - SEEN_WINDOW_MS)}
      AND i.repo IN ${sql([...repos])} AND e.payload->>'seenBy' IS NOT NULL`
  const seen = new Map<string, Set<SeenBy>>()
  for (const raw of rows) {
    const row = SeenRow.parse(raw)
    const words = seen.get(row.repo) ?? new Set<SeenBy>()
    seen.set(row.repo, words.add(row.seen as SeenBy))
  }
  return new Map(repos.map((repo) => [repo, hitsOfSeen(seen.get(repo))]))
}

/** What may be said of a fault's repo: a product and a project by name, or nothing of a work repo but that it is one. */
async function namerOf(sql: SQL, productsFile: string) {
  const [rows, projects] = await Promise.all([readProductRows(sql, productsFile), loadProjects(sql)])
  return (fault: Found): Fault => {
    const isWork = (repo: string | null) => repo !== null && projectOf(projects, repo)?.work === true
    const project = fault.repo === null ? undefined : projectOf(projects, fault.repo)
    const hidden = project?.work === true
    const product = fault.repo === null ? null : rows.rowOf(fault.repo) || null
    const { repo, repos, onRepo, since, endedAt, seen, repair, wayBack, ...rest } = fault
    // a work repo lends no name, whichever incident brought it
    const open = [...new Set(repo === null ? repos : [repo, ...repos])].filter((one) => !isWork(one))
    const named = {
      ...rest,
      products: [...new Set(open.flatMap((one) => rows.rowOf(one) || []))],
      projects: [...new Set(open.flatMap((one) => projectOf(projects, one)?.name ?? []))],
      since: since.toISOString(),
      endedAt: iso(endedAt),
      steps: {
        change: fault.change?.at ?? null,
        down: since.toISOString(),
        seen: iso(seen),
        repair: iso(repair),
        wayBack: iso(wayBack),
        up: iso(endedAt),
      },
    }
    const act =
      named.matter && isWork(onRepo ?? repo) ? { ...named.matter, act: 'An act of yours helps' } : named.matter
    if (!hidden) return { ...named, matter: act, name: named.name || (product ?? project?.name ?? 'Unknown') }
    return {
      ...named,
      name: FAULT_WORK_NAME,
      what: 'A work product has a fault',
      change: null,
      matter: act,
    }
  }
}

/** What hits others first, then him, then only the agents; open before ended; in each the oldest first. */
const orderFaults = (faults: readonly Fault[]): Fault[] =>
  faults.toSorted(
    (a, b) =>
      Number(a.endedAt !== null) - Number(b.endedAt !== null) ||
      FAULT_HITS.indexOf(a.hits) - FAULT_HITS.indexOf(b.hits) ||
      a.since.localeCompare(b.since) ||
      a.id.localeCompare(b.id),
  )

export async function readFaults(sources: FaultSources, now: Date): Promise<FaultsModel> {
  const { sql } = sources
  const incidents = await readIncidentFaults(sql, now)
  const hits = await readHits(sql, now, [...new Set(incidents.map((one) => one.repo))])
  const readings = await readReadingFaults(sql, now)
  // what only the server's readings say is not said while they are old: it is that one fault
  const blind = readings.some((one) => one.endedAt === null)
  const unread = async (read: () => Promise<Found[]>) => (await read()).filter((one) => !blind || one.endedAt !== null)
  const hosts = await unread(async () => readHostFaults(sql, now, await sources.serverHosts()))
  const groups = joinHostAlerts(hosts, await joinByRoot(sql, incidents), hits)
  const found = [
    ...groups.flatMap((members) => incidentFault(members, hits) ?? []),
    ...hosts,
    ...(await unread(() => readGithubFaults(sql, now))),
    ...(await unread(() => readLoginFaults(sql, now))),
    ...readings,
    ...loopFaults(sources.loops()),
  ].filter((one) => one.endedAt === null || now.getTime() - one.endedAt.getTime() < FAULT_KEPT_MS)
  const name = await namerOf(sql, sources.productsFile)
  const detailed: Fault[] = []
  for (const fault of found) detailed.push(name(await loginMatter(sql, await detailsOf(sql, fault))))
  return { at: now.toISOString(), faults: orderFaults(detailed) }
}
