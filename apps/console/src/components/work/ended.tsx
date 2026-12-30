import { XSquareIcon } from '@phosphor-icons/react'
import { Link, linkOptions, useNavigate } from '@tanstack/react-router'
import type { EndedRow } from '@software-factory/contract'
import { useNow } from 'basalt-ui'
import { useSizeClass } from 'basalt-ui/page'
import { col, DataTable, useDataTable } from 'basalt-ui/table'
import { Answer, Page, PageHead } from '@/components/page'
import { usePeekedIssue } from '@/components/peek/use-peeked'
import { viewTabs } from '@/components/views'
import { SHIPPED_SIGN as Shipped } from '@/components/work/marks'
import { type EndedDay, endedDay, endedTime, endedWords, workedWords } from '@/lib/ended'
import { useEnded } from '@/queries/ended'

const MINUTE_MS = 60_000

type Row = EndedRow & { day: EndedDay }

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

const droppedOf = (rows: readonly Row[]): string | null => {
  const count = rows.filter((row) => row.outcome === 'dropped').length
  return count === 0 ? null : `${count} dropped`
}

/** The tab Ended of Work: the agents of the changes that closed in the last 24 hours, newest first. */
export function EndedAgents() {
  const query = useEnded()
  const now = useNow(MINUTE_MS)
  const navigate = useNavigate()
  const narrow = useSizeClass() === 'compact'
  const peeked = usePeekedIssue()
  const rows = query.data?.rows
  const failed = rows === undefined && query.isError
  const words = rows ? endedWords(rows, now) : null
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
    phase: query,
    getRowId: (row) => row.issue,
    mode: { kind: 'client' },
    rowHeight: 'dense',
    restColumn: 'title',
    columnMenu: false,
    resizable: false,
    group: { by: 'day', summary: (group) => droppedOf(group) },
    empty: { cause: 'No agent ended in the last 24 hours.' },
    onRowActivate: (row) => void navigate(changeLink(row)),
    ...(peeked ? { activeRowId: `issue_${peeked}` } : {}),
  })
  return (
    <Page>
      <PageHead title="Work" tools={{ tabs: viewTabs('/work/ended') }}>
        <Answer
          loading={rows === undefined && !failed}
          sentence={words?.sentence ?? 'Ended agents not read'}
          facts={words?.fact ? [words.fact] : []}
          kept={words !== null}
          testId="ended-answer"
        />
      </PageHead>
      <DataTable table={table} />
    </Page>
  )
}
