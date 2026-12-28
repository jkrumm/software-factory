import { EyeIcon, PushPinIcon, PushPinSlashIcon } from '@phosphor-icons/react'
import { Link, useLocation } from '@tanstack/react-router'
import type { Phase } from 'basalt-ui/cards'
import { cn } from 'basalt-ui/core/cn'
import { Badge } from 'basalt-ui/ui/badge'
import { type Action, col, DataTable, useDataTable } from 'basalt-ui/table'
import { LINK } from '@/components/project/parts'
import { HIDDEN_WORDS } from '@/lib/artifacts'
import { type ReadingKind, type ReadingRow, readWords } from '@/lib/reading-list'

/** A row of the table: the reading row and the words of when the owner looked, which count from the clock. */
type TableRow = ReadingRow & { read: string }

const KINDS = ['report', 'spec', 'concept', 'decision', 'collection'] as const satisfies readonly ReadingKind[]
const KIND_WORDS: Record<ReadingKind, string> = {
  report: 'Report',
  spec: 'Spec',
  concept: 'Concept',
  decision: 'Decision',
  collection: 'Collection',
}

const pages = (n: number): string => `${n} ${n === 1 ? 'page' : 'pages'}`

/** What the kind chip says under its word: the pages of a collection, its pin, who filed it, why Show all brought it back. */
const kindSub = (row: TableRow): string =>
  [
    row.pages === null ? null : pages(row.pages),
    row.pinned ? 'Pinned' : null,
    row.author,
    row.hidden && row.hidden !== 'evidence' ? HIDDEN_WORDS[row.hidden] : null,
  ]
    .filter(Boolean)
    .join(' · ')

/** Where a document opened by its title came from, so the page's Back returns there. */
const cameFrom = (previous: { fromLibrary?: boolean | undefined }) =>
  previous.fromLibrary ? { fromLibrary: true } : { fromList: true }

/** The dot, the title and its link: bold while the owner has not read what is new in it. */
function TitleCell({ row }: { row: TableRow }) {
  // beside an open document a title changes it in place, as a click on the row does: Back keeps leading out
  const beside = useLocation({ select: (location) => location.pathname.startsWith('/artifacts/') })
  const className = cn(
    LINK,
    // oxlint-disable-next-line basalt/app-spacing -- the title link grows to the 24 px hit floor by padding, the negative margin keeps the row's height; no basalt-ui gap
    '-my-0.5 min-w-0 py-0.5 wrap-anywhere whitespace-normal',
    row.unread ? 'font-semibold' : 'font-normal',
  )
  const words = (
    <>
      {row.unread ? <span className="sr-only">Unread: </span> : null}
      {row.title}
    </>
  )
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span
        aria-hidden
        data-unread={row.unread ? '' : undefined}
        className={cn(
          'size-2 shrink-0 rounded-full',
          // oxlint-disable-next-line basalt/tw-off-law -- the unread dot beside a title, whose own bold and "Unread" words carry the state: a Status would add a second word; no basalt-ui gap
          row.unread && 'bg-brand',
        )}
      />
      {row.kind === 'artifact' ? (
        <Link
          to="/artifacts/$id"
          params={{ id: row.id }}
          state={cameFrom}
          replace={beside}
          title={row.title}
          className={className}
        >
          {words}
        </Link>
      ) : (
        <Link
          to="/artifacts/collections/$id"
          params={{ id: row.id }}
          state={cameFrom}
          replace={beside}
          title={row.title}
          className={className}
        >
          {words}
        </Link>
      )}
    </span>
  )
}

const c = col<TableRow>()

export interface ReadingActions {
  onMarkRead: (key: string) => void
  onPin: (id: string, pinned: boolean) => void
}

const readingColumns = ({ onMarkRead, onPin }: ReadingActions) => [
  c.cell('title', {
    header: 'Title',
    value: (row) => row.title,
    text: (title) => title,
    render: (_title, row) => <TitleCell row={row} />,
    card: 'title',
    width: 44,
    priority: 1,
  }),
  c.cell('project', {
    header: 'Project',
    value: (row) => row.project,
    text: (project) => project,
    // capped, so a long name ends in an ellipsis and the Kind beside it keeps its room on a card (the shot of /reading)
    render: (project) => (
      <span
        className="block max-w-32 truncate text-muted-foreground"
        data-shot-cut="a long project name ends in an ellipsis at its cap, so the Kind keeps its room"
      >
        {project}
      </span>
    ),
    card: 'meta',
    priority: 3,
  }),
  c.status('type', {
    header: 'Kind',
    options: KINDS,
    labels: KIND_WORDS,
    sub: kindSub,
    card: 'meta',
    priority: 2,
  }),
  c.cell('revisions', {
    header: 'Revision',
    value: (row) => (row.revisions > 0 ? row.revisions : null),
    text: (n) => `Rev ${n}`,
    render: (n, row) => <Badge tone={row.revisionUnread ? 'accent' : 'neutral'}>{`Rev ${n}`}</Badge>,
    priority: 2,
  }),
  c.relativeTime('changedAt', { header: 'Changed', card: 'value', priority: 1 }),
  c.text('read', { header: 'You read it', quiet: true, priority: 3 }),
  c.number('openComments', { header: 'Comments', priority: 3 }),
  c.actions([
    {
      id: 'read',
      label: 'Mark read',
      icon: EyeIcon,
      enabled: (row: TableRow) => row.unread,
      run: (row: TableRow) => onMarkRead(row.key),
    },
    {
      id: 'pin',
      label: 'Pin',
      icon: PushPinIcon,
      enabled: (row: TableRow) => row.kind === 'collection' && !row.pinned,
      run: (row: TableRow) => onPin(row.id, true),
    },
    {
      id: 'unpin',
      label: 'Unpin',
      icon: PushPinSlashIcon,
      enabled: (row: TableRow) => row.kind === 'collection' && row.pinned,
      run: (row: TableRow) => onPin(row.id, false),
    },
  ] satisfies readonly Action<TableRow>[]),
]

export interface ReadingTableProps extends ReadingActions {
  tab: string
  rows: readonly ReadingRow[]
  now: number
  phase: Phase | 'loading'
  /** the key of the open item, or null */
  chosen: string | null
  onOpen: (key: string) => void
  /** why the table is empty: the filters when one is set, else what would fill it */
  empty: { cause: string; reset?: (() => void) | undefined }
}

/** The index of Reading: every artifact and collection of one tab as a table, the one open marked. */
export function ReadingTable({ tab, rows, now, phase, chosen, onOpen, onMarkRead, onPin, empty }: ReadingTableProps) {
  const t = useDataTable({
    id: `reading-${tab}`,
    label: tab === 'for-you' ? 'For you' : 'Agent output',
    columns: readingColumns({ onMarkRead, onPin }),
    data: phase === 'loading' ? undefined : rows.map((row): TableRow => ({ ...row, read: readWords(row, now) })),
    phase,
    getRowId: (row) => row.key,
    mode: { kind: 'client' },
    bodyRows: 10,
    now,
    empty: empty.reset ? { cause: empty.cause, filtered: { reset: empty.reset } } : { cause: empty.cause },
    onRowActivate: (row) => onOpen(row.key),
    ...(chosen ? { activeRowId: chosen } : {}),
  })
  return <DataTable table={t} />
}
