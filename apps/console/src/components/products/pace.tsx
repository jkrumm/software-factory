import { format } from '@/lib/format'
import type { TableRow } from '@/lib/products-table'
import { planEnd } from '@/lib/talk'

/** A time of today as its clock time, an older one as its day. */
export const sinceWords = (at: string | null, now: number): string => {
  if (at === null) return ''
  const then = new Date(at)
  return format.date(then) === format.date(new Date(now))
    ? format.time(then.getTime(), { hour: '2-digit', minute: '2-digit' })
    : format.date(then.getTime(), 'day')
}

/** Where the next plan stands: how much is built, then where it ends. */
const planWords = ({ plan }: Pick<TableRow, 'plan'>, now: number): string => {
  if (!plan?.total || plan.built === null) return ''
  const end = plan.proving ? 'being proven' : plan.end ? planEnd(plan.end, now) : null
  return [`${plan.name}: ${plan.built} of ${plan.total} steps shipped`, end].filter(Boolean).join(', ')
}

export type PaceFact = Record<'label' | 'value', string>

/** Which reads behind a fact failed: the projects (a pause stands over the hours), the plans, what is live. */
export type PaceUnread = Partial<Record<'lasts' | 'plan' | 'live', boolean>>

/** How long a product's work lasts, where its next plan stands and since when it is live: what has no column. */
export function paceFacts(
  row: Pick<TableRow, 'lasts' | 'plan' | 'liveSince'>,
  now: number,
  unread: PaceUnread,
): PaceFact[] {
  return [
    { label: 'Work lasts', value: unread.lasts ? 'not read' : row.lasts },
    { label: 'Next plan', value: unread.plan ? 'not read' : planWords(row, now) },
    { label: 'Live since', value: unread.live ? 'not read' : sinceWords(row.liveSince, now) },
  ].filter((fact) => fact.value !== '')
}
