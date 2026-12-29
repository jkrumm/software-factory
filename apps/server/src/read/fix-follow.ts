// Fix-follow: of the shipped Issues, those another Issue's fix followed. The links come from the blame of each fix and
// revert commit (`app/loops/fix-follow.ts`). Beside them, for each shipped Issue an alert filed: did its fault come back
// (`readAlertFixes`), from the stored signals. A work repo (`isWorkRepo`) is not counted and not named, for any caller.

import type { SQL } from 'bun'
import * as z from 'zod'
import { FIX_PAIRS_MAX } from '@software-factory/contract'
import type { AlertFix, FaultVerdict, FixFollowFigures, FixFollowModel, FixPair } from '@software-factory/contract'
import { isWorkRepo, loadOpenProjects } from './work.ts'
import { changeTitle } from './plain.ts'
import { shortOf } from './short-name.ts'

const HOUR_MS = 3_600_000
export const FOLLOW_MS = 72 * HOUR_MS
const LONG_FOLLOW_MS = 7 * 24 * HOUR_MS

/** A link counts at this many code lines of the Issue at least, which are this share (in tenths) of the fix's code lines. */
const LINK_LINES = 3
const LINK_TENTHS = 3

const FILE_GROUPS = [
  { key: '1-2', below: 3 },
  { key: '3-9', below: 10 },
  { key: '10+', below: Number.POSITIVE_INFINITY },
] as const

const Row = z.object({
  issue_id: z.string(),
  repo: z.string(),
  ranged: z.boolean(),
  /** when the first landed range landed; null without a range, or while the loop has not read it */
  landed_at: z.date().nullable(),
  first_at: z.date(),
  files: z.coerce.number().int(),
  seat: z.string().nullable(),
  /** the oldest fix of another Issue that changed the Issue's lines, and its commit */
  followed_at: z.date().nullable(),
  fix_sha: z.string().nullable(),
  fix_repo: z.string().nullable(),
})

/** One shipped Issue as fix-follow counts it. */
export type FollowShip = z.infer<typeof Row>

/**
 * The shipped Issues whose ship time is in [from, to): an Issue with a landed commits evidence, its time the first
 * landed range's, else the first ship's. The strict link: one fix changed `LINK_LINES` or more of the Issue's code lines,
 * and they are `LINK_TENTHS` tenths of the code lines it changed. A fix the Issue shipped itself is no follow.
 */
export async function readFollowShips(
  sql: SQL,
  w: { from: Date; to: Date; issues?: readonly string[] },
): Promise<FollowShip[]> {
  if (w.issues?.length === 0) return []
  const rows: unknown[] = await sql`
    WITH first AS (
      SELECT DISTINCT ON (q.issue_id) q.issue_id, q.id AS evidence_id, q.at AS first_at,
        q.payload->'landedRange' IS NOT NULL AS ranged
      FROM factory.quality_evidence q
      WHERE q.kind = 'commits' AND q.payload->>'landedAt' IS NOT NULL
        AND ${w.issues === undefined ? sql`true` : sql`q.issue_id IN ${sql([...w.issues])}`}
      ORDER BY q.issue_id, q.at, q.id),
    ships AS (
      SELECT f.issue_id, i.repo, f.ranged, f.first_at, l.landed_at
      FROM first f
      JOIN factory.issues i ON i.id = f.issue_id
      LEFT JOIN LATERAL (
        SELECT min(c.landed_at) AS landed_at FROM factory.landed_commits c WHERE c.evidence_id = f.evidence_id) l ON true
      WHERE coalesce(l.landed_at, f.first_at) >= ${w.from} AND coalesce(l.landed_at, f.first_at) < ${w.to}),
    own AS (
      SELECT DISTINCT s.issue_id, c.repo, c.sha
      FROM ships s
      JOIN factory.quality_evidence q ON q.issue_id = s.issue_id AND q.kind = 'commits'
      JOIN factory.landed_commits c ON c.evidence_id = q.id),
    linked AS (
      SELECT o.issue_id, k.repo, k.fix_sha, sum(k.lines) AS lines
      FROM own o JOIN factory.fix_links k ON k.repo = o.repo AND k.blamed_sha = o.sha
      GROUP BY o.issue_id, k.repo, k.fix_sha),
    followed AS (
      SELECT t.issue_id, min(f.committed_at) AS followed_at,
        (array_agg(t.fix_sha ORDER BY f.committed_at, t.fix_sha))[1] AS fix_sha,
        (array_agg(t.repo ORDER BY f.committed_at, t.fix_sha))[1] AS fix_repo
      FROM linked t JOIN factory.fix_scans f ON f.repo = t.repo AND f.sha = t.fix_sha
      WHERE t.lines >= ${LINK_LINES} AND t.lines * 10 >= f.code_lines * ${LINK_TENTHS}
        AND NOT EXISTS (SELECT 1 FROM own o WHERE o.issue_id = t.issue_id AND o.repo = t.repo AND o.sha = t.fix_sha)
        AND NOT EXISTS (
          SELECT 1 FROM factory.quality_evidence q
          WHERE q.issue_id = t.issue_id AND q.kind = 'commits'
            AND (q.payload->'commits' ? t.fix_sha OR q.payload->>'mergedSha' = t.fix_sha))
      GROUP BY t.issue_id)
    SELECT s.issue_id, s.repo, s.ranged, s.landed_at, s.first_at,
      (SELECT count(DISTINCT path) FROM factory.quality_evidence q, jsonb_array_elements_text(q.payload->'paths') AS path
        WHERE q.issue_id = s.issue_id AND q.kind = 'commits') AS files,
      (SELECT e.payload->'seat'->>'tier' FROM factory.issue_events e
        WHERE e.issue_id = s.issue_id AND e.kind = 'lead_started' AND e.result = 'applied'
        ORDER BY e.version LIMIT 1) AS seat,
      d.followed_at, d.fix_sha, d.fix_repo
    FROM ships s LEFT JOIN followed d ON d.issue_id = s.issue_id`
  const open = await loadOpenProjects(sql)
  return rows.map((row) => Row.parse(row)).filter((ship) => !isWorkRepo(ship.repo, open))
}

