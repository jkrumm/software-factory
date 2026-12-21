import { useFormat } from 'basalt-ui'
import type { NeedItem } from '@software-factory/contract'
import { Link, useRouter } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { InfoHint, Lozenge } from '@/components/kit'
import { holdsWords, issueNumber, metaParts, namesProject, projectOf } from '@/lib/needs'
import { prefetchDetail } from '@/queries/detail'
import { cn } from 'basalt-ui/core/cn'
import { Heading } from 'basalt-ui/page'
import { Card } from 'basalt-ui/ui/card'
import type { needsFilters } from '@/lib/filters'
import { BodyOf } from './bodies'
import { DoThisBlock } from './do-this'

const LINK =
  'relative z-1 rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'

/** The project as a chip that opens its page; an item that names none shows the word, plain. */
function ProjectChip({ item }: { item: Pick<NeedItem, 'repo' | 'kind' | 'source'> }) {
  const chip =
    'relative inline-flex h-5 shrink-0 items-center rounded-md bg-muted px-1.5 text-xs text-muted-foreground transition-colors after:absolute after:inset-x-0 after:-inset-y-0.5'
  if (item.repo === null) return <span className={chip}>{projectOf(item)}</span>
  return (
    <Link
      to="/projects/$name"
      params={{ name: item.repo }}
      className={cn(
        chip,
        'relative z-1 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
      )}
    >
      {item.repo}
    </Link>
  )
}

/** A compact inbox row; the selected item's body lives in the detail surface. */
export function NeedCard({
  item,
  issueTitle,
  open,
  search,
  onVisit,
  focusSelection,
}: {
  item: NeedItem
  /** the Issue's title where the Issue is known */
  issueTitle: string | null
  open: boolean
  /** the search of the title link: the page's filters, plus `item` while the card is closed */
  search: ReturnType<typeof needsFilters.field.item.link>['search'] & {
    kind?: NeedItem['kind']
    project?: string
  }
  /** the title link was followed */
  onVisit: () => void
  focusSelection: boolean
}) {
  const f = useFormat()
  const router = useRouter()
  /** Pointing at the card or focusing it warms what opening it reads: the artifact (with its page's code) or the Decision. */
  const warm = () => {
    if (open) return
    if (item.kind === 'review' || item.kind === 'comment')
      void router.preloadRoute({ to: '/artifacts/$id', params: { id: item.id } })
    else if (item.kind === 'decision') prefetchDetail('decision', item.id)
  }
  const card = useRef<HTMLElement>(null)
  const header = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    if (!open || !focusSelection) return
    card.current?.scrollIntoView({ block: 'nearest' })
    header.current?.focus({ preventScroll: true })
  }, [open, focusSelection])

  const meta = metaParts(item)
  const holds = holdsWords(item)
  return (
    <Card
      flush
      render={<article ref={card} />}
      data-open={open}
      onPointerEnter={warm}
      onFocus={warm}
      className="relative min-w-0 scroll-mt-4"
    >
      {/* the open card and the pointed-at one are tinted here, edge to edge: Card clips it to its corners */}
      <div
        className={cn('grid gap-1.5 px-4 py-3 transition-colors', open ? 'bg-accent' : 'has-[h3>a:hover]:bg-accent')}
      >
        <Heading level={3} className="min-w-0 wrap-anywhere">
          <Link
            ref={header}
            data-keynav=""
            to="/needs-you"
            search={search}
            aria-current={open ? 'page' : undefined}
            onClick={onVisit}
            className={cn(
              'cursor-pointer rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
              !open && 'after:absolute after:inset-0 after:rounded-xl',
            )}
          >
            {item.title}
          </Link>
        </Heading>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {namesProject(item) ? <ProjectChip item={item} /> : null}
          <span className="relative z-1">
            <time
              className="font-mono tabular-nums"
              dateTime={item.since}
              title={f.dateTime(new Date(item.since), 'long')}
            >
              {meta.age}
            </time>
          </span>
          {item.stale ? (
            <span className="relative z-1 inline-flex items-center gap-0.5">
              <Lozenge tone="warn">Stale</Lozenge>
              {/* the button is taller than the line: it overflows this box, so the line keeps its height */}
              <span className="flex h-4 items-center">
                <InfoHint word="stale" />
              </span>
            </span>
          ) : null}
          {holds.holds ? <span className="relative z-1 font-medium text-foreground">{holds.holds}</span> : null}
          {holds.wentAhead ? <span className="relative z-1">{holds.wentAhead}</span> : null}
          {item.issue ? (
            <Link
              to="/issues/$id"
              params={{ id: issueNumber(item.issue) }}
              // oxlint-disable-next-line basalt/app-spacing -- the Issue link grows to the 24 px hit floor by padding, the negative margin keeps the line's height so the card does not change; no basalt-ui gap
              className={cn(LINK, '-my-1 min-w-0 truncate py-1')}
            >
              {issueTitle ?? 'Open Issue'}
            </Link>
          ) : null}
        </p>
      </div>
    </Card>
  )
}

export function NeedDetail({
  item,
  issueTitle,
  onSent,
}: {
  item: NeedItem
  issueTitle: string | null
  onSent: (message: string) => void
}) {
  return (
    <article aria-label={item.title} className="grid min-w-0 gap-4" data-testid="need-detail">
      <div>
        <ProjectChip item={item} />
      </div>
      <DoThisBlock doThis={item.doThis} />
      <BodyOf item={item} issueTitle={issueTitle} onSent={onSent} />
    </article>
  )
}
