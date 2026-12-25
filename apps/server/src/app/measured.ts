import { isReadRow, type FolderRow } from '@software-factory/contract/plan-folder'
import type { PlanningStore } from '../domains/planning/ports.ts'
import type { IssueId } from '../kernel/ids.ts'

export type MeasureReads = Pick<PlanningStore, 'filedRows' | 'planRows'>

/** Whether the plan row the Issue was filed for measures what a build did; false for an Issue of no row. */
export async function measuresRow(planning: MeasureReads, issueId: IssueId): Promise<boolean> {
  for (const [ref, issue] of await planning.filedRows()) {
    if (issue !== issueId) continue
    const at = ref.lastIndexOf(':')
    const rows = await planning.planRows(ref.slice(0, at))
    if (isReadRow(rows.find((row) => row.key === ref.slice(at + 1))?.head as FolderRow['row'] | undefined)) return true
  }
  return false
}
