import { Loading } from '@/components/loading'
import { Link, linkOptions } from '@tanstack/react-router'
import { useControl, useNow } from 'basalt-ui'
import { RowList, type RowListItem, type RowListGroup } from 'basalt-ui/cards'
import { Lines } from 'basalt-ui/charts'
import { cn } from 'basalt-ui/core/cn'
import { EmptyState, Section, usePhone } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { useDataTable, useTableViews } from 'basalt-ui/table'
import { Meter } from 'basalt-ui/ui/meter'
import { type ReactNode, useState } from 'react'
import { WorkChain } from '@/components/chain/view'
import { useHours } from '@/components/overview/hours'
import { ReadAt } from '@/components/overview/part'
import { Answer, Page, PageHead } from '@/components/page'
import { usePeekedIssue } from '@/components/peek/use-peeked'
import { viewTabs } from '@/components/views'
import { SIGNS } from '@/components/work/marks'
import type { ChainFilters } from '@/lib/chain'
import { useRoomSize } from '@/lib/pane'
import { useWidth } from '@/lib/width'
import { useScreenReading } from '@/lib/screen-reading'
import { AT_WORK_STATIONS, NOW_WORDS, type ProductModel, STATE_LABELS } from '@software-factory/contract'
import { productTabs } from '@/components/product/product-tabs'
import { useViewHead } from '@/components/product/view-head'
import { PageBox } from '@/components/talk/page-box'
import { listOf } from '@/lib/shipped'
import { drawerLink, pageLink } from '@/components/yours/link'
import { SERIES } from '@/components/kit/series'
import {
  cannotGroups,
  chainPicks,
  type Known,
  type Reads,
  type CannotGroup,
  STATION_LABELS,
  STATIONS,
  type Station,
  type WorkItem,
  workSentence,
} from '@/lib/work-list'
import { workListColumns, workListControls } from '@/lib/work-list-table'
import { useScreen, useScreenNote } from '@/lib/screen'
import { workRows } from '@/lib/work'
import { type PartRead, useWhy, useWorkList } from '@/queries/now'
import { useProductOf } from '@/queries/products'
import { useChain, useFlow } from '@/queries/work'

/** The list's width from which a row holds its agent beside its title. */
const SEAT_FROM_PX = 900

/** A link in running text, 44 px for a thumb. */
const TEXT_LINK =
  'inline-flex min-h-6 items-center rounded-sm underline underline-offset-4 focus-ring pointer-coarse:min-h-11 pointer-coarse:min-w-11'

/** A run of rows longer than this starts folded, so the causes stay on one screen. */
const RUN_OPEN = 6
const PLACE_CAUSES: ReadonlySet<string> = new Set(['agents_at_once', 'room'])
/** The stations of the list, in its order; what cannot start yet stands beside it. */
const LIST = STATIONS.filter((station) => station !== 'cannot')

/** The head a row stands under. */
const placeOf = (item: WorkItem): Station => (item.stuck ? 'stuck' : item.asks ? 'asks' : item.station)

type MatterLink = (id: string) => ReturnType<typeof pageLink> | ReturnType<typeof drawerLink>

/** A matter opens over the page; a phone has no room for that and goes to its own page. */
function useRowOf(placed = true): (item: WorkItem, side: boolean) => RowListItem {
  const phone = usePhone()
  return (item, side) => rowOf(item, side, (id) => (phone ? pageLink(id) : drawerLink(id)), placed)
}

/** `side`: a row of the narrow column, which holds no sentence and no seat. */
function rowOf(item: WorkItem, side: boolean, matterLink: MatterLink, placed: boolean): RowListItem {
  const { number, matter, here, usual } = item
  const stuck = item.stuck === true
  const station = placeOf(item)
  return {
    key: item.id,
    label: item.title,
    ...(placed ? { place: item.product } : {}),
    ...(item.detail === '' || side ? {} : { detail: item.detail }),
    ...(item.seat === '' || side ? {} : { seat: item.seat }),
    ...(item.value === '' ? {} : { value: item.value }),
    sign: {
      icon: SIGNS[station],
      label: STATION_LABELS[station],
      ...(stuck ? { tone: 'warn' as const } : item.asks ? { tone: 'info' as const } : {}),
    },
    ...(number === null ? {} : { change: String(number) }),
    // a change's row leads to its change, whose panel says what it asks; only a matter of no change leads to itself
    href: navTarget(
      number === null
        ? matterLink(matter as string)
        : linkOptions({ to: '/issues/$id', params: { id: String(number) } }),
    ),
    ...(here === null || usual === null
      ? {}
      : {
          chart: () => (
            <Meter
              bare
              value={here}
              max={Math.max(here, usual * 2)}
              target={usual}
              tone={stuck ? 'warn' : 'neutral'}
              sentence={`${Math.round(here)} min here, usually ${Math.round(usual)}`}
            />
          ),
        }),
  }
}

