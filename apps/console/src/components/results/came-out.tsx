import type { ShippedLine, ShippedModel, ShipSplitModel } from '@software-factory/contract'
import { ArrowsOutLineHorizontalIcon, CaretRightIcon } from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, linkOptions } from '@tanstack/react-router'
import { useControl, useNow } from 'basalt-ui'
import { BarList, RowList, type RowListProps } from 'basalt-ui/cards'
import { Bars, ChartCard } from 'basalt-ui/charts'
import { filters, filter } from 'basalt-ui/controls'
import { Section } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { Button, buttonVariants } from 'basalt-ui/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { Decisions } from '@/components/impact/decisions'
import { HelpersSection } from '@/components/impact/helpers'
import { Insights } from '@/components/impact/insights'
import { WentSection } from '@/components/impact/went'
import { SERIES } from '@/components/kit/series'
import { HeadPart, Part } from '@/components/overview/part'
import { RoomHead } from '@/components/overview/rooms'
import { EmptyState, Page } from '@/components/page'
import { SeenBar } from '@/components/results/seen-bar'
import { LookSection } from '@/components/yours/look-at'
import tokens from '@/basalt.tokens'
import { shippedFilters } from '@/lib/filters'
import { format } from '@/lib/format'
import { count, SEEN_PART_WORDS, SEEN_PARTS } from '@/lib/impact'
import { hhmm } from '@/lib/sealed'
import { ROOMS } from '@/lib/rooms'
import {
  daysOf,
  listOf,
  RESULT_WINDOWS,
  type ResultWindow,
  ROWS_TITLE,
  SEEN_WORDS,
  type SeenFilter,
  type ShippedSearch,
  stretchOf,
  WINDOW_PHRASE,
} from '@/lib/shipped'
import { shipWentQuery } from '@/queries/impact'
import {
  useCameOutReading,
  useChatProducts,
  useDecisionsReading,
  useHelpersReading,
  useInsightsReading,
  useNotUseful,
  useWentReading,
} from '@/queries/now'

const [, , , , , , , ROOM] = ROOMS

type Row = NonNullable<RowListProps['items']>[number]

const COLORS = [
  tokens.series.console.s1,
  tokens.series.console.s2,
  tokens.series.console.s3,
  tokens.series.console.s4,
  tokens.series.console.s5,
]
/** The days a window of more than one day draws. */
const WINDOW_DAYS: Partial<Record<ResultWindow, number>> = { '7d': 7, '14d': 14 }
const WINDOW_LABELS: Record<ResultWindow, string> = { '24h': 'Day', '7d': '7 days', '14d': '14 days', '30d': '30 days' }
const FROM_DAYS = 7
/** The rows a list opens with: what a screen or two holds; "Show more" gives the rest. */
const FIRST_ROWS = 30

const dayAndTime = (at: string) => `${format.date(new Date(at), 'day', { weekday: 'short' })}, ${hhmm(new Date(at))}`

/** One change of the rows: its title, which opens it in the panel, with why it is worth a second look. */
function rowOf(line: ShippedLine, dropped: boolean, who: string): Row {
  const number = line.issue.replace('issue_', '')
  const detail = dropped
    ? line.line
    : line.members
      ? `${line.members.length} changes`
      : line.tried === 'live'
        ? ''
        : 'not checked live yet'
  return {
    key: line.issue,
    label: line.title,
    ...(detail ? { detail } : {}),
    place: line.product,
    seat: who,
    value: hhmm(new Date(line.at)),
    href: navTarget(linkOptions({ to: '/issues/$id', params: { id: number } })),
  }
}