/** The counts of one group of shipped Issues as of `now`; a share is over the ships whose time to be followed has passed. */
export function followFigures(ships: readonly FollowShip[], now: Date): FixFollowFigures {
  const read = ships.flatMap((ship) =>
    ship.ranged && ship.landed_at ? [{ landed: ship.landed_at.getTime(), followed: ship.followed_at?.getTime() }] : [],
  )
  const within = (ms: number) => {
    const due = read.filter((ship) => ship.landed + ms <= now.getTime())
    const followed = due.filter((ship) => ship.followed !== undefined && ship.followed - ship.landed <= ms).length
    return { due: due.length, followed, share: due.length === 0 ? null : followed / due.length }
  }
  const short = within(FOLLOW_MS)
  const long = within(LONG_FOLLOW_MS)
  return {
    ships: read.length,
    noRange: ships.filter((ship) => !ship.ranged).length,
    unread: ships.filter((ship) => ship.ranged && !ship.landed_at).length,
    due72h: short.due,
    followed72h: short.followed,
    share72h: short.share,
    due7d: long.due,
    followed7d: long.followed,
    share7d: long.share,
  }
}

/** The ships by a key, each group with its figures; the groups with most ships first. */
export function followGroups(
  ships: readonly FollowShip[],
  now: Date,
  keyOf: (ship: FollowShip) => string,
): (FixFollowFigures & { key: string })[] {
  const groups = new Map<string, FollowShip[]>()
  for (const ship of ships) {
    const key = keyOf(ship)
    const group = groups.get(key)
    if (group) group.push(ship)
    else groups.set(key, [ship])
  }
  return [...groups]
    .map(([key, group]) => ({ key, ...followFigures(group, now) }))
    .toSorted((a, b) => b.ships - a.ships || a.key.localeCompare(b.key))
}

const AlertShip = z.object({
  issue_id: z.string(),
  repo: z.string(),
  closed_at: z.date().nullable(),
  shipped_at: z.date(),
})

const Down = z.object({
  origin: z.string(),
  received_at: z.date(),
  issue_id: z.string().nullable(),
  /** the signal's state: `filed` and `promoted` are the down an Issue of its own was made from */
  state: z.string(),
})

const Operation = z.object({ issue_id: z.string(), operation: z.string() })

/** A later `down` of one of an Issue's subjects; `filed`: its own Issue was made from it. */
interface LaterDown {
  at: Date
  issue: string | null
  filed: boolean
}