/** A part says when it was read once it is old, and that it was not read once it failed. */
function Part({
  name,
  read,
  hidden,
  className,
  children,
}: {
  name: string
  read: PartRead
  className?: string
  hidden: boolean
  children: ReactNode
}) {
  if (hidden) return null
  if (read.state === 'loading')
    return (
      <div aria-busy="true" className={cn('min-w-0', className)}>
        <Loading height={240} />
      </div>
    )
  if (read.state === 'failed')
    return (
      <p data-part={name} data-reading="failed" className="text-muted-foreground">
        – <span className="text-xs">not read</span>
      </p>
    )
  const old = read.state === 'old'
  return (
    <div
      data-part={name}
      data-reading={read.state}
      className={cn('flex min-w-0 flex-col gap-4', old && 'text-muted-foreground', className)}
    >
      {old && read.readAt ? <ReadAt at={read.readAt} /> : null}
      {children}
    </div>
  )
}

function Cause({ group, open, placed }: { group: CannotGroup; open: string | null; placed: boolean }) {
  const rowFor = useRowOf(placed)
  const items = (rows: readonly WorkItem[]) => rows.map((item) => rowFor(item, true))
  const groups: RowListGroup[] = group.runs.map((run) => ({
    key: run.key,
    label: run.label ?? 'Others',
    fold: run.items.length > RUN_OPEN ? 'closed' : 'open',
    items: items(run.items),
  }))
  return (
    <div data-testid="queue-group" data-kind={group.cause} className="flex min-w-0 flex-col gap-1">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-sm font-semibold">{group.label}</span>
        <span className="text-sm text-muted-foreground tabular-nums">{group.count}</span>
        {PLACE_CAUSES.has(group.cause) ? (
          <Link to="/limits" className={`${TEXT_LINK} text-xs`}>
            Why this limit
          </Link>
        ) : null}
      </p>
      {group.runs.some((run) => run.label !== null) ? (
        <RowList size={32} label={group.label} groups={groups} active={open} />
      ) : (
        <RowList size={32} label={group.label} items={items(group.runs.flatMap((run) => run.items))} active={open} />
      )}
    </div>
  )
}

/** The queue of the last day in steps: a count, never a curve. */
function QueueSteps({ series }: { series: { at: Date; queued: number }[] }) {
  if (series.length < 2) return null
  return (
    <Lines
      label="Queued in the last day, each hour's mean"
      data={series}
      x={{ value: (point) => point.at }}
      series={[
        {
          mark: 'line',
          key: 'queued',
          label: STATE_LABELS.queued,
          legend: false,
          color: SERIES.quiet,
          curve: 'stepAfter',
          area: 'fade',
          y: (point) => Math.round(point.queued),
        },
      ]}
      naming="legend"
      y={{ domain: { floor: 0 } }}
      height={120}
    />
  )
}

/**
 * The chain of the changes the filters keep. A plan row is no change and has a repo alone, so it stays only while the
 * product is all that narrows.
 */
