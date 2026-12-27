import { Link } from '@tanstack/react-router'
import type { QueueListEntry, QueueListModel } from '@software-factory/contract'
import { useControl, useNow } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { filters, filter } from 'basalt-ui/controls'
import { DividedItem, DividedList, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { BuildNext } from '@/components/overview/build-next'
import { PageStamp, Part } from '@/components/overview/part'
import { RoomsEdge } from '@/components/overview/rooms'
import { Page, PageHeader } from '@/components/page'
import { useRoomPhone, useRoomSize } from '@/lib/pane'
import { useConnection } from '@/lib/connection'
import { queueFilters } from '@/lib/filters'
import { endsWords, firstRows, nextWords, otherWords, type QueueGroup, queueViewOf, ROWS_SHOWN } from '@/lib/queue'
import { ROOMS } from '@/lib/rooms'
import { useLastsReading, useQueueReading } from '@/queries/now'

const [, , , ROOM] = ROOMS

/** The groups that wait for a place in a repo or a lane: the room of that limit says why. */
const PLACE_KINDS: ReadonlySet<string> = new Set(['claim', 'lane'])

interface RowProps {
  entry: QueueListEntry
  canStart: readonly QueueListEntry[]
  old: boolean
  now: number
  /** its place in the order; absent for what cannot start */
  place?: number
}

/** One change: its place, its title, what it belongs to and what ends its wait, with "Build it next" behind it. */
function Row({ entry, canStart, old, now, place }: RowProps) {
  const phone = useRoomPhone()
  // "next" and what ends the wait come first: the phone's one line cuts its end
  const ends = place === undefined ? endsWords(entry, now) : ''
  // the phone has one line: what ends the wait stands for the product and plan, which the panel has
  const where = phone && ends ? [] : [entry.product, entry.plan]
  const meta = [phone && entry.next ? nextWords(entry, canStart) : null, ends, ...where, otherWords(entry)]
    .filter(Boolean)
    .join(' · ')
  return (
    <DividedItem className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      {place === undefined ? null : (
        <span className="w-7 shrink-0 text-right text-sm text-muted-foreground tabular-nums">{place}</span>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Link
          to="/issues/$id"
          params={{ id: entry.issue.replace('issue_', '') }}
          className={cn(
            'py-0.5 text-sm focus-ring',
            phone ? 'truncate' : 'line-clamp-2',
            old && 'text-muted-foreground',
          )}
          data-shot-cut="one line a title; the whole title is in the panel the row opens"
        >
          {entry.title}
        </Link>
        <span
          className={cn('text-xs text-muted-foreground', phone && 'truncate')}
          data-shot-cut="one line of facts on the phone; the panel has all"
        >
          {meta}
        </span>
      </div>
      {phone ? null : (
        <BuildNext
          issue={entry.issue}
          title={entry.title}
          next={entry.next !== null}
          words={entry.next ? nextWords(entry, canStart) : ''}
          old={old}
        />
      )}
    </DividedItem>
  )
}

function Group({
  group,
  counted,
  ...rows
}: { group: QueueGroup; counted: boolean } & Omit<RowProps, 'entry' | 'place'>) {
  return (
    <div data-testid="queue-group" data-kind={group.kind} className="flex min-w-0 flex-col gap-2">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-sm font-semibold">{group.words}</span>
        {counted ? <span className="text-sm text-muted-foreground tabular-nums">{group.entries.length}</span> : null}
        <span className="text-xs text-muted-foreground">{group.ends}</span>
        {PLACE_KINDS.has(group.kind) ? (
          <Link to="/factory" className="py-1 text-xs underline underline-offset-4 focus-ring">
            Why this limit
          </Link>
        ) : null}
      </p>
      <DividedList label={group.words} padding="compact">
        {group.entries.map((entry) => (
          <Row key={entry.issue} entry={entry} {...rows} />
        ))}
      </DividedList>
    </div>
  )
}

function Lists({ model, old }: { model: QueueListModel; old: boolean }) {
  const [product, setProduct] = useControl(queueFilters.field.product)
  const [reason, setReason] = useControl(queueFilters.field.reason)
  const [all, setAll] = useControl(queueFilters.field.all)
  const now = useNow(60_000)
  // two columns at the desk, one below: at 800 wide two cut every title
  const size = useRoomSize()
  const full = queueViewOf(model, { product, reason })
  if (full.queued === 0) return <p className="text-sm text-muted-foreground">The line is empty.</p>
  if (full.matched === 0)
    return (
      <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
        <span>No changes match these filters.</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            setProduct('')
            setReason('')
          }}
        >
          Clear filters
        </Button>
      </p>
    )
  const view = all ? full : firstRows(full, ROWS_SHOWN)
  // "behind 1 landing" counts the whole line, whatever the filters show
  const line = queueViewOf(model, { product: '', reason: '' }).canStart
  const rows = { canStart: line, old, now }
  const places = new Map(line.map((entry, i) => [entry.issue, i + 1]))
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className={cn('grid min-w-0 grid-cols-1 items-start gap-8', size === 'expanded' && 'grid-cols-2')}>
        <Section title={`Can start ${full.canStart.length}`}>
          {view.canStart.length === 0 ? (
            <p className="text-sm text-muted-foreground">No change can start right now.</p>
          ) : (
            <DividedList label="Can start" ordered padding="compact">
              {view.canStart.map((entry) => (
                <Row key={entry.issue} entry={entry} place={places.get(entry.issue) ?? 0} {...rows} />
              ))}
            </DividedList>
          )}
        </Section>
        <Section title={`Cannot yet ${full.matched - full.canStart.length}`}>
          <div className="flex min-w-0 flex-col gap-6">
            {full.cannot.length > 1 ? (
              <nav aria-label="Reasons" data-testid="queue-reasons" className="flex flex-wrap gap-2">
                {full.cannot.map((group) => (
                  <Button
                    key={group.kind}
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setReason(group.kind)}
                  >
                    {group.words}
                    <span className="text-muted-foreground tabular-nums">{group.entries.length}</span>
                  </Button>
                ))}
              </nav>
            ) : null}
            {view.cannot.map((group) => (
              <Group key={group.kind} group={group} counted={full.cannot.length === 1} {...rows} />
            ))}
          </div>
        </Section>
      </div>
      {view === full || full.matched <= ROWS_SHOWN ? null : (
        <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setAll(true)}>
          all {full.matched}
        </Button>
      )}
    </div>
  )
}

