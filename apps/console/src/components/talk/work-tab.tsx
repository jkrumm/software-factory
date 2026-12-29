import { STATE_LABELS } from '@software-factory/contract'
import { linkOptions } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { RowList, type RowListGroup, type RowListItem } from 'basalt-ui/cards'
import { ControlHome } from 'basalt-ui/controls'
import { navTarget } from 'basalt-ui/router'
import { QueryState } from 'basalt-ui/page'
import { changeMarkVariants, type ChangeState } from 'basalt-ui/ui/change-mark'
import { Segmented } from 'basalt-ui/ui/segmented'
import type { ReactNode } from 'react'
import { DayChart } from '@/components/talk/day-chart'
import { STATION_NAMES } from '@/lib/at-work'
import { causeWords, type DaySpan, decidedOf, type DecidedRow, type WorkGroups, type WorkRow } from '@/lib/chat-work'
import { format } from '@/lib/format'
import { changeId } from '@/lib/mark'

const signOf = (label: string, state: ChangeState) => ({
  label,
  icon: ({ className }: { className?: string }) => (
    <span aria-hidden className={changeMarkVariants({ state, className })} />
  ),
})

/** Its time against the usual at this station, in words: the side is too narrow for the row's own bar. */
function timeWords(here: number, usual: number | null): string {
  const words = format.duration(here * 60_000, 'words')
  return usual === null ? words : `${words}, usual ${format.duration(Math.max(1, Math.round(usual)) * 60_000, 'words')}`
}

function markState({ stuck }: WorkRow, group: keyof WorkGroups): ChangeState {
  if (group === 'done') return 'shipped'
  if (stuck) return 'stuck'
  if (group === 'atWork') return 'working'
  return group === 'canStart' ? 'ready' : 'blocked'
}

const stationWords = ({ station }: WorkRow['one']): string => {
  if (station === 'closed') return 'Dropped'
  return station === 'set_aside' ? 'Set aside' : STATION_NAMES[station]
}

function detailOf({ one }: WorkRow, group: keyof WorkGroups): string | null {
  if (group === 'atWork') return one.question ?? one.say?.words ?? one.cause
  return group === 'done' ? one.result : causeWords(one)
}

function rowOf(row: WorkRow, group: keyof WorkGroups, now: number): RowListItem {
  const { one, agent, stuck } = row
  const issue = one.ref.issue === null ? null : Number(one.ref.issue.replace('issue_', ''))
  const atWork = group === 'atWork'
  const since = atWork ? (agent?.since ?? one.since) : null
  const here = since === null ? null : Math.max(0, Math.round((now - Date.parse(since)) / 60_000))
  // at building the median is no figure for a whole stay (`lib/stay.ts`): the time stands alone
  const usual = one.station === 'building' ? null : (agent?.usualMinutes ?? one.usualMinutes)
  const station = stationWords(one)
  const said = detailOf(row, group)
  // a narrow row writes the place behind the detail: the station's own word is not said twice
  const detail = said === station ? null : said
  const item = {
    key: one.ref.issue ?? `${one.ref.plan}:${one.ref.key}`,
    label: one.ref.short,
    sign: signOf(stuck ? 'Stuck' : station, markState(row, group)),
    ...(detail === null ? {} : { detail }),
    ...(atWork ? { place: one.group === 'asks' ? 'Asks you' : station } : {}),
    ...(here === null ? {} : { value: timeWords(here, usual) }),
    ...(stuck ? { tone: 'warn' as const } : {}),
  }
  if (issue === null) return item
  return {
    ...item,
    change: changeId(issue),
    href: navTarget(linkOptions({ to: '/issues/$id', params: { id: String(issue) } })),
  }
}

const GROUPS = [
  { key: 'atWork', label: STATE_LABELS.atWork, fold: 'open' },
  { key: 'canStart', label: STATE_LABELS.canStart, fold: 'open' },
  { key: 'cannotStart', label: 'Cannot start yet', fold: 'open' },
  { key: 'done', label: 'Done', fold: 'closed' },
] as const

function Changes({ groups }: { groups: WorkGroups }) {
  const now = useNow(60_000)
  const drawn = GROUPS.flatMap(({ key, label, fold }): RowListGroup[] =>
    groups[key].length === 0 ? [] : [{ key, label, fold, items: groups[key].map((row) => rowOf(row, key, now)) }],
  )
  return drawn.length === 0 ? (
    <p className="text-sm text-muted-foreground">No change is ordered yet.</p>
  ) : (
    <RowList size={48} label="Changes of this chat" groups={drawn} />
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
 * The Work side of a chat: what runs on which model, its changes by where they stand, what was decided for him and the
 * day they make. `order` is the plan's own page of the side, in place of the list.
 */
export function WorkTab({
  groups,
  agentsFailed,
  run,
  view,
  onView,
  order,
  day,
  onDifferently,
}: {
  groups: WorkGroups
  /** why the agents at work could not be read, so no row says stuck by its agent */
  agentsFailed: { message: string; retry: () => void } | null
  /** which model the agents run on; null: none says */
  run: string | null
  view: WorkView
  onView: (view: WorkView) => void
  /** the plan's steps in order; null: the chat holds no plan */
  order: ReactNode | null
  day: readonly DaySpan[]
  onDifferently: (row: DecidedRow) => void
}) {
  const shown = order === null ? 'list' : view
  const decided = decidedOf(Object.values(groups).flatMap((rows: WorkRow[]) => rows.map((row) => row.one)))
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="work-tab" data-shot="work-tab">
      {run !== null || order !== null ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground" data-testid="work-run">
            {run}
          </p>
          {order === null ? null : (
            <ControlHome home="view-mode">
              <Segmented
                size="sm"
                aria-label="How work is shown"
                value={shown}
                onValueChange={onView}
                options={[
                  { value: 'list', label: 'List' },
                  { value: 'order', label: 'Order' },
                ]}
              />
            </ControlHome>
          )}
        </div>
      ) : null}
      {shown === 'order' ? (
        order
      ) : (
        <>
          {agentsFailed ? <QueryState label="the agents at work" phase={{ tag: 'error', ...agentsFailed }} /> : null}
          <Changes groups={groups} />
          <Decided rows={decided} onDifferently={onDifferently} />
          <DayChart spans={day} />
        </>
      )}
    </div>
  )
}