function Chain({
  items,
  filtered,
  reads,
  retry,
}: {
  items: readonly WorkItem[]
  filtered: boolean
  reads: Reads
  retry: () => void
}) {
  const chain = useChain()
  const screen = useScreen(chain)
  const note = useScreenNote(screen, chain.error)
  const flow = useFlow()
  const [state] = useControl(workListControls.field.table)
  const now = useNow(30_000)
  const states = new Map((flow.data ? workRows(flow.data, now, true) : []).map((row) => [row.id, row.state]))
  const products = state.request.filters.find((one) => one.id === 'product')?.values ?? []
  const productOf = useProductOf()
  const productsOnly = state.request.q === '' && state.request.filters.every((one) => one.id === 'product')
  const ids = new Set(items.map((item) => (item.number === null ? item.id : `issue_${item.number}`)))
  const filters: ChainFilters = filtered ? { own: chainPicks({ ids, productsOnly, products, productOf }) } : {}
  // a filter picks its changes from the list's reads: until they answer, the drawing has nothing to say
  const failed =
    screen === 'failed'
      ? { message: note ?? '', retry: () => void chain.refetch() }
      : filtered && reads.state === 'failed'
        ? { message: reads.message, retry }
        : undefined
  return (
    <WorkChain
      data={filtered && reads.state !== 'answered' ? undefined : chain.data}
      filters={filters}
      states={states}
      failed={failed}
    />
  )
}

/** Who is at it and what can start: the line under the head's sentence; null until both are read. */
function atWorkWords({ items, counts }: ReturnType<typeof useWorkList>, known: Known): string | null {
  if (!known.agents || counts === null) return null
  const agents = items.filter((item) => (AT_WORK_STATIONS as readonly string[]).includes(item.station)).length
  return `${agents} ${NOW_WORDS.atWork.word}, ${counts.canStart} ${NOW_WORDS.canStart.word}`
}

/** The head's line for one product: the same two figures, counted over its own changes. */
function productFacts(items: readonly WorkItem[], known: Known): string | null {
  if (!known.agents || !known.queue) return null
  const agents = items.filter((item) => (AT_WORK_STATIONS as readonly string[]).includes(item.station)).length
  // with no agent at work the sentence above says both figures already
  if (agents === 0) return null
  const ready = items.filter((item) => item.station === 'can_start').length
  return `${agents} ${NOW_WORDS.atWork.word}, ${ready} ${NOW_WORDS.canStart.word}`
}

/**
 * Work as one list in the order of its stations, with what cannot start yet beside it (`docs/design/work.md`). The
 * filters, the search and the saved views are a table's, which draws nothing: the rows are `RowList`'s.
 */
