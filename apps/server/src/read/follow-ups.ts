// Follow-ups: what the owner added after a ship. A follow-up is an Issue he filed by hand (origin `you`) or a note or amendment
// of his on an Issue, that came within 14 days after the shipped event of another Issue of the same repo; it is attributed to
// the latest such ship. Origin `you` is the owner's word, filed by him or by the orchestrator for him, so both count. The owner's notes carry the actor `owner`. His note at the moment of a filing (version 2, seconds after
// `filed`) is part of the filing, and the Errand notes the factory writes in his name are no act of his words: neither counts.

import type { SQL } from 'bun'
import * as z from 'zod'
import { FOLLOW_UP_ERRAND_NOTE, FOLLOW_UP_WINDOW_DAYS, type FollowUpsModel } from '@software-factory/contract'
import { boundedRead } from './bounded.ts'
import { filerRow } from './filer-row.ts'
import { loadProjects } from './project-page.ts'
import { projectOf } from '../kernel/project-of.ts'
import { shortOf } from './short-name.ts'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const TIMEOUT_MS = 5_000
/** A note this soon after `filed` is the filing's own. */
const FILING_NOTE_SECONDS = 5

const Row = z.object({
  issue_id: z.string(),
  kind: z.string().nullable(),
  act: z.enum(['filed', 'noted', 'amended']),
  at: z.date(),
  title: z.string().nullable(),
  followed_id: z.string(),
  followed_title: z.string().nullable(),
  name: z.string().nullable(),
  followed_name: z.string().nullable(),
  shipped_at: z.date(),
  plan_row: z.string().nullable(),
  filer_plan: z.string().nullable(),
})

const Count = z.object({ ships: z.coerce.number().int() })

/** One project's follow-ups in the window; null when no project has the name (or, for the read token, it is a work project). */
export async function readFollowUps(
  sql: SQL,
  input: { now: Date; repo: string; days: number; redact?: boolean },
): Promise<FollowUpsModel | null> {
  const projects = await loadProjects(sql)
  const project = projectOf(projects, input.repo)
  if (!project || (input.redact && project.work)) return null
  const to = input.now
  const from = new Date(to.getTime() - input.days * DAY_MS)
  const before = new Date(from.getTime() - FOLLOW_UP_WINDOW_DAYS * DAY_MS)
  const { rows, ships } = await boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const found: unknown[] = await tx`
      WITH inrepo AS (
        SELECT i.id, f.payload->>'title' AS title, i.name, f.payload->>'kind' AS kind, f.payload->>'origin' AS origin, f.at AS filed_at,
          f.payload->'filer'->>'plan' AS filer_plan
        FROM factory.issues i
        JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
        WHERE i.repo = ${project.name} OR i.repo = ${project.repo} OR left(i.repo, length(${project.repo}::text) + 1) = ${project.repo}::text || '/'),
      ships AS (
        SELECT e.issue_id, e.at FROM factory.issue_events e JOIN inrepo r ON r.id = e.issue_id
        WHERE e.kind = 'shipped' AND e.result = 'applied' AND e.at >= ${before} AND e.at < ${to}),
      acts AS (
        SELECT r.id AS issue_id, 'filed' AS act, r.filed_at AS at FROM inrepo r WHERE r.origin = 'you'
        UNION ALL
        SELECT e.issue_id, e.kind, e.at
        FROM factory.issue_events e JOIN inrepo r ON r.id = e.issue_id
        WHERE e.kind IN ('noted', 'amended') AND e.actor = 'owner' AND e.result = 'applied'
          -- his chat message, quoted on an Issue by the chat's agent, is no act of his on it
          AND e.key NOT LIKE 'noted:%:his:%'
          AND NOT (e.version = 2 AND e.at - r.filed_at < make_interval(secs => ${FILING_NOTE_SECONDS}))
          AND NOT (e.kind = 'noted' AND coalesce(e.payload->>'text', '') ~ ${FOLLOW_UP_ERRAND_NOTE}))
      SELECT a.issue_id, r.kind, a.act, a.at, r.title, r.name,
        s.issue_id AS followed_id, fr.title AS followed_title, fr.name AS followed_name, s.at AS shipped_at, p.row_key AS plan_row,
        fr.filer_plan
      FROM acts a
      JOIN inrepo r ON r.id = a.issue_id
      CROSS JOIN LATERAL (
        SELECT x.issue_id, x.at FROM ships x
        WHERE x.issue_id <> a.issue_id AND x.at <= a.at AND x.at > a.at - make_interval(days => ${FOLLOW_UP_WINDOW_DAYS})
        ORDER BY x.at DESC, x.issue_id DESC LIMIT 1) s
      JOIN inrepo fr ON fr.id = s.issue_id
      LEFT JOIN factory.planning_filed_rows p ON p.issue_id = s.issue_id AND p.project = ${project.name}
      WHERE a.at >= ${from} AND a.at < ${to}
      ORDER BY a.at DESC, a.issue_id DESC, a.act`
    const [count] = await tx`
      SELECT count(DISTINCT e.issue_id) AS ships
      FROM factory.issue_events e JOIN factory.issues i ON i.id = e.issue_id
      WHERE e.kind = 'shipped' AND e.result = 'applied' AND e.at >= ${from} AND e.at < ${to}
        AND (i.repo = ${project.name} OR i.repo = ${project.repo} OR left(i.repo, length(${project.repo}::text) + 1) = ${project.repo}::text || '/')`
    return { rows: found.map((row) => Row.parse(row)), ships: Count.parse(count).ships }
  })
  const entries = rows.map((row) => ({
    followUp: {
      issue: row.issue_id,
      kind: row.kind,
      act: row.act,
      at: row.at.toISOString(),
      title: row.title ?? '',
      short: shortOf(row.name, row.title ?? '', project.name),
    },
    followed: {
      issue: row.followed_id,
      title: row.followed_title ?? '',
      short: shortOf(row.followed_name, row.followed_title ?? '', project.name),
      shippedAt: row.shipped_at.toISOString(),
    },
    hoursSinceShip: Math.round(((row.at.getTime() - row.shipped_at.getTime()) / HOUR_MS) * 10) / 10,
    planRow: row.plan_row ?? filerRow(row.filer_plan, projects, project.name, input.redact ?? false),
  }))
  return {
    at: to.toISOString(),
    repo: project.name,
    days: input.days,
    summary: {
      ships,
      followUps: entries.length,
      per100Ships: ships === 0 ? null : Math.round((entries.length / ships) * 1000) / 10,
      onPlanRows: entries.filter((entry) => entry.planRow !== null).length,
    },
    entries,
  }
}