/**
 * The verdict `days` after the close, `operations` what each Issue stated. A down has an Issue of its own when its
 * Issue was filed from one of these downs; on any other Issue, or on none, it was held or joined.
 */
function faultVerdict(
  fix: { closedAt: Date | null; operation: string | undefined },
  downs: readonly LaterDown[],
  operations: ReadonlyMap<string, string>,
  days: number,
  now: Date,
): FaultVerdict {
  if (!fix.closedAt) return 'not due'
  const from = fix.closedAt.getTime()
  const to = from + days * 24 * HOUR_MS
  if (now.getTime() < to) return 'not due'
  const within = downs.filter((down) => down.at.getTime() > from && down.at.getTime() <= to)
  if (within.length === 0) return 'quiet'
  const own = new Set(within.flatMap((down) => (down.filed ? [down.issue] : [])))
  const norm = (text: string | undefined) => text?.toLowerCase()
  const said = within.map((down) =>
    down.issue !== null && own.has(down.issue) ? norm(operations.get(down.issue)) : undefined,
  )
  const mine = norm(fix.operation)
  if (mine !== undefined && said.includes(mine)) return 'same'
  return mine === undefined || said.includes(undefined) ? 'unclear' : 'other'
}

/**
 * Each Issue an alert filed (a stored `down` it was filed from) that last shipped in [from, now), with its verdicts for
 * day 3 and day 7 after it closed. Derived on each read: nothing is stored.
 */
export async function readAlertFixes(sql: SQL, w: { from: Date; now: Date }): Promise<AlertFix[]> {
  const rows: unknown[] = await sql`
    WITH shipped AS (
      SELECT issue_id, max(at) AS shipped_at FROM factory.issue_events
      WHERE kind = 'shipped' AND result = 'applied' AND at >= ${w.from} AND at < ${w.now}
      GROUP BY issue_id)
    SELECT s.issue_id, i.repo, i.closed_at, s.shipped_at
    FROM shipped s JOIN factory.issues i ON i.id = s.issue_id
    WHERE EXISTS (SELECT 1 FROM factory.intake_signals g
      WHERE g.issue_id = s.issue_id AND g.state IN ('filed', 'promoted') AND g.alert->>'status' = 'down')
    ORDER BY s.shipped_at DESC, s.issue_id`
  const open = await loadOpenProjects(sql)
  const ships = rows.map((row) => AlertShip.parse(row)).filter((ship) => !isWorkRepo(ship.repo, open))
  if (ships.length === 0) return []
  const ids = sql(ships.map((ship) => ship.issue_id))
  // every down of a subject of these Issues since the first ship of the window
  const downRows: unknown[] = await sql`
    SELECT u.issue_id AS origin, g.received_at, g.issue_id, g.state
    FROM factory.intake_subjects u
    JOIN factory.intake_signals g ON g.source = u.source AND g.alert->>'subject' = u.subject
    WHERE u.issue_id IN ${ids} AND g.alert->>'status' = 'down' AND g.received_at > ${w.from}`
  const downs = downRows.map((row) => Down.parse(row))
  const stated = [
    ...new Set([
      ...ships.map((ship) => ship.issue_id),
      ...downs.flatMap((down) => (down.issue_id ? [down.issue_id] : [])),
    ]),
  ]
  const operationRows: unknown[] = await sql`
    SELECT DISTINCT ON (issue_id) issue_id, payload->>'operation' AS operation FROM factory.issue_events
    WHERE issue_id IN ${sql(stated)} AND kind IN ('shipped', 'closed') AND result = 'applied'
      AND payload->>'operation' IS NOT NULL
    ORDER BY issue_id, version DESC`
  const operations = new Map(
    operationRows.map((row) => Operation.parse(row)).map((row) => [row.issue_id, row.operation]),
  )
  const laterOf = Map.groupBy(downs, (down) => down.origin)
  return ships.map((ship) => {
    const fix = { closedAt: ship.closed_at, operation: operations.get(ship.issue_id) }
    const later = (laterOf.get(ship.issue_id) ?? []).map((down) => ({
      at: down.received_at,
      issue: down.issue_id,
      filed: down.state === 'filed' || down.state === 'promoted',
    }))
    const by = (days: number) => faultVerdict(fix, later, operations, days, w.now)
    return {
      issue: ship.issue_id,
      repo: ship.repo,
      shippedAt: ship.shipped_at.toISOString(),
      day3: by(3),
      day7: by(7),
    }
  })
}

