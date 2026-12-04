import { Skeleton } from '@/components/kit/skeleton'
import { cn } from 'basalt-ui/core/cn'
import { CardGrid } from 'basalt-ui/page'

/**
 * The screens at their final size while their data loads, built from the kit's `Skeleton`: the heights are the real
 * screens' at 1800 wide (a collapsed Needs-you card, a StatCard, a chart, the artifact's two columns), so nothing jumps
 * when the content arrives. Each is `aria-busy` and named for a screen reader. They render inside a page, whose container
 * their columns follow, as the screens' own do.
 */

const busy = (label: string) => ({ 'aria-busy': true as const, 'aria-label': label })

/** The checkpoints below the "Since you were here" band: a kind with its cards (a Decision's is 98 px with its answer line), then one whose cards are a title and a line (72 px). */
export function NeedsSkeleton() {
  return (
    <div {...busy('Loading what needs you')} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-8">
      {[
        { cards: 3, height: 98 },
        { cards: 3, height: 72 },
      ].map(({ cards, height }, group) => (
        <div key={group} className="grid gap-3">
          <Skeleton height={20} width={96} />
          {Array.from({ length: cards }, (_, card) => (
            <Skeleton key={card} height={height} />
          ))}
        </div>
      ))}
    </div>
  )
}

/** What an open card holds while its Decision, artifact or Errand loads. */
export function CardBodySkeleton() {
  return (
    <div {...busy('Loading this card')} className="grid gap-4">
      <div className="grid gap-2">
        <Skeleton height={12} width={72} />
        <Skeleton height={22} width="55%" />
        <Skeleton height={32} width={152} />
      </div>
      <Skeleton height={44} />
      <Skeleton height={96} />
    </div>
  )
}

/** The Pulse: its head, the answers and the time chart. */
export function FlowSkeleton() {
  return (
    <div {...busy('Loading the pulse')} className="flex flex-col gap-3">
      <Skeleton height={48} width="60%" />
      <div className="grid gap-3 @wide:grid-cols-3">
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} className={cn(i > 0 && 'hidden @wide:block')}>
            <Skeleton height={248} />
          </div>
        ))}
      </div>
      <Skeleton height={304} />
    </div>
  )
}

/** The graph's canvas and the schedule's heading and panel under it. */
export function ChainSkeleton() {
  return (
    <div {...busy('Loading the chain')} className="flex min-h-112 flex-1 flex-col gap-4">
      <div className="grid min-h-120 flex-1">
        <Skeleton height="100%" />
      </div>
      <div className="hidden gap-3 pt-4 @wide:grid">
        <Skeleton height={20} width={96} />
        <Skeleton height={199} />
      </div>
    </div>
  )
}

/** The target tiles and the first bands of cards (the first row of Quality is 290 px, the rest 272 and 273). */
export function ImproveSkeleton() {
  return (
    <div {...busy('Loading the key figures')} className="grid gap-10">
      <div className="grid gap-7">
        <Skeleton height={20} width={120} />
        <div className="grid gap-3 @regular:grid-cols-3 @wide:grid-cols-5">
          {Array.from({ length: 5 }, (_, tile) => (
            <div key={tile} className={cn(tile > 0 && 'hidden @regular:block')}>
              <Skeleton height={136} />
            </div>
          ))}
        </div>
      </div>
      {[
        { title: 88, heights: [290, 272] },
        { title: 120, heights: [273] },
      ].map(({ title, heights }, band) => (
        <div key={band} className="grid gap-7">
          <Skeleton height={20} width={title} />
          <CardGrid min="regular">
            {heights.flatMap((height, row) =>
              Array.from({ length: 4 }, (_, card) => (
                <div key={`${row}-${card}`} className={cn(card > 1 && 'hidden @regular:block')}>
                  <Skeleton height={height} />
                </div>
              )),
            )}
          </CardGrid>
        </div>
      ))}
    </div>
  )
}

/** A project's page while its page loads: the tabs, the health band and the three columns of the first screen. */
export function ProjectSkeleton() {
  return (
    <div {...busy('Loading the project')} className="grid gap-8">
      <Skeleton height={32} width={420} />
      <div className="grid gap-3 @regular:grid-cols-3">
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} className={cn(i > 0 && 'hidden @regular:block')}>
            <Skeleton height={68} />
          </div>
        ))}
      </div>
      <div className="grid gap-8 @wide:grid-cols-3">
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} className={cn(i > 0 && 'hidden @wide:block')}>
            <Skeleton height={420} />
          </div>
        ))}
      </div>
    </div>
  )
}

/** One tab of a project while its own data loads. */
export function ProjectTabSkeleton() {
  return (
    <div {...busy('Loading this tab')} className="grid gap-4">
      <Skeleton height={20} width={160} />
      <Skeleton height={360} />
    </div>
  )
}

/** The project list: a grid of project cards. */
export function ProjectIndexSkeleton() {
  return (
    <div {...busy('Loading the projects')} className="grid gap-3">
      <Skeleton height={32} />
      <Skeleton height={940} />
    </div>
  )
}
