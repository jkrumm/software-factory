import { format } from './format.ts'
import { numberOf } from './flow.ts'
import { firstRows, nextRows } from './project.ts'
import type { PlanRowView } from '@software-factory/contract'

/** The open rows of a plan one product shows before the rest are a count. */
export const OPEN_ROWS_SHOWN = 8

export interface PlanLine {
  key: string
  title: string
  state: PlanRowView['state']
  stands?: PlanRowView['stands']
  issue: string | null
  /** what the row waits on, in words; empty when the plan names nothing */
  waits: string
}

const AFTER_DAYS = /^after_days (\d+): closed \S+, until (\S+)$/

/** What a row waits on, from the plan read: its reason, or for an open row the rows before it that are not done. */
function waitsWords(project: string, row: PlanRowView, rows: readonly PlanRowView[]): string {
  const own = (text: string) => text.replaceAll(`${project}:`, '')
  if (row.state === 'open') {
    const unmet = row.after.filter((key) => rows.some((other) => other.key === own(key) && other.state !== 'done'))
    return unmet.length === 0 ? '' : `after ${unmet.map(own).join(', ')}`
  }
  if (row.reason === null) return ''
  const dated = AFTER_DAYS.exec(row.reason)
  if (!dated) return own(row.reason)
  const [, days, until] = dated
  return `until ${format.date(Date.parse(until ?? ''), 'day')}, ${days} days after ${row.after.map(own).join(', ')}`
}

/** The second level of an opened product: the open rows of one project's plan, open ones first, and how many are left. */
export function planLines(project: string, rows: readonly PlanRowView[]): { shown: PlanLine[]; more: number } {
  const { shown, more } = firstRows(nextRows(rows), OPEN_ROWS_SHOWN)
  return {
    shown: shown.map((row) => ({
      key: row.key,
      // a row that adopts an Issue filed by hand has no title of its own
      title: row.title ?? (row.issue ? `Issue ${numberOf(row.issue)}` : row.key),
      state: row.state,
      stands: row.stands,
      issue: row.issue,
      // an open row with nothing before it names its Issue, whose own wait the peek of it shows
      waits: waitsWords(project, row, rows) || (row.issue && row.title ? `Issue ${numberOf(row.issue)}` : ''),
    })),
    more,
  }
}
