import type { SQL } from 'bun'
import * as z from 'zod'
import { boundedRead } from './bounded.ts'
import { unreachable } from './production.ts'

/**
 * The outages: per Issue, the stretches during which one of its monitors could not reach its thing (`unreachable`), dated
 * from the downs and ups stored for it. `intake_subjects` keeps a monitor's first down and its last up only, so each
 * spell is read from the signals. The faults list and the Overview heading both read this. Read-only SQL.
 */

const TIMEOUT_MS = 5_000

export interface Spell {
  /** the start the faults list dates it by: an Issue's opening when that is earlier */
  from: Date
  /** the first down alert of the spell, never moved back to the Issue's opening */
  downAt: Date
  /** null: still down */
  to: Date | null
}

export interface Outage {
  issue: string
  /** the host or dependency of its incident; null: on no known host */
  group: string | null
  repo: string
  state: string
  outcome: string | null
  title: string | null
  openedAt: Date | null
  /** oldest first, none overlapping, never empty */
  spells: [Spell, ...Spell[]]
}

const SubjectRow = z.object({
  issue_id: z.string(),
  group_key: z.string().nullable(),
  opened_at: z.date().nullable(),
  repo: z.string(),
  state: z.string(),
  outcome: z.string().nullable(),
  closed_at: z.date().nullable(),
  title: z.string().nullable(),
  filed_at: z.date(),
  up_at: z.date().nullable(),
  events: z.array(z.tuple([z.enum(['down', 'up']), z.coerce.date()])),
})

/** One monitor's spells from its downs and ups; a down while down and an up while up say nothing new. */
function spellsOf(events: readonly (readonly ['down' | 'up', Date])[], closedAt: Date | null): Spell[] {
  const spells: Spell[] = []
  let from: Date | null = null
  for (const [status, at] of events.toSorted((a, b) => a[1].getTime() - b[1].getTime())) {
    if (status === 'down') from ??= at
    else if (from) {
      spells.push({ from, downAt: from, to: at })
      from = null
    }
  }
  // never up again: the Issue's closing ends it
  if (from) spells.push({ from, downAt: from, to: closedAt })
  return spells
}

/** Several monitors' spells as one: down while any of them is. */
function mergeSpells(spells: readonly Spell[]): Spell[] {
  const merged: Spell[] = []
  for (const spell of spells.toSorted((a, b) => a.from.getTime() - b.from.getTime())) {
    const last = merged.at(-1)
    if (!last || (last.to !== null && spell.from > last.to)) merged.push({ ...spell })
    else if (last.to !== null && (spell.to === null || spell.to > last.to)) last.to = spell.to
  }
  return merged
}

/** The outages of the Issues that are open or closed since `since`; a dropped or cancelled one was none. */
export async function readOutages(sql: SQL, since: Date): Promise<Outage[]> {
  const rows: unknown[] = await boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const found: unknown[] = await tx`
      SELECT i.id AS issue_id, n.group_key, n.opened_at, i.repo, i.state, i.outcome, i.closed_at,
        f.payload->>'title' AS title, x.filed_at, x.up_at, e.events
      FROM factory.issues i
      JOIN factory.intake_subjects x ON x.issue_id = i.id
      -- a down after the closing belongs to no spell of this Issue
      CROSS JOIN LATERAL (
        SELECT coalesce(jsonb_agg(jsonb_build_array(g.alert->>'status', g.received_at) ORDER BY g.received_at, g.id), '[]')
          AS events
        FROM factory.intake_signals g
        WHERE g.issue_id = x.issue_id AND g.source = x.source AND g.alert->>'subject' = x.subject
          AND g.alert->>'status' IN ('down', 'up') AND (i.closed_at IS NULL OR g.received_at <= i.closed_at)) e
      -- an alert on no known host has no incident row, and is down all the same
      LEFT JOIN factory.intake_incidents n ON n.issue_id = i.id
      LEFT JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
      WHERE (i.state <> 'closed' OR i.closed_at >= ${since})
        AND (i.outcome IS NULL OR i.outcome NOT IN ('dropped', 'cancelled'))
        AND EXISTS (SELECT 1 FROM factory.intake_signals g
          WHERE g.issue_id = x.issue_id AND g.source = x.source AND g.alert->>'subject' = x.subject AND ${unreachable(tx)})`
    return found
  })
  const issues = Map.groupBy(
    rows.map((raw) => SubjectRow.parse(raw)),
    (row) => row.issue_id,
  )
  return [...issues.values()].flatMap((subjects): Outage[] => {
    const [row] = subjects
    if (!row) return []
    const closedAt = row.state === 'closed' ? row.closed_at : null
    const [first, ...rest] = mergeSpells(
      subjects.flatMap((one) =>
        spellsOf([['down', one.filed_at], ...one.events, ...(one.up_at ? [['up', one.up_at] as const] : [])], closedAt),
      ),
    )
    if (!first) return []
    // the incident may have opened before the first alert this definition counts
    if (row.opened_at && row.opened_at < first.from) first.from = row.opened_at
    return [
      {
        issue: row.issue_id,
        group: row.group_key,
        repo: row.repo,
        state: row.state,
        outcome: row.outcome,
        title: row.title,
        openedAt: row.opened_at,
        spells: [first, ...rest],
      },
    ]
  })
}
