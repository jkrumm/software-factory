import type { SQL } from 'bun'
import { replay } from '../../domains/work/machine.ts'
import type { IssueId } from '../../kernel/ids.ts'
import { appliedOf, FOLDED_COLUMNS, foldedSet, type IssueColumns, issueColumnsOf } from './work-store.ts'

/** Issues one statement reads with their applied events. */
const BATCH = 200

/** The columns besides the folded ones that the write path keeps from the same Issue. */
const KEPT_COLUMNS = ['repo', 'state', 'wait_reason', 'outcome', 'version'] as const

export interface IssueRowsPass {
  /** Issues read */
  issues: number
  /** rows whose folded columns are empty: written by a release before them, or never written since */
  unfilled: number
  /** rows that differ from their replay, by the columns that differ; an unfilled row is not one */
  mismatches: { id: string; columns: string[] }[]
  /** rows whose folded columns were written from their replay (`repair` only) */
  written: number
  /** Issues whose log does not replay, and why; `filled`: the write path wrote the row, so its log once replayed */
  unreplayable: { id: string; detail: string; filled: boolean }[]
}

/** One value as a comparison sees it: a time by its instant, JSON whatever its key order. */
function canonical(value: unknown): unknown {
  if (value === undefined || value === null) return null
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(canonical)
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
    return Object.fromEntries(entries.map(([k, v]) => [k, canonical(v)]))
  }
  return value
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))

type Row = Record<string, unknown>

/** One batch after `after`: each Issue's row (`r_` columns) once per applied event, oldest first; an Issue with none once. */
async function readBatch(sql: SQL, after: string): Promise<Row[]> {
  // One statement, so the rows and their events are one snapshot: a write commits the row and its event together.
  return await sql`
    WITH batch AS (SELECT * FROM factory.issues WHERE id > ${after} ORDER BY id LIMIT ${BATCH})
    SELECT b.id AS r_id, b.repo AS r_repo, b.state AS r_state, b.wait_reason AS r_wait_reason, b.outcome AS r_outcome,
      b.version AS r_version, b.title AS r_title, b.name AS r_name, b.kind AS r_kind, b.origin AS r_origin, b.seat AS r_seat, b.size AS r_size,
      b.checkpoint AS r_checkpoint, b.attempt AS r_attempt, b.watch AS r_watch, b.filed_at AS r_filed_at,
      b.updated_at AS r_updated_at, b.closed_at AS r_closed_at, b.wait AS r_wait, b.plan AS r_plan, b.pinned AS r_pinned,
      e.*
    FROM batch b LEFT JOIN factory.issue_events e ON e.issue_id = b.id AND e.result = 'applied'
    ORDER BY b.id, e.version`
}

/**
 * Replays every Issue and compares its row with the fold: the folded columns always, the kept ones (`repo`, `state`,
 * `wait_reason`, `outcome`, `version`) when `kept`. With `repair`, a row whose folded columns are empty or differ is
 * written from its replay, guarded by its version: a write that came between commits its own fold and wins. Safe to run
 * any number of times, beside the live server. The kept columns are only ever reported: the write path owns them.
 */
export async function passIssueRows(sql: SQL, opts: { repair: boolean; kept: boolean }): Promise<IssueRowsPass> {
  const pass: IssueRowsPass = { issues: 0, unfilled: 0, mismatches: [], written: 0, unreplayable: [] }
  const compared: readonly (keyof IssueColumns)[] = opts.kept ? [...KEPT_COLUMNS, ...FOLDED_COLUMNS] : FOLDED_COLUMNS
  let after = ''
  for (;;) {
    const rows = await readBatch(sql, after)
    if (rows.length === 0) return pass
    const byIssue = new Map<string, Row[]>()
    for (const row of rows) {
      const id = String(row.r_id)
      byIssue.set(id, [...(byIssue.get(id) ?? []), row])
    }
    for (const [id, lines] of byIssue) {
      after = id
      pass.issues++
      const head = lines[0] as Row
      const unfilled = head.r_filed_at === null
      if (unfilled) pass.unfilled++
      let columns: IssueColumns
      let issue: ReturnType<typeof replay>
      try {
        const records = lines.filter((line) => line.id !== null).map(appliedOf)
        issue = replay(id as IssueId, records)
        columns = issueColumnsOf(issue)
      } catch (error) {
        pass.unreplayable.push({
          id,
          detail: error instanceof Error ? error.message : String(error),
          filled: !unfilled,
        })
        continue
      }
      const differ = compared.filter((column) => !same(head[`r_${column}`], columns[column]))
      const folded = differ.filter((column) => (FOLDED_COLUMNS as readonly string[]).includes(column))
      if (differ.length > 0 && !unfilled) pass.mismatches.push({ id, columns: differ })
      if (!opts.repair || folded.length === 0) continue
      const written: unknown[] = await sql`
        UPDATE factory.issues SET ${foldedSet(sql, issue)} WHERE id = ${id} AND version = ${issue.version} RETURNING id`
      pass.written += written.length
    }
  }
}

/** One line for a log: what a pass read and did. */
export function issueRowsLine(pass: IssueRowsPass, ms: number): string {
  return (
    `issue rows: ${pass.issues} Issues replayed in ${(ms / 1000).toFixed(1)}s, ${pass.unfilled} unfilled, ` +
    `${pass.mismatches.length} mismatches, ${pass.written} written, ${pass.unreplayable.length} unreplayable`
  )
}