export function WorkList({ view = 'list', product }: { view?: 'list' | 'chain'; product?: ProductModel }) {
  const all = useWorkList()
  // a product's Work tab is the same list over its changes alone: the factory's own queue figures say nothing of it
  const read = product
    ? {
        ...all,
        items: all.items.filter((item) => item.product === product.name),
        counts: null,
        queuedSeries: [],
        shipped: product.counts.shipped,
      }
    : all
  useScreenReading(read.queue)
  const [hours] = useHours()
  const bar = useViewHead(product, 'Work')
  const tabs = product
    ? productTabs(product.key, 'work')
    : viewTabs(view === 'list' ? '/work' : '/work/chain', hours ? { ...hours } : undefined)
  const why = useWhy()
  const [state] = useControl(workListControls.field.table)
  const size = useRoomSize()
  // one product's rows say no product
  const rowFor = useRowOf(!product)
  const [listBox, setListBox] = useState<HTMLDivElement | null>(null)
  // who is at it leaves the rows of a narrower list, as drawn at 1280: the titles need the room, the panel has it
  const seats = useWidth(listBox) >= SEAT_FROM_PX
  useNow(30_000)
  const peeked = usePeekedIssue()
  const open = peeked ? `issue_${peeked}` : null
  const table = useDataTable({
    id: 'work',
    label: 'Work',
    columns: product ? workListColumns.filter((column) => column.id !== 'product') : workListColumns,
    data: read.items,
    getRowId: (item) => item.id,
    mode: { kind: 'client' },
    state: workListControls.field.table,
  })
  const views = useTableViews(table)
  const matched = table.table.matched
  const filtered = state.request.filters.length > 0 || state.request.q !== ''
  const stations = state.request.filters.find((one) => one.id === 'station')?.values ?? []
  // what closed is listed only when asked for
  const rows = stations.includes('closed') ? matched : matched.filter((item) => item.station !== 'closed')
  const byStation = Map.groupBy(rows, placeOf)
  const groups = LIST.flatMap((station: Station): RowListGroup[] => {
    const items = byStation.get(station)
    if (!items) return []
    const folded = (station === 'aside' || station === 'closed') && !filtered
    return [
      {
        key: station,
        label: STATION_LABELS[station],
        fold: folded ? 'closed' : 'open',
        items: items.map((item) => rowFor(seats ? item : { ...item, seat: '' }, false)),
      },
    ]
  })
  const causes = cannotGroups(rows)
  const cannot = causes.reduce((sum, group) => sum + group.count, 0)
  // a filter that leaves one side empty gives its width away
  const answered = (part: PartRead) => part.state === 'live' || part.state === 'old'
  const known: Known = { agents: answered(read.agents), queue: answered(read.queue) && !read.unread }
  const listShown = !filtered || groups.length > 0 || read.reads.state !== 'answered'
  const sideShown = !filtered || cannot > 0 || !known.queue
  const wide = size === 'expanded' && listShown && sideShown
  const before = read.queuedSeries[0]?.queued
  const counts = read.counts
  return (
    <Page>
      <PageHead
        {...bar}
        tools={{
          tabs,
          search: views.search,
          controls: views.controls,
        }}
      >
        {/* the factory's own sentence says who is at work and why no more start; ours stands in until it has one */}
        <Answer
          loading={read.agents.state === 'loading' && !read.agents.note}
          sentence={workSentence(read.items, known)}
          kept={known.agents}
          facts={[
            read.agents.note,
            read.queue.note,
            product ? productFacts(read.items, known) : (why ?? atWorkWords(read, known)),
            ...read.missing,
          ]}
          testId="work-answer"
        />
      </PageHead>
      <div className="flex min-w-0 flex-col gap-4">
        {views.tabs?.render()}
        {views.chips}
        {view === 'chain' ? (
          <Chain items={rows} filtered={filtered} reads={read.reads} retry={read.retry} />
        ) : (
          <>
            {filtered && read.reads.state === 'answered' && groups.length === 0 && cannot === 0 ? (
              <EmptyState tier="line" cause="No change matches these filters." />
            ) : null}
            <div className={cn('grid min-w-0 grid-cols-1 items-start gap-8', wide && 'grid-cols-3')}>
              <Part name="work" read={read.agents} hidden={!listShown} {...(wide ? { className: 'col-span-2' } : {})}>
                <div ref={setListBox}>
                  {groups.length > 0 ? <RowList size={32} label="Changes" groups={groups} active={open} /> : null}
                </div>
                {/* by station, not by head: one that asks him still can start */}
                {!filtered && !rows.some((item) => item.station === 'can_start') && counts !== null ? (
                  <EmptyState tier="line" cause="Nothing can start now." />
                ) : null}
                {!filtered && read.shipped !== null ? (
                  <p className="flex flex-wrap items-baseline gap-2 text-sm">
                    <span className="font-semibold">Shipped</span>
                    <span className="tabular-nums">{read.shipped} in 24 hours</span>
                    <Link
                      {...(product ? listOf({ window: '24h', product: product.name }) : { to: '/results' as const })}
                      className={TEXT_LINK}
                    >
                      Results
                    </Link>
                  </p>
                ) : null}
              </Part>
              <Part name="queued" read={read.queue} hidden={!sideShown}>
                {read.unread ? (
                  <div data-testid="queue-unread">
                    <EmptyState
                      tier="line"
                      cause="Nothing to show since the restart. The list returns when the factory looks again."
                    />
                  </div>
                ) : (
                  <Section
                    title={
                      filtered || counts === null
                        ? 'Cannot start yet'
                        : `${STATE_LABELS.queued} ${counts.queued}, ${counts.cannotYet} cannot start yet`
                    }
                    {...(!filtered && before !== undefined ? { summary: `${Math.round(before)} a day ago` } : {})}
                  >
                    <div className="flex min-w-0 flex-col gap-4">
                      {filtered ? null : <QueueSteps series={read.queuedSeries} />}
                      {causes.length === 0 ? (
                        <EmptyState tier="line" cause="Nothing waits to start." />
                      ) : (
                        causes.map((group) => <Cause key={group.cause} group={group} open={open} placed={!product} />)
                      )}
                    </div>
                  </Section>
                )}
              </Part>
            </div>
          </>
        )}
        {views.panel}
      </div>
      {product ? <PageBox hint="Say what should happen next" about={product.name} of={product.name} /> : null}
    </Page>
  )
}
