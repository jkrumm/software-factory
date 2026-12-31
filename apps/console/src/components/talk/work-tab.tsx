import { STATE_LABELS } from '@software-factory/contract'
import { ArrowLeftIcon } from '@phosphor-icons/react'
import { linkOptions } from '@tanstack/react-router'
import { cn, useNow } from 'basalt-ui'
import { RowList, type RowListGroup, type RowListItem } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { EmptyState, QueryState } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { changeMarkVariants } from 'basalt-ui/ui/change-mark'
import type { ReactNode } from 'react'
import { Marks } from '@/components/mark'
import { DayChart } from '@/components/talk/day-chart'
import { STATION_NAMES } from '@/lib/at-work'
import {
  CELLS_FROM,
  type Cell,
  cellsOf,
  type DaySpan,
  decidedOf,
  type DecidedRow,
  laterWords,
  reasonWords,
  type WorkGroups,
  type WorkRow,
} from '@/lib/chat-work'
import { format } from '@/lib/format'
import { changeId } from '@/lib/mark'

/** How many rows At work and Next show before the rest fold away. */
const AT_WORK_SHOWN = 6
const NEXT_SHOWN = 3

const LOOK: Record<
  Cell['state'],
  { state: 'shipped' | 'stuck' | 'working' | 'ready' | 'blocked'; className?: string }
> = {
  shipped: { state: 'shipped' },
  stuck: { state: 'stuck' },
  // oxlint-disable-next-line basalt/tw-off-law -- ChangeMark has no state for a change that waits for him upstream:issue_13608
  asks: { state: 'working', className: 'bg-brand' },
  working: { state: 'working' },
  ready: { state: 'ready' },
  blocked: { state: 'blocked' },
}

const signOf = (label: string, look: (typeof LOOK)[Cell['state']]) => ({
  label,
  icon: ({ className }: { className?: string }) => (
    <span aria-hidden className={cn(changeMarkVariants({ state: look.state }), look.className, className)} />
  ),
})

const issueOf = ({ one }: WorkRow): number | null =>
  one.ref.issue === null ? null : Number(one.ref.issue.replace('issue_', ''))

const stationWords = ({ station }: WorkRow['one']): string => {
  if (station === 'closed') return 'Dropped'
  return station === 'set_aside' ? 'Set aside' : STATION_NAMES[station]
}

const reasonOf = (one: WorkRow['one']): string | null => reasonWords(one, (at) => format.date(at, 'day'))

/** What stands at the end of a row: how long it asks or is stuck, where it is, or the date it waits for. */
function endOf({ one, agent, stuck }: WorkRow, state: Cell['state'], now: number): string | null {
  const since = agent?.since ?? one.since
  if (state === 'asks')
    return since === null ? null : `since ${format.time(new Date(since), { hour: '2-digit', minute: '2-digit' })}`
  if (stuck && since !== null)
    return format.duration(Math.max(0, Math.round((now - Date.parse(since)) / 60_000)) * 60_000, 'words')
  if (state === 'working' || state === 'stuck') return stationWords(one)
  return state === 'blocked' && one.waitCause?.kind !== 'change' ? reasonOf(one) : null
}
function rowOf(row: WorkRow, state: Cell['state'], now: number): RowListItem {
  const { one, stuck } = row
  const issue = issueOf(row)
  const value = endOf(row, state, now)
  // a change's name is as long as a title: in the value it would take that width in every row of the list
  const after = state === 'blocked' && one.waitCause?.kind === 'change' ? reasonOf(one) : null
  const item = {
    ...(after === null ? {} : { detail: after }),
    key: one.ref.issue ?? `${one.ref.plan}:${one.ref.key}`,
    label: one.ref.short,
    sign: signOf(stuck ? 'Stuck' : stationWords(one), LOOK[state]),
    ...(value === null ? {} : { value }),
    ...(stuck ? { tone: 'warn' as const } : {}),
  }
  if (issue === null) return item
  return {
    ...item,
    change: changeId(issue),
    href: navTarget(linkOptions({ to: '/issues/$id', params: { id: String(issue) } })),
  }
}

