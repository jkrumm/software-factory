import { COUNT } from '@/components/flow/frame'
import { Link } from '@tanstack/react-router'
import { cn, vars } from 'basalt-ui/core/cn'
import { changeMarkVariants } from 'basalt-ui/ui/change-mark'
import { STATION_NAMES } from '@/lib/at-work'
import type { Queue } from '@/lib/flow-picture'
import { format } from '@/lib/format'
import { workAt } from '@/lib/work-url'

/** More squares than this in the queue and one stands for several. */
const MOST = 150

/** One square a queued change, a full outline where it can start and a dotted one where it cannot yet. */
function Rings({ count, each, ready }: { count: number; each: number; ready: boolean }) {
  return (
    <div aria-hidden className="flex flex-wrap gap-0.5">
      {Array.from({ length: Math.ceil(count / each) }, (_, i) => (
        <span
          key={i}
          className={cn(changeMarkVariants({ state: ready ? 'ready' : 'blocked' }), 'size-2 rounded-none')}
        />
      ))}
    </div>
  )
}

export const eachOf = ({ total, aside }: Queue): number => Math.max(1, Math.ceil(((total ?? 0) + aside) / MOST))

/** The queue by what ends the wait, and what was begun then set aside. `across`: the groups side by side. */
export function QueueBox({ queue, across, height }: { queue: Queue; across?: boolean; height?: number }) {
  const each = eachOf(queue)
  const groups = [
    ...queue.groups,
    ...(queue.aside > 0 ? [{ id: 'aside', name: 'begun, then set aside', count: queue.aside, ready: false }] : []),
  ]
  return (
    <section
      aria-label="Queue"
      data-place="queue"
      data-testid="flow-queue"
      className={cn('flex min-w-0 flex-col gap-3 rounded-lg bg-muted p-4', height && 'min-h-(--height)')}
      style={height ? vars({ '--height': `${height}px` }) : undefined}
    >
      <div className="flex items-baseline justify-between gap-2">
        <Link
          {...workAt('can_start,cannot')}
          className="rounded-sm text-sm focus-ring hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
        >
          {STATION_NAMES.queued}
        </Link>
        <span className="text-xl font-semibold tabular-nums">
          {queue.total === null ? '–' : format.number(queue.total)}
        </span>
      </div>
      {queue.total === null ? (
        <p className="text-xs text-muted-foreground">not read</p>
      ) : (
        <ul className={cn('flex min-w-0 flex-col gap-3', across && '@regular:grid @regular:grid-cols-3')}>
          {groups.map((group) => (
            <li key={group.id} data-queued={group.id} className="flex min-w-0 flex-col gap-1">
              <Link
                {...workAt(group.id === 'aside' ? 'aside' : group.ready ? 'can_start' : 'cannot')}
                className={cn(
                  COUNT,
                  'flex items-baseline justify-between gap-2 text-xs no-underline hover:underline pointer-coarse:flex',
                )}
              >
                <span className="min-w-0 font-normal break-words">{group.name}</span>
                <span>{format.number(group.count)}</span>
              </Link>
              <Rings count={group.count} each={each} ready={group.ready} />
            </li>
          ))}
        </ul>
      )}
      {each > 1 ? <p className="text-xs text-muted-foreground">One square is {each} changes</p> : null}
    </section>
  )
}