/**
 * What stands in line: how many, how long it lasts, what can start in the factory's order and what cannot yet, grouped by
 * the reason that holds it. It shows admission's newest look and starts none.
 */
export function QueueRoom() {
  const { reading, unread, note, products, reasons } = useQueueReading()
  const lasts = useLastsReading()
  const { label } = useConnection()
  const controls = filters([
    filter(queueFilters.field.product, 'Product', {
      options: [{ value: '', label: 'All' }, ...products.map((name) => ({ value: name, label: name }))],
    }),
    filter(queueFilters.field.reason, 'Reason', {
      options: [{ value: '', label: 'All' }, ...reasons.map(({ value, label: words }) => ({ value, label: words }))],
    }),
  ])
  return (
    <Page fluid>
      <PageHeader title={ROOM.name} {...(note ? { note } : {})} controls={controls} />
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
          <RoomsEdge here={ROOM} />
          <PageStamp reading={reading} way={label} />
        </div>
        <div className="flex min-w-0 flex-col">
          <Part name="queued" reading={reading} height={36} stamp={false}>
            {(model) => (
              <span data-testid="queue-number" className="text-display font-semibold tabular-nums">
                {model.counts?.queued ?? 0}
              </span>
            )}
          </Part>
          <Part name="lasts" reading={lasts} height={20}>
            {(words) => <p className="text-sm text-muted-foreground tabular-nums">{words}</p>}
          </Part>
        </div>
        {unread ? (
          <p data-testid="queue-unread" className="text-sm text-muted-foreground">
            Nothing to show since the restart. The list returns when the factory looks again.
          </p>
        ) : (
          <Part name="list" reading={reading} height={480}>
            {(model, { old }) => <Lists model={model} old={old} />}
          </Part>
        )}
      </div>
    </Page>
  )
}