/** The changes by where they stand, short enough to fit: the rest folds away under a head that counts it. */
function Changes({ groups, done }: { groups: WorkGroups; done: number }) {
  const now = useNow(60_000)
  const atWork = (row: WorkRow) => rowOf(row, row.stuck ? 'stuck' : 'working', now)
  const next = (row: WorkRow) => rowOf(row, 'ready', now)
  const total = done + groups.asks.length + groups.atWork.length + groups.canStart.length + groups.cannotStart.length
  // a chat of a few changes hides nothing: all of them fit
  const few = total < CELLS_FROM
  const group = (label: string, items: RowListItem[], fold: 'open' | 'closed', key: string, count?: number) =>
    items.length === 0 && (count ?? 0) === 0
      ? []
      : [{ key, label, fold, items, ...(count === undefined ? {} : { count }) } satisfies RowListGroup]
  const drawn: RowListGroup[] = [
    ...group(
      'Asks you',
      groups.asks.map((row) => rowOf(row, 'asks', now)),
      'open',
      'asks',
    ),
    ...group(
      STATE_LABELS.atWork,
      groups.atWork.slice(0, AT_WORK_SHOWN).map(atWork),
      'open',
      'atWork',
      groups.atWork.length,
    ),
    ...group('More at work', groups.atWork.slice(AT_WORK_SHOWN).map(atWork), 'closed', 'atWorkMore'),
    ...group('Next', groups.canStart.slice(0, NEXT_SHOWN).map(next), 'open', 'next', groups.canStart.length),
    ...group('More can start', groups.canStart.slice(NEXT_SHOWN).map(next), 'closed', 'nextMore'),
    ...group(
      few ? 'Later' : laterWords(groups.cannotStart),
      groups.cannotStart.map((row) => rowOf(row, 'blocked', now)),
      few ? 'open' : 'closed',
      'later',
    ),
    ...group(
      'Done',
      groups.done.map((row) => rowOf(row, 'shipped', now)),
      'closed',
      'done',
      done,
    ),
  ]
  return drawn.length === 0 ? (
    <EmptyState tier="line" cause="No change is ordered yet." />
  ) : (
    <RowList size={32} label="Changes of this chat" groups={drawn} />
  )
}

function Cells({ groups, done }: { groups: WorkGroups; done: number }) {
  const cells = cellsOf(groups, done)
  if (cells.length === 0) return null
  return (
    <div data-testid="work-cells" data-shot="work-cells">
      <Marks
        name="this chat"
        marks={cells.map(({ key, state, row }) => {
          const issue = row === null ? null : issueOf(row)
          return {
            change: issue === null ? key : changeId(issue),
            issue,
            label: row?.one.ref.short ?? null,
            ...LOOK[state],
          }
        })}
      />
    </div>
  )
}

/** The choices taken for him, newest last; each is taken back by saying so. */
function Decided({ rows, onDifferently }: { rows: DecidedRow[]; onDifferently: (row: DecidedRow) => void }) {
  if (rows.length === 0) return null
  return (
    <RowList
      size={72}
      label="Decided for you"
      groups={[
        {
          label: 'Decided for you',
          fold: 'closed',
          items: rows.map((row) => ({
            key: row.key,
            label: row.choice,
            labelLines: 2,
            detail: row.change,
            act: { label: 'Do it differently', onClick: () => onDifferently(row) },
          })),
        },
      ]}
    />
  )
}

export type WorkView = 'list' | 'order'

/**
 * The Work side of a chat: a cell a change, the changes by where they stand and what was decided for him, made to fit
 * without a scroll. `order` is the plan's own page of the side, with the day of the chat at its foot.
 */
export function WorkTab({
  groups,
  done,
  agentsFailed,
  view,
  onView,
  order,
  day,
  onDifferently,
}: {
  groups: WorkGroups
  /** how many changes are done; the read lists only the newest of them */
  done: number
  /** why the agents at work could not be read, so no row says stuck by its agent */
  agentsFailed: { message: string; retry: () => void } | null
  view: WorkView
  onView: (view: WorkView) => void
  /** the plan's steps in order; null: the chat holds no plan */
  order: ReactNode | null
  day: readonly DaySpan[]
  onDifferently: (row: DecidedRow) => void
}) {
  const decided = decidedOf(Object.values(groups).flatMap((rows: WorkRow[]) => rows.map((row) => row.one)))
  const further = order !== null || day.length > 0
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="work-tab" data-shot="work-tab">
      {view === 'order' ? (
        <>
          <Button variant="ghost" size="sm" className="self-start" onClick={() => onView('list')}>
            <ArrowLeftIcon />
            Back to the changes
          </Button>
          {order}
          <DayChart spans={day} />
        </>
      ) : (
        <>
          {agentsFailed ? <QueryState label="the agents at work" phase={{ tag: 'error', ...agentsFailed }} /> : null}
          <Cells groups={groups} done={done} />
          <Changes groups={groups} done={done} />
          <Decided rows={decided} onDifferently={onDifferently} />
          {further ? (
            <Button variant="ghost" size="sm" className="self-start" onClick={() => onView('order')}>
              {order === null ? 'The day of this chat' : 'All steps in order'}
            </Button>
          ) : null}
        </>
      )}
    </div>
  )
}
