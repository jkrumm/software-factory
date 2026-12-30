import { Loading } from '@/components/loading'
import { Link, linkOptions } from '@tanstack/react-router'
import { useControl, useNow } from 'basalt-ui'
import { RowList, type RowListItem, type RowListGroup } from 'basalt-ui/cards'
import { cn } from 'basalt-ui/core/cn'
import { EmptyState, Section } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { useDataTable, useTableViews } from 'basalt-ui/table'
import { Meter } from 'basalt-ui/ui/meter'
import type { ReactNode } from 'react'
import { WorkChain } from '@/components/chain/view'
import { useHours } from '@/components/overview/hours'
import { ReadAt } from '@/components/overview/part'
import { Answer, Page, PageHead } from '@/components/page'
import { usePeekedIssue } from '@/components/peek/use-peeked'
import { viewTabs } from '@/components/views'
import { SIGNS } from '@/components/work/marks'
import type { ChainFilters } from '@/lib/chain'
import { useRoomSize } from '@/lib/pane'
import { useScreenReading } from '@/lib/screen-reading'
import { AT_WORK_STATIONS, NOW_WORDS, type ProductModel, STATE_LABELS } from '@software-factory/contract'
import { productTabs } from '@/components/product/product-tabs'
import { useViewHead } from '@/components/product/view-head'
import { PageBox } from '@/components/talk/page-box'
import { listOf } from '@/lib/shipped'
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

/** A link in running text, 44 px for a thumb. */
const TEXT_LINK =
  'inline-flex min-h-6 items-center rounded-sm underline underline-offset-4 focus-ring pointer-coarse:min-h-11 pointer-coarse:min-w-11'

/** A run of rows longer than this starts folded, so the causes stay on one screen. */
const RUN_OPEN = 6
/** The causes the Limits page says more about. */
const PLACE_CAUSES: ReadonlySet<string> = new Set([
  'places',
  'subscriptions',
  'starts',
  'load',
  'memory',
  'disk',
  'boot',
  'test_place',
  'finalizing',
])
/** The stations of the list, in its order; what cannot start yet stands beside it, and Asks you is a filter only. */
const LIST = STATIONS.filter((station) => station !== 'cannot' && station !== 'asks')

/** The head a row stands under. */
const placeOf = (item: WorkItem): Station => (item.stuck ? 'stuck' : item.station)

/** `side`: a row of the narrow column, which holds a sentence only where the change asks him. */
function rowOf(item: WorkItem, side: boolean, placed: boolean): RowListItem {
  const { number, here, usual } = item
  const stuck = item.stuck === true
  const station = placeOf(item)
  return {
    key: item.id,
    label: item.title,
    ...(placed ? { place: item.product } : {}),
    ...(item.detail === '' || (side && !item.asks) ? {} : { detail: item.detail }),
    ...(item.value === '' ? {} : { value: item.value }),
    sign: {
      icon: SIGNS[station],
      label: item.asks ? `${STATION_LABELS[station]}, ${NOW_WORDS.asksYou.word}` : STATION_LABELS[station],
      ...(stuck ? { tone: 'warn' as const } : item.asks ? { tone: 'info' as const } : {}),
    },
    change: String(number),
    // the change's panel says what it asks
    href: navTarget(linkOptions({ to: '/issues/$id', params: { id: String(number) } })),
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
  const items = (rows: readonly WorkItem[]) => rows.map((item) => rowOf(item, true, placed))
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
  const ids = new Set(items.map((item) => `issue_${item.number}`))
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
  const rows = matched
  const byStation = Map.groupBy(rows, placeOf)
  const groups = LIST.flatMap((station: Station): RowListGroup[] => {
    const items = byStation.get(station)
    if (!items) return []
    const folded = station === 'aside' && !filtered
    return [
      {
        key: station,
        label: STATION_LABELS[station],
        fold: folded ? 'closed' : 'open',
        // one product's rows say no product
        items: items.map((item) => rowOf(item, false, !product)),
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
                {groups.length > 0 ? <RowList size={32} label="Changes" groups={groups} active={open} /> : null}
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