const Fixer = z.object({ sha: z.string(), repo: z.string(), issue_id: z.string() })
const Titled = z.object({ id: z.string(), title: z.string().nullable(), name: z.string().nullable() })

/** The changes followed within 72 hours, newest ship first, each with the Issue of the fix that came first. */
export async function readPairs(
  sql: SQL,
  ships: readonly FollowShip[],
  productOf: (repo: string) => string,
): Promise<FixPair[]> {
  const followed = ships
    .flatMap((ship) =>
      ship.ranged &&
      ship.landed_at &&
      ship.followed_at &&
      ship.followed_at.getTime() - ship.landed_at.getTime() <= FOLLOW_MS
        ? [{ ship, landed: ship.landed_at }]
        : [],
    )
    .toSorted((a, b) => b.landed.getTime() - a.landed.getTime() || a.ship.issue_id.localeCompare(b.ship.issue_id))
    .slice(0, FIX_PAIRS_MAX)
  if (followed.length === 0) return []
  const shas = followed.flatMap(({ ship }) => ship.fix_sha ?? [])
  const fixers: unknown[] = await sql`
    SELECT DISTINCT ON (c.repo, c.sha) c.repo, c.sha, q.issue_id
    FROM factory.landed_commits c JOIN factory.quality_evidence q ON q.id = c.evidence_id
    WHERE c.sha IN ${sql(shas)}
    ORDER BY c.repo, c.sha, q.at, q.id`
  const fixOf = new Map(fixers.map((raw) => Fixer.parse(raw)).map((row) => [`${row.repo} ${row.sha}`, row.issue_id]))
  const ids = [...new Set([...followed.map(({ ship }) => ship.issue_id), ...fixOf.values()])]
  const titled: unknown[] = await sql`SELECT id, title, name FROM factory.issues WHERE id IN ${sql(ids)}`
  const named = titled.map((raw) => Titled.parse(raw))
  const titleOf = new Map(named.map((row) => [row.id, changeTitle(row.title ?? row.id)]))
  const shortFor = new Map(named.map((row) => [row.id, shortOf(row.name, row.title ?? row.id)]))
  return followed.map(({ ship, landed }) => {
    const fix = fixOf.get(`${ship.fix_repo} ${ship.fix_sha}`) ?? null
    return {
      issue: ship.issue_id,
      title: titleOf.get(ship.issue_id) ?? ship.issue_id,
      short: shortFor.get(ship.issue_id) ?? ship.issue_id,
      product: productOf(ship.repo),
      fix,
      fixTitle: fix === null ? null : (titleOf.get(fix) ?? fix),
      fixShort: fix === null ? null : (shortFor.get(fix) ?? fix),
      landedAt: landed.toISOString(),
    }
  })
}

export async function readFixFollow(
  sql: SQL,
  input: { now: Date; days: number; productOf: (repo: string) => string },
): Promise<FixFollowModel> {
  const from = new Date(input.now.getTime() - input.days * 24 * HOUR_MS)
  const ships = await readFollowShips(sql, { from, to: input.now })
  const filesOf = (ship: FollowShip) => FILE_GROUPS.find((group) => ship.files < group.below)?.key ?? '10+'
  const [first] = await sql`SELECT min(landed_at) AS at FROM factory.landed_commits`
  const since = z.object({ at: z.date().nullable() }).parse(first).at
  return {
    at: input.now.toISOString(),
    days: input.days,
    since: since?.toISOString() ?? null,
    total: followFigures(ships, input.now),
    alerts: await readAlertFixes(sql, { from, now: input.now }),
    repos: followGroups(ships, input.now, (ship) => ship.repo),
    products: followGroups(ships, input.now, (ship) => input.productOf(ship.repo)),
    pairs: await readPairs(sql, ships, input.productOf),
    bySeat: followGroups(ships, input.now, (ship) => ship.seat ?? 'unknown'),
    byFiles: FILE_GROUPS.map((group) => ({
      key: group.key,
      ...followFigures(
        ships.filter((ship) => filesOf(ship) === group.key),
        input.now,
      ),
    })),
  }
}
