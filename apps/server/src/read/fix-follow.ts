// Fix-follow: of the shipped Issues, those another Issue's fix followed. The links come from the blame of each fix and
// revert commit (`app/loops/fix-follow.ts`). A work repo (`isWorkRepo`) is not counted and not named, for any caller.

import type { SQL } from 'bun'
import * as z from 'zod'
import type { FixFollowFigures, FixFollowModel } from '@software-factory/contract'
import { isWorkRepo, loadOpenProjects } from './work.ts'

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
  /** the oldest fix of another Issue that changed the Issue's lines */
  followed_at: z.date().nullable(),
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
      SELECT t.issue_id, min(f.committed_at) AS followed_at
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
      d.followed_at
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

export async function readFixFollow(sql: SQL, input: { now: Date; days: number }): Promise<FixFollowModel> {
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
    repos: followGroups(ships, input.now, (ship) => ship.repo),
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