/** The rows by day; the column of who can see a change is filled only where it says something the filter does not. */
function Rows({
  lines,
  seenBy,
  label,
  first,
}: {
  lines: readonly ShippedLine[]
  seenBy: SeenFilter | ''
  label: string
  /** draw only this many rows; a day's head still counts all of its own */
  first: number
}) {
  const now = useNow(60_000)
  const who = (line: ShippedLine): string => {
    const word = line.seenBy ?? 'notSaid'
    if (seenBy === 'dropped' || seenBy === word) return ''
    return seenBy === 'person' && word === 'him' ? '' : SEEN_PART_WORDS[word]
  }
  const drawn = new Set(lines.slice(0, first).map((line) => line.issue))
  const groups = daysOf(lines, now, (at) => format.date(at, 'day', { weekday: 'short' })).flatMap((day) => {
    const shown = day.lines.filter((line) => drawn.has(line.issue))
    return shown.length === 0
      ? []
      : [
          {
            key: day.key,
            label: day.label,
            count: day.lines.length,
            items: shown.map((line) => rowOf(line, seenBy === 'dropped', who(line))),
          },
        ]
  })
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {lines.slice(0, first).some((line) => who(line) !== '') ? (
        // the column's head, over the 104 px the list keeps for it
        <p aria-hidden className="hidden justify-end pr-24 text-xs text-muted-foreground @regular:flex">
          <span className="w-26">seen by</span>
        </p>
      ) : null}
      <RowList size={32} label={label} groups={groups} />
    </div>
  )
}

/** Who can see it over the days of a longer window, one stacked bar a day. */
function SeenDays({ split, days }: { split: ShipSplitModel; days: number }) {
  const data = split.days.slice(-days).map((day) => ({
    day,
    counts: Object.fromEntries(
      SEEN_PARTS.map((part) => [
        part,
        split.projects.reduce(
          (sum, project) => sum + (project.days.find((one) => one.day === day)?.seen[part] ?? 0),
          0,
        ),
      ]),
    ),
  }))
  return (
    <ChartCard
      title="Changes a day"
      height="tall"
      chart={(box) => (
        <Bars
          label="Who can see the changes of each day"
          height={box.height}
          data={data}
          x={{ value: (row) => format.date(new Date(row.day), 'day', { timeZone: 'UTC' }) }}
          y={{ format: (value: number) => count(value) }}
          series={SEEN_PARTS.map((part, at) => ({
            mark: 'bar' as const,
            key: part,
            label: SEEN_PART_WORDS[part],
            color: COLORS[at] ?? SERIES.idle,
            y: (row: (typeof data)[number]) => row.counts[part] ?? 0,
          }))}
        />
      )}
    />
  )
}

/** What the changes of the last seven days were asked by: a plan, the owner or another agent. */
function CameFrom({ split }: { split: ShipSplitModel }) {
  const days = new Set(split.days.slice(-FROM_DAYS))
  const sums = { Plans: 0, 'Other agents': 0, You: 0 }
  for (const project of split.projects)
    for (const day of project.days) {
      if (!days.has(day.day)) continue
      sums.Plans += day.planned
      sums.You += day.upkeep.you
      sums['Other agents'] += Object.entries(day.upkeep).reduce((sum, [kind, n]) => sum + (kind === 'you' ? 0 : n), 0)
    }
  return (
    <BarList
      title="Where it came from"
      subtitle={`Changes in ${FROM_DAYS} days`}
      format={count}
      items={Object.entries(sums).map(([label, value]) => ({ label, value }))}
    />
  )
}

/** Read once the fold is open: the shares of the week come from a read of their own. */
function Went() {
  const [by] = useControl(shippedFilters.field.by)
  const went = useWentReading(by)
  return (
    <Part name="went" reading={went} height={320}>
      {(value) => <WentSection went={value} by={shippedFilters.field.by} />}
    </Part>
  )
}

/** What the factory's own loops filed and moved; read once the fold is open. */
function Helped() {
  const helpers = useHelpersReading()
  return (
    <Part name="helpers" reading={helpers} height={80}>
      {(value) => <HelpersSection helpers={value} />}
    </Part>
  )
}

