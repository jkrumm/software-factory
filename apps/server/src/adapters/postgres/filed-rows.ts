import * as z from 'zod'
import { whileUnchanged } from './unchanged.ts'

const FiledRow = z.object({ project: z.string(), row_key: z.string(), issue_id: z.string() })

/**
 * Every filed plan row, from `project:row_key` to its Issue's id, read again only after a row was written. The map is
 * shared: a caller that changes it works on its own `new Map(...)`.
 */
export const everyFiledRow = whileUnchanged(
  'factory.planning_filed_rows',
  async (tx): Promise<ReadonlyMap<string, string>> => {
    const rows: unknown[] = await tx`SELECT project, row_key, issue_id FROM factory.planning_filed_rows`
    return new Map(
      rows.map((raw) => {
        const row = FiledRow.parse(raw)
        return [`${row.project}:${row.row_key}`, row.issue_id] as const
      }),
    )
  },
)
