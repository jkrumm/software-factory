import type { NeedItem } from '@software-factory/contract'
import { Link, useRouter } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { InfoHint, Lozenge, SeatBadge } from '@/components/kit'
import { holdsWords, issueNumber, metaParts, projectOf } from '@/lib/needs'
import { prefetchDetail } from '@/lib/queries'
import { cn } from 'basalt-ui/core/cn'
import type { needsFilters } from '@/lib/filters'
import { BodyOf } from './bodies'

const LINK =
  'relative z-10 rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'

/** The project as a chip that opens its page; an item that names none shows the word, plain. */
function ProjectChip({ item }: { item: Pick<NeedItem, 'repo' | 'kind' | 'source'> }) {
  const chip =
    'inline-flex h-5 shrink-0 items-center rounded-md bg-muted px-1.5 text-xs text-muted-foreground transition-colors'
  if (item.repo === null) return <span className={chip}>{projectOf(item)}</span>
  return (
    <Link
      to="/projects/$name"
      params={{ name: item.repo }}
      className={cn(
        chip,
        'relative z-10 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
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
  const router = useRouter()
  /** Pointing at the card or focusing it warms what opening it reads: the artifact (with its page's code) or the Decision. */
  const warm = () => {
    if (open) return
    if (item.kind === 'review') void router.preloadRoute({ to: '/artifacts/$id', params: { id: item.id } })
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
    <article
      ref={card}
      data-open={open}
      onPointerEnter={warm}
      onFocus={warm}
      className={cn(
        'relative min-w-0 scroll-mt-4 rounded-xl border bg-card text-card-foreground transition-colors',
        open ? 'bg-accent' : 'has-[h3>a:hover]:bg-accent',
      )}
    >
      <div className="grid gap-1.5 px-4 py-3">
        <div className="flex items-start gap-2">
          <span className="flex h-6 items-center">
            <ProjectChip item={item} />
          </span>
          <h3 className="min-w-0 flex-1 text-[15px] font-medium [overflow-wrap:anywhere]">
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
          </h3>
        </div>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="relative z-10">
            {meta.lead}{' '}
            <time
              className="font-mono tabular-nums"
              dateTime={item.since}
              title={new Date(item.since).toLocaleString()}
            >
              {meta.age}
            </time>
          </span>
          {item.stale ? (
            <span className="relative z-10 inline-flex items-center gap-0.5">
              <Lozenge tone="warn">Stale</Lozenge>
              <InfoHint word="stale" className="-my-1" />
            </span>
          ) : null}
          {holds.holds ? <span className="relative z-10 font-medium text-foreground">{holds.holds}</span> : null}
          {holds.wentAhead ? <span className="relative z-10">{holds.wentAhead}</span> : null}
          {item.issue ? <SeatBadge seat={item.seat} /> : null}
          {item.issue ? (
            <Link to="/issues/$id" params={{ id: issueNumber(item.issue) }} className={cn(LINK, 'min-w-0 truncate')}>
              {issueTitle ?? 'Open Issue'}
            </Link>
          ) : null}
        </p>
      </div>
    </article>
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
      <BodyOf item={item} issueTitle={issueTitle} onSent={onSent} />
    </article>
  )
}
