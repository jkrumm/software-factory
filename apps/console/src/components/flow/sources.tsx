import { Link } from '@tanstack/react-router'
import { cn, vars } from 'basalt-ui/core/cn'
import { listLink } from '@/lib/flow-links'
import type { Source } from '@/lib/flow-picture'
import { format } from '@/lib/format'

/** Where work comes from, one row a source, spread over `height` so each stream leaves the middle of its row. */
export function SourceRows({ sources, height, across }: { sources: Source[]; height?: number; across?: boolean }) {
  return (
    <ul
      aria-label="Where work comes from"
      className={cn(
        'flex min-w-0 flex-col',
        height && 'h-(--height) [&>li]:flex-1',
        across && '@regular:grid @regular:grid-cols-3 @regular:gap-x-6',
      )}
      style={height ? vars({ '--height': `${height}px` }) : undefined}
    >
      {sources.map((source) => (
        <li key={source.id} className="flex min-w-0 items-center">
          <Link
            {...listLink(source.id)}
            data-source={source.id}
            className="flex min-w-0 flex-1 items-baseline justify-between gap-2 rounded-md px-1 py-1 focus-ring hover:bg-muted pointer-coarse:min-h-11 pointer-coarse:items-center"
          >
            <span className={cn('min-w-0 text-sm break-words', source.came === 0 && 'text-muted-foreground')}>
              {source.name}
            </span>
            <span className={cn('text-sm font-semibold tabular-nums', source.came === 0 && 'text-muted-foreground')}>
              {format.number(source.came)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}
