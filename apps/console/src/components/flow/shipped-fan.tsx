import { BAND, COUNT } from '@/components/flow/frame'
import { Link } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import type { Shipped } from '@/lib/flow-picture'
import { format } from '@/lib/format'
import { listOf } from '@/lib/shipped'

/** The height of a name's row, as `h-6` and, by touch, `h-11` draw it: the ribbons end at its middle. */
const rowHeight = (): number => (matchMedia('(pointer: coarse)').matches ? 44 : 24)
/** The px between the band's end and the names, which the ribbons cross. */
const FAN = 48

/** A ribbon `high` where it leaves the band and `end` where it meets its name. */
const ribbon = (from: number, to: number, high: number, end: number): string =>
  `M0,${from} C${FAN / 2},${from} ${FAN / 2},${to} ${FAN},${to} V${to + end} C${FAN / 2},${to + end} ${FAN / 2},${from + high} 0,${from + high} Z`

/** What shipped in the last day, fanned out to who can see it: each ribbon as wide as its count. */
export function Outs({ shipped, old, scale }: { shipped: Shipped; old: boolean; scale: number }) {
  const { total } = shipped
  const outs = shipped.outs ?? []
  const row = rowHeight()
  // each ribbon leaves the band under the ones before it
  const ribbons = outs.map((out, i) => {
    const high = Math.max(1.5, out.count * scale)
    const from = outs.slice(0, i).reduce((all, one) => all + one.count, 0) * scale
    // no taller than its row there, so a large group still ends at its own name
    const end = Math.min(high, row - 4)
    const to = i * row + (row - end) / 2
    return { id: out.id, d: ribbon(from, to, high, end), loud: i < 2 }
  })
  return (
    <div className={cn('relative', old && 'opacity-60')}>
      <div className="flex h-12 flex-col justify-end pb-1 pl-2">
        <p className="flex items-baseline gap-1.5 text-sm">
          <Link
            {...listOf({ window: '24h' })}
            className="rounded-sm focus-ring hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
          >
            Shipped
          </Link>
          <span className="text-xl font-semibold tabular-nums">{total === null ? '–' : format.number(total)}</span>
        </p>
        <p className="text-xs text-muted-foreground">
          {shipped.outs === null ? 'in 24 hours; who sees it: not read' : 'in 24 hours'}
        </p>
      </div>
      {outs.length === 0 ? null : (
        <div className="flex">
          <svg aria-hidden width={FAN} height={BAND} className="shrink-0 overflow-visible">
            {ribbons.map((one) => (
              <path
                key={one.id}
                d={one.d}
                className={one.loud ? 'fill-muted-foreground/60' : 'fill-muted-foreground/25'}
              />
            ))}
          </svg>
          <ul className="flex min-w-0 flex-1 flex-col pl-2">
            {outs.map((out, i) => {
              const words = (
                <>
                  <span className="min-w-0 truncate">{out.name}</span>
                  <span className="tabular-nums">{format.number(out.count)}</span>
                </>
              )
              const look = cn(
                'flex h-6 min-w-0 items-center justify-between gap-2 text-xs pointer-coarse:h-11',
                i < 2 ? 'font-semibold' : 'text-muted-foreground',
              )
              return (
                <li key={out.id}>
                  {out.id === 'otherWork' ? (
                    <p className={look}>{words}</p>
                  ) : (
                    <Link
                      {...listOf({ window: '24h', seenBy: out.id })}
                      data-out={out.id}
                      className={cn(look, COUNT, 'no-underline hover:underline pointer-coarse:flex')}
                    >
                      {words}
                    </Link>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}
