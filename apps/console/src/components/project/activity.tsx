import { useFormat } from 'basalt-ui'
import { EmptyState, Section } from 'basalt-ui/page'
import { infoOf } from '@/components/kit/info-hint'
import { SayInChat } from '@/components/talk/say-in-chat'
import { useThreads } from '@/queries/threads'
import { Link } from '@tanstack/react-router'
import type { PlanRowView } from '@software-factory/contract'
import { Lozenge } from '@/components/kit'
import { Meter } from 'basalt-ui/ui/meter'
import type { Tone } from '@/components/kit/tone'
import { numberOf } from '@/lib/flow'
import { planRowWord, planSummary, planWhy } from '@/lib/project'
import { cn } from 'basalt-ui/core/cn'
import { Alert } from 'basalt-ui/ui/alert'
import { LINK, Table, TD, TH, WIDE_CELL } from './parts'

const ROW_TONE: Record<PlanRowView['state'], Tone> = { done: 'good', open: 'accent', filable: 'good', waiting: 'warn' }
const OPEN_TONE: Record<NonNullable<PlanRowView['stands']>, Tone> = { later: 'neutral', work: 'accent', waits: 'warn' }
const rowTone = (row: PlanRowView): Tone =>
  row.state === 'open' && row.stands ? OPEN_TONE[row.stands] : ROW_TONE[row.state]
const ROW_ORDER: Record<PlanRowView['state'], number> = { open: 0, filable: 1, waiting: 2, done: 3 }

/** The plan's rows as the tabs list them: the open ones first, the finished ones last, each group in plan order. */
export const planOrder = (rows: readonly PlanRowView[]): PlanRowView[] =>
  rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => ROW_ORDER[a.row.state] - ROW_ORDER[b.row.state] || a.index - b.index)
    .map(({ row }) => row)

/** The plan: how far it is, and every row with its state and why, the open rows first and the finished ones last. */
export function PlanTable({
  project,
  rows,
  pruned,
  error,
}: {
  project: string
  rows: readonly PlanRowView[]
  pruned: number
  error: string | null
}) {
  const summary = planSummary({ rows, pruned })
  const progress = [
    `${summary.done} of ${summary.total} rows done`,
    summary.open > 0 ? `${summary.open} open` : '',
    summary.filable > 0 ? `${summary.filable} may file now` : '',
    summary.waiting > 0 ? `${summary.waiting} ${summary.waiting === 1 ? 'waits' : 'wait'}` : '',
  ]
    .filter(Boolean)
    .join(', ')
  const ordered = planOrder(rows)
  const f = useFormat()
  // only where the project's product has chats on: else there is no chat to say it in
  const said = useThreads().data?.on.some((one) => one.repos.includes(project)) ?? false
  // a plan's dates are UTC days: the reader's zone must not move one
  const day = (at: Date) => f.date(at, 'day', { year: 'numeric', timeZone: 'UTC' })
  return (
    <Section
      divided
      title="Plan rows"
      info={infoOf('plan')}
      end={
        <Link to="/work" search={{ as: 'chain', project } as never} className={LINK}>
          Open as chain
        </Link>
      }
    >
      <div className="@container grid min-w-0 gap-3" data-shot="plan">
        {error ? (
          <Alert tone="warn">The plan on the default branch does not parse; showing the last valid plan. {error}</Alert>
        ) : null}
        {summary.total === 0 ? (
          <EmptyState tier="line" cause="This project has no plan rows." />
        ) : (
          <>
            <div className="grid gap-2">
              <Meter
                bare
                aria-hidden="true"
                sentence="Share of the plan that is done"
                value={(summary.done ?? 0) / summary.total}
                max={1}
                tone="good"
              />
              <p className="text-sm text-muted-foreground tabular-nums">{progress}</p>
            </div>
            <Table
              wraps
              label="Plan rows"
              head={
                <>
                  <th className={cn(TH, WIDE_CELL)}>Row</th>
                  <th className={cn(TH, WIDE_CELL)}>State</th>
                  <th className={cn(TH, WIDE_CELL)}>Why</th>
                </>
              }
            >
              {ordered.map((row) => {
                const state = <Lozenge tone={rowTone(row)}>{planRowWord(row)}</Lozenge>
                const why = row.reason ? planWhy(row.reason, project, rows, day) : ''
                return (
                  <tr key={row.key}>
                    <td className={cn(TD, 'min-w-0 whitespace-normal')}>
                      {said && row.state !== 'done' ? (
                        <div className="float-right pl-2">
                          <SayInChat
                            to={{ ...(row.plan ? { plan: `${project}/${row.plan}` } : {}), product: project }}
                            text={`Where does the step "${row.title ?? row.key}" stand? (plan row ${row.key})`}
                            about={row.title ?? row.key}
                            label="Ask"
                          />
                        </div>
                      ) : null}
                      {row.issue ? (
                        <Link to="/issues/$id" params={{ id: String(numberOf(row.issue)) }} className={LINK}>
                          {row.title ?? row.key}
                        </Link>
                      ) : (
                        <span>{row.title ?? row.key}</span>
                      )}
                      <div className="flex flex-wrap items-baseline gap-2 pt-1 text-muted-foreground @regular:hidden">
                        {state}
                        {why}
                      </div>
                    </td>
                    <td className={cn(TD, WIDE_CELL)}>{state}</td>
                    <td className={cn(TD, WIDE_CELL, 'whitespace-normal text-muted-foreground')}>{why}</td>
                  </tr>
                )
              })}
            </Table>
          </>
        )}
      </div>
    </Section>
  )
}
