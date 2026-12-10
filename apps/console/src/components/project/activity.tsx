import { useFormat } from 'basalt-ui'
import { Link } from '@tanstack/react-router'
import { CheckCircleIcon } from '@phosphor-icons/react'
import type { PlanRowView, ProjectPageModel } from '@software-factory/contract'
import { Lozenge, Section, SinceRow, type SinceRowProps } from '@/components/kit'
import { MeterBar } from '@/components/kit/meter-bar'
import type { Tone } from '@/components/kit/tone'
import { numberOf } from '@/lib/flow'
import { PLAN_ROW_WORDS, planSummary, planWhy } from '@/lib/project'
import { cn } from 'basalt-ui/core/cn'
import { Alert } from 'basalt-ui/ui/alert'
import { LINK, Mono, None, NUM, Table, TD, TH } from './parts'

/** A column that a narrow pane folds under the row's title. */
const WIDE_CELL = 'hidden @regular:table-cell'

const POPOVER_LINK =
  'inline-flex items-center gap-1 rounded-sm text-sm underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50'

type Item = { id: string; title: string; kind: string }

function IssueLinks({ id }: { id: string }) {
  return (
    <Link to="/issues/$id" params={{ id: String(numberOf(id)) }} className={POPOVER_LINK}>
      Open the Issue
    </Link>
  )
}

/** One compact row per shipped Issue: its popover carries the full title and the link. */
export function ItemRow({
  item,
  at,
  happened,
  outcome,
  tone,
  project,
  now,
  side,
}: { item: Item; at: string; happened: string; outcome: string; tone: Tone; project: string; now: number } & Pick<
  SinceRowProps,
  'side'
>) {
  return (
    <li className="min-w-0">
      <SinceRow
        icon={CheckCircleIcon}
        tone={tone}
        outcome={outcome}
        happened={happened}
        title={item.title}
        number={String(numberOf(item.id))}
        project={project}
        at={at}
        now={now}
        side={side}
      >
        <IssueLinks id={item.id} />
      </SinceRow>
    </li>
  )
}

const ROW_TONE: Record<PlanRowView['state'], Tone> = { done: 'good', open: 'accent', filable: 'good', waiting: 'warn' }
const ROW_ORDER: Record<PlanRowView['state'], number> = { open: 0, filable: 1, waiting: 2, done: 3 }

/** The plan's rows as the tabs list them: the ones in flight first, the finished ones last, each group in plan order. */
export const planOrder = (rows: readonly PlanRowView[]): PlanRowView[] =>
  rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => ROW_ORDER[a.row.state] - ROW_ORDER[b.row.state] || a.index - b.index)
    .map(({ row }) => row)

/** The plan: how far it is, and every row with its state and why, the rows in flight first and the finished ones last. */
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
    summary.open > 0 ? `${summary.open} in flight` : '',
    summary.filable > 0 ? `${summary.filable} may file now` : '',
    summary.waiting > 0 ? `${summary.waiting} ${summary.waiting === 1 ? 'waits' : 'wait'}` : '',
  ]
    .filter(Boolean)
    .join(', ')
  const ordered = planOrder(rows)
  const f = useFormat()
  // a plan's dates are UTC days: the reader's zone must not move one
  const day = (at: Date) => f.date(at, 'day', { year: 'numeric', timeZone: 'UTC' })
  return (
    <Section
      title="Plan rows"
      hint="plan"
      aside={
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
          <None>This project has no plan rows.</None>
        ) : (
          <>
            <div className="grid gap-2">
              <MeterBar value={(summary.done ?? 0) / summary.total} tone="good" />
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
                const state = <Lozenge tone={ROW_TONE[row.state]}>{PLAN_ROW_WORDS[row.state]}</Lozenge>
                const why = row.reason ? planWhy(row.reason, project, rows, day) : ''
                return (
                  <tr key={row.key}>
                    <td className={cn(TD, 'min-w-0 whitespace-normal')}>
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

/** The monitors (Uptime Kuma, ClickStack) whose alerts the door files in this project, with the last thing each said. */
export function MonitorsSection({ page }: { page: ProjectPageModel }) {
  const { monitors } = page.production
  return (
    <Section title="Monitors">
      {monitors.length === 0 ? (
        <None>
          No monitor sends its alerts here. Route one with <Mono>factory door route-set --help</Mono>.
        </None>
      ) : (
        <Table
          wraps
          label="Monitors"
          head={
            <>
              <th className={cn(TH, WIDE_CELL)}>Source</th>
              <th className={TH}>Monitor</th>
              <th className={cn(TH, WIDE_CELL)}>Last event</th>
              <th className={cn(TH, NUM, WIDE_CELL)} title="Counted since the monitor was routed here">
                Alerts that filed no Issue
              </th>
            </>
          }
        >
          {monitors.map((monitor) => (
            <tr key={`${monitor.source}/${monitor.monitor}`}>
              <td className={cn(TD, WIDE_CELL)}>
                <Mono>{monitor.source}</Mono>
              </td>
              <td className={cn(TD, 'min-w-0 whitespace-normal')}>
                {monitor.monitor}
                <div className="pt-1 text-muted-foreground @regular:hidden">
                  {monitor.source}, {monitor.lastEvent ?? 'no event yet'}, {monitor.quiet} alerts that filed no Issue
                </div>
              </td>
              <td className={cn(TD, WIDE_CELL, 'text-muted-foreground')}>{monitor.lastEvent ?? 'None yet'}</td>
              <td className={cn(TD, NUM, WIDE_CELL)}>{monitor.quiet}</td>
            </tr>
          ))}
        </Table>
      )}
    </Section>
  )
}