/** Beside the rows of the whole factory: what is worth an act, what came of his decisions and where it came from. */
function Side({ split }: { split: { data: ShipSplitModel | undefined; isError: boolean } }) {
  const insights = useInsightsReading()
  const decisions = useDecisionsReading()
  const products = useChatProducts()
  const notUseful = useNotUseful()
  return (
    <div className="flex min-w-0 flex-col gap-8">
      <Part name="insights" reading={insights} height={160}>
        {(cards, { old }) => (
          <Insights cards={cards} products={products} old={old} busy={notUseful.busy} dismiss={notUseful.dismiss} />
        )}
      </Part>
      <Part name="decisions" reading={decisions} height={240}>
        {(value) => <Decisions lines={value.lines} noFigure={value.noFigure} />}
      </Part>
      {split.data ? (
        <CameFrom split={split.data} />
      ) : split.isError ? (
        <EmptyState tier="line" cause="Not read." />
      ) : null}
      <Collapsible>
        <CollapsibleTrigger variant="row">Where the work went, four weeks</CollapsibleTrigger>
        <CollapsibleContent>
          <Went />
        </CollapsibleContent>
      </Collapsible>
      <Collapsible>
        <CollapsibleTrigger variant="row">What the helpers moved</CollapsibleTrigger>
        <CollapsibleContent>
          <Helped />
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

/** "You or others can see 93 of 420 changes", or how many a product or a stretch of the clock shipped. */
const headSentence = (model: ShippedModel, narrowed: boolean, product: string): string => {
  const changes = `${count(model.total)} ${model.total === 1 ? 'change' : 'changes'}`
  if (narrowed) return `${product || 'The factory'} shipped ${changes}`
  return `You or others can see ${count(model.counts.others + model.counts.him)} of ${changes}`
}

/**
 * "What came out" (`docs/design/results.md`): who can see it as one bar, what is new to look at, then the changes a person
 * can see by day, with what is worth an act beside them. A product, a stretch or a search lists every change.
 */
export function CameOutPage() {
  const [window] = useControl(shippedFilters.field.window)
  const [from] = useControl(shippedFilters.field.from)
  const [to] = useControl(shippedFilters.field.to)
  const [product] = useControl(shippedFilters.field.product)
  const [seenBy] = useControl(shippedFilters.field.seenBy)
  const [opened, setOpened] = useState('')
  const [q] = useControl(shippedFilters.field.q)
  const ask = { window, from, to, product, seenBy, q }
  const { feed, reading, note } = useCameOutReading(ask)
  const split = useQuery(shipWentQuery)
  const stretch = stretchOf(ask)
  const asked: ResultWindow = RESULT_WINDOWS.find((one) => one === window) ?? '24h'
  const first = feed.data?.pages[0]
  const names = [...new Set([...(first?.products ?? []), ...(product ? [product] : [])])]
  const everyChange = Boolean(product) || Boolean(q) || stretchOf(ask) !== null
  const controls = filters([
    filter(shippedFilters.field.product, 'Product', {
      options: [{ value: '', label: 'All' }, ...names.map((name) => ({ value: name, label: name }))],
    }),
    filter(shippedFilters.field.seenBy, 'Seen by', {
      options: [
        // unpicked lists what a person can see, or every change once a product, a stretch or a search narrows
        {
          value: seenBy === 'person' && !everyChange ? ('person' as const) : ('' as const),
          label: everyChange ? 'All' : SEEN_WORDS.person,
        },
        ...(Object.keys(SEEN_WORDS) as SeenFilter[])
          .filter((value) => everyChange || value !== 'person')
          .filter((value) => !everyChange || value !== 'all')
          .map((value) => ({ value, label: SEEN_WORDS[value] })),
      ],
    }),
    // a stretch of the clock stands over the window, so the window is no choice then
    ...(stretch
      ? []
      : [
          filter(shippedFilters.field.window, 'Window', {
            as: 'segmented',
            options: RESULT_WINDOWS.filter((one) => one !== '30d' || window === '30d').map((value) => ({
              value,
              label: WINDOW_LABELS[value],
            })),
          }),
        ]),
  ])

  const phrase = stretch
    ? `From ${dayAndTime(stretch.from)}${stretch.to ? ` to ${dayAndTime(stretch.to)}` : ''}`
    : WINDOW_PHRASE[asked].replace('in the ', 'The ')
  const narrowed = Boolean(product) || stretch !== null
  const free = !narrowed && (!seenBy || seenBy === 'person') && !q
  const listed: SeenFilter = seenBy || (everyChange ? 'all' : 'person')
  const title = ROWS_TITLE[listed]
  const search: ShippedSearch = {
    window: asked,
    ...(product ? { product } : {}),
    ...(q ? { q } : {}),
    ...(stretch ? { from: stretch.from, ...(stretch.to ? { to: stretch.to } : {}) } : {}),
  }
  const lines = feed.data?.pages.flatMap((page) => page.lines) ?? []
  const days = stretch || product ? undefined : WINDOW_DAYS[asked]
  // a list opened in full stays open until it is another list
  const rowsKey = JSON.stringify({ ...search, seenBy })
  const cut = opened !== rowsKey && lines.length > FIRST_ROWS

  return (
    <Page>
      <RoomHead
        here={ROOM}
        reading={reading}
        controls={controls}
        search={{ state: shippedFilters.field.q, label: 'Search what came out' }}
        {...(note && !first ? { note } : {})}
        answer={
          <HeadPart reading={reading} testId="shipped-total">
            {(model) => ({
              sentence: headSentence(model, narrowed, product),
              facts: [
                first ? note : null,
                phrase,
                model.unchecked ? `${count(model.unchecked)} not checked on the running product yet` : null,
                model.otherWork > 0 ? `${count(model.otherWork)} of them in work repos` : null,
              ],
              // one link, one step of history: Back returns to the stretch
              actions: stretch
                ? [
                    {
                      id: 'whole',
                      label: 'Show the whole window',
                      icon: ArrowsOutLineHorizontalIcon,
                      href: navTarget(
                        listOf({
                          window: asked,
                          ...(product ? { product } : {}),
                          ...(seenBy ? { seenBy } : {}),
                          ...(q ? { q } : {}),
                        }),
                      ),
                    },
                  ]
                : undefined,
            })}
          </HeadPart>
        }
      >
        <div className="@container flex min-w-0 flex-col gap-8">
          <Part name="seen" reading={reading} height={64} stamp={false}>
            {(model) => (
              <Section
                title="Who can see it"
                end={
                  model.dropped > 0 ? (
                    <Link
                      // the last day's are on Work, each with its reason, when a lead worked on every one
                      {...(asked === '24h' && !stretch && !product && model.droppedUnled === 0
                        ? linkOptions({ to: '/work/ended' })
                        : listOf({ ...search, seenBy: seenBy === 'dropped' ? '' : 'dropped' }))}
                      className={buttonVariants({ variant: 'ghost', size: 'sm' })}
                    >
                      {count(model.dropped)} dropped
                      <CaretRightIcon aria-hidden />
                    </Link>
                  ) : undefined
                }
              >
                {days && split.data ? (
                  <SeenDays split={split.data} days={days} />
                ) : (
                  <SeenBar counts={model.counts} open={seenBy} search={search} />
                )}
              </Section>
            )}
          </Part>
          {free ? <LookSection /> : null}
          <div className={free ? 'grid min-w-0 items-start gap-8 @wide:grid-cols-3' : 'min-w-0'}>
            <div className={free ? 'min-w-0 @wide:col-span-2' : 'min-w-0'}>
              <Part name="rows" reading={reading} height={320} stamp={false}>
                {(model) => (
                  <Section title={title}>
                    {lines.length === 0 ? (
                      <EmptyState
                        tier="line"
                        cause={
                          model.total === 0
                            ? 'Nothing shipped in this time. Widen the window.'
                            : 'No change matches. Clear a filter to see more.'
                        }
                      />
                    ) : (
                      <Rows lines={lines} seenBy={listed} label={title} first={cut ? FIRST_ROWS : lines.length} />
                    )}
                    {cut || feed.hasNextPage ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={feed.isFetchingNextPage}
                        onClick={() => (cut ? setOpened(rowsKey) : void feed.fetchNextPage())}
                      >
                        Show more
                      </Button>
                    ) : null}
                  </Section>
                )}
              </Part>
            </div>
            {free ? <Side split={split} /> : null}
          </div>
        </div>
      </RoomHead>
    </Page>
  )
}
