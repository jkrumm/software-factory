import { ArrowClockwiseIcon, XSquareIcon } from '@phosphor-icons/react'
import { Link, linkOptions, useNavigate } from '@tanstack/react-router'
import type { EndedRow } from '@software-factory/contract'
import { useControl, useNow } from 'basalt-ui'
import { filter, filters } from 'basalt-ui/controls'
import { useSizeClass } from 'basalt-ui/page'
import { col, DataTable, useDataTable } from 'basalt-ui/table'
import { Button } from 'basalt-ui/ui/button'
import { Answer, Page, PageHead } from '@/components/page'
import { usePeekedIssue } from '@/components/peek/use-peeked'
import { viewTabs } from '@/components/views'
import { SHIPPED_SIGN as Shipped } from '@/components/work/marks'
import { MoreOnScroll } from '@/components/work/more-on-scroll'
import { endedDay, endedDaySummary, endedTime, endedWords, workedWords } from '@/lib/ended'
import { endedFilters } from '@/lib/filters'
import { useEnded, useEndedDays } from '@/queries/ended'

const MINUTE_MS = 60_000

type Row = EndedRow & { day: string }

const changeLink = (row: EndedRow) => linkOptions({ to: '/issues/$id', params: { id: String(row.number) } })

/** Sign, title and, for a dropped change, why. Shipped is the grey square and says no word. */
function TitleCell({ row }: { row: Row }) {
  const dropped = row.outcome === 'dropped'
  return (
    <span className="flex min-w-0 items-center gap-2">
      {dropped ? (
        <XSquareIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      ) : (
        <Shipped className="shrink-0" />
      )}
      <span className="sr-only">{dropped ? 'Dropped: ' : 'Shipped: '}</span>
      <Link {...changeLink(row)} className="min-w-0 truncate rounded-sm focus-ring">
        {row.title}
      </Link>
      {/* the reason takes what the title leaves */}
      {dropped && row.reason ? (
        <span className="min-w-0 flex-1 basis-0 truncate text-muted-foreground">{row.reason}</span>
      ) : null}
    </span>
  )
}

const c = col<Row>()

const columns = [
  c.cell('title', {
    header: 'Agent',
    value: (row) => row.title,
    text: (title) => title,
    render: (_title, row) => <TitleCell row={row} />,
    card: 'title',
    width: 56,
    priority: 1,
  }),
  c.text('product', { header: 'Product', quiet: true, card: 'meta', priority: 2 }),
  c.cell('from', {
    header: 'Plan or chat',
    value: (row) => row.from,
    text: (from) => from,
    render: (from) => <span className="truncate text-muted-foreground">{from}</span>,
    card: 'meta',
    priority: 3,
  }),
  c.cell('workedMs', {
    header: 'Worked',
    value: (row) => row.workedMs,
    text: (ms) => workedWords(ms),
    render: (ms) => <span className="tabular-nums">{workedWords(ms)}</span>,
    align: 'end',
    priority: 2,
  }),
  c.cell('endedAt', {
    header: 'Ended',
    value: (row) => new Date(row.endedAt),
    text: (at) => endedTime(at),
    render: (at) => <span className="tabular-nums">{endedTime(at)}</span>,
    align: 'end',
    card: 'value',
    priority: 1,
  }),
  // the group of a row; never a column of its own
  c.cell('day', {
    header: 'Day',
    value: (row) => row.day,
    text: (day) => day,
    render: (day) => day,
    group: true,
    show: false,
  }),
]

/** The tab Ended of Work: the agents that ended, the last 24 hours in the head, the last 30 days below. */
export function EndedAgents() {
  const [outcome] = useControl(endedFilters.field.outcome)
  const [product] = useControl(endedFilters.field.product)
  const [q] = useControl(endedFilters.field.q)
  const head = useEnded()
  const query = useEndedDays({ outcome, product, q: q.trim() })
  const now = useNow(MINUTE_MS)
  const navigate = useNavigate()
  const narrow = useSizeClass() === 'compact'
  const peeked = usePeekedIssue()
  const lastDay = head.data?.rows
  const failed = lastDay === undefined && head.isError
  const words = lastDay ? endedWords(lastDay, now) : null
  const first = query.data?.pages[0]
  const rows = query.data?.pages.flatMap((page) => page.rows)
  const names = [...new Set([...(first?.products ?? []), ...(product ? [product] : [])])]
  const controls = filters([
    filter(endedFilters.field.outcome, 'Outcome', {
      as: 'segmented',
      options: [
        { value: '', label: 'All' },
        { value: 'shipped', label: 'Shipped' },
        { value: 'dropped', label: first ? `Dropped ${first.dropped}` : 'Dropped' },
      ],
    }),
    filter(endedFilters.field.product, 'Product', {
      options: [{ value: '', label: 'All' }, ...names.map((name) => ({ value: name, label: name }))],
    }),
  ])
  const filtered = Boolean(outcome || product || q.trim())
  const table = useDataTable({
    id: 'ended',
    label: 'Ended agents',
    errorTitle: 'Ended agents could not be read',
    columns,
    // a phone has no width for the reason beside the title: it takes the plan's place under it
    data: rows?.map((row): Row => ({
      ...row,
      from: narrow && row.reason ? row.reason : row.from,
      day: endedDay(row.endedAt, now),
    })),
    // a failed older page keeps the rows that stand: the table takes it as a failed refresh, not as no list
    phase: query.isFetchNextPageError ? { ...query, isRefetchError: true } : query,
    getRowId: (row) => row.issue,
    // the table groups by day only over rows it holds: the pages loaded so far, with the next asked for on scroll
    mode: { kind: 'client' },
    pager: 'none',
    rowHeight: 'dense',
    restColumn: 'title',
    columnMenu: false,
    resizable: false,
    group: {
      by: 'day',
      summary: (group) => (group[0] ? endedDaySummary(first?.days ?? [], group[0].endedAt, group.length) : null),
    },
    empty: {
      cause: filtered ? 'No ended agent matches. Clear a filter to see more.' : 'No agent ended in the last 30 days.',
    },
    onRowActivate: (row) => void navigate(changeLink(row)),
    ...(peeked ? { activeRowId: `issue_${peeked}` } : {}),
  })
  return (
    <Page>
      <PageHead
        title="Work"
        tools={{
          tabs: viewTabs('/work/ended'),
          controls,
          search: { state: endedFilters.field.q, label: 'Title or its words' },
        }}
      >
        <Answer
          loading={lastDay === undefined && !failed}
          sentence={words?.sentence ?? 'Ended agents not read'}
          facts={words?.fact ? [words.fact] : []}
          kept={words !== null}
          testId="ended-answer"
        />
      </PageHead>
      <DataTable table={table} />
      {query.isFetchNextPageError ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="self-center"
          onClick={() => void query.fetchNextPage()}
        >
          <ArrowClockwiseIcon />
          Load older again
        </Button>
      ) : null}
      <MoreOnScroll
        when={query.hasNextPage && !query.isFetching && !query.isError}
        more={() => void query.fetchNextPage()}
      />
    </Page>
  )
}
