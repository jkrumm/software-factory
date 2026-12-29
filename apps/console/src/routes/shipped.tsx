import { type SeenCounts, SHIPPED_GROUPS, type ShippedGroup } from '@software-factory/contract'
import { ArrowsOutLineHorizontalIcon } from '@phosphor-icons/react'
import { createFileRoute } from '@tanstack/react-router'
import { navTarget } from 'basalt-ui/router'
import { useControl } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { filters, filter } from 'basalt-ui/controls'
import { DividedList, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Skeleton } from '@/components/kit/skeleton'
import { Answer, EmptyState, Page, PageHead } from '@/components/page'
import { Line } from '@/components/shipped/line'
import { shippedFilters } from '@/lib/filters'
import { format } from '@/lib/format'
import { useScreen, useScreenNote } from '@/lib/screen'
import { hhmm } from '@/lib/sealed'
import { groupsOf, listOf, PAGE_WINDOWS, type PageWindow, SEEN_WORDS, stretchOf, WINDOW_PHRASE } from '@/lib/shipped'
import { useShipped } from '@/queries/shipped'

/** The groups a person can see; `notSaid` and `agents` follow them. */
const PERSONS: ReadonlySet<ShippedGroup> = new Set(['others', 'him', 'library'])

export const Route = createFileRoute('/shipped')({
  /** `/shipped?window=7d&product=Suite&seenBy=him`, or `from` and `to` for a stretch of the clock. */
  validateSearch: shippedFilters.validateSearch,
  search: { middlewares: shippedFilters.middlewares },
  component: Shipped,
})

const dayAndTime = (at: string) => `${format.date(new Date(at), 'day', { weekday: 'short' })}, ${hhmm(new Date(at))}`

/** What a person can see in the wider column, the rest beside it; where only one kind is listed, or the page is narrow, one under the other. */
function Groups({ groups, counts }: { groups: ReturnType<typeof groupsOf>; counts: SeenCounts }) {
  const seen = groups.filter(({ group }) => PERSONS.has(group))
  const rest = groups.filter(({ group }) => !PERSONS.has(group))
  const columns = seen.length > 0 && rest.length > 0
  return (
    <div className={cn('grid min-w-0 grid-cols-1 items-start gap-8', columns && '@wide:grid-cols-12')}>
      {[seen, rest].map((of, side) =>
        of.length === 0 ? null : (
          <div
            key={side === 0 ? 'seen' : 'rest'}
            className={cn(
              'flex min-w-0 flex-col gap-8',
              columns && (side === 0 ? '@wide:col-span-7' : '@wide:col-span-5'),
            )}
          >
            {of.map(({ group, lines }) => (
              <Section key={group} title={SEEN_WORDS[group]} summary={String(counts[group])}>
                <DividedList label={SEEN_WORDS[group]}>
                  {lines.map((line) => (
                    <Line key={line.issue} line={line} />
                  ))}
                </DividedList>
              </Section>
            ))}
          </div>
        ),
      )}
    </div>
  )
}

/**
 * The list behind "shipped": how much came out, then the changes a person can see, those only agents see after them and
 * those nobody sees as one line with their count. Work repos are one line too.
 */
function Shipped() {
  const [window] = useControl(shippedFilters.field.window)
  const [from] = useControl(shippedFilters.field.from)
  const [to] = useControl(shippedFilters.field.to)
  const [product] = useControl(shippedFilters.field.product)
  const [seenBy, setSeenBy] = useControl(shippedFilters.field.seenBy)
  const ask = { window, from, to, product, seenBy }
  const query = useShipped(ask)
  const screen = useScreen(query)
  const note = useScreenNote(screen, query.error)

  const stretch = stretchOf(ask)
  const first = query.data?.pages[0]
  const names = [...new Set([...(first?.products ?? []), ...(product ? [product] : [])])]
  const byProduct = filter(shippedFilters.field.product, 'Product', {
    options: [{ value: '', label: 'All' }, ...names.map((name) => ({ value: name, label: name }))],
  })
  const bySeen = filter(shippedFilters.field.seenBy, 'Who sees it', {
    options: [
      { value: '' as const, label: 'All' },
      ...SHIPPED_GROUPS.map((value) => ({ value, label: SEEN_WORDS[value] })),
    ],
  })
  // a stretch of the clock stands over the window, so the window is no choice then
  const controls = stretch
    ? filters([byProduct, bySeen])
    : filters([filter(shippedFilters.field.window, 'Window', { as: 'segmented' }), byProduct, bySeen])
  const asked: PageWindow = PAGE_WINDOWS.find((one) => one === window) ?? '24h'
  const phrase = stretch
    ? `from ${dayAndTime(stretch.from)}${stretch.to ? ` to ${dayAndTime(stretch.to)}` : ''}`
    : WINDOW_PHRASE[asked]
  const lines = query.data?.pages.flatMap((page) => page.lines) ?? []

  return (
    <Page>
      <PageHead title="Shipped" tools={{ controls }}>
        <Answer
          testId="shipped-total"
          loading={!first && screen !== 'failed' && !note}
          sentence={first ? `${first.total} shipped` : 'Shipped'}
          facts={[note, phrase, first && first.dropped > 0 ? `${first.dropped} dropped` : null]}
          // one link, one step of history: Back returns to the stretch
          actions={
            stretch
              ? [
                  {
                    id: 'whole',
                    label: 'Show the whole window',
                    icon: ArrowsOutLineHorizontalIcon,
                    href: navTarget(
                      listOf({ window: asked, ...(product ? { product } : {}), ...(seenBy ? { seenBy } : {}) }),
                    ),
                  },
                ]
              : undefined
          }
        />
      </PageHead>
      {!first ? (
        screen === 'failed' ? (
          <Button size="sm" onClick={() => void query.refetch()}>
            Try again
          </Button>
        ) : (
          <div aria-busy="true" aria-label="Shipped">
            <Skeleton height={320} />
          </div>
        )
      ) : (
        <div className="@container flex min-w-0 flex-col gap-8">
          {lines.length === 0 ? (
            <EmptyState
              tier="section"
              cause={
                first.total === 0
                  ? 'Nothing shipped in this time. Widen the window.'
                  : 'No change of this kind shipped in this time.'
              }
              {...(seenBy ? { filtered: { reset: () => setSeenBy('') } } : {})}
            />
          ) : (
            <Groups groups={groupsOf(lines)} counts={first.counts} />
          )}
          {query.hasNextPage ? (
            <Button
              className="self-start"
              size="sm"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              Show more
            </Button>
          ) : null}
          <div className="flex flex-col items-start gap-1 text-sm text-muted-foreground tabular-nums">
            {seenBy === '' && first.counts.nobody > 0 ? (
              <Button size="sm" variant="secondary" data-testid="shipped-nobody" onClick={() => setSeenBy('nobody')}>
                {first.counts.nobody} that nobody sees
              </Button>
            ) : null}
            {seenBy === '' && first.otherWork > 0 ? (
              <p data-testid="shipped-other">Other work: {first.otherWork}</p>
            ) : null}
          </div>
        </div>
      )}
    </Page>
  )
}
