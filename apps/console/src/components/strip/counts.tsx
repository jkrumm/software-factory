import { Link } from '@tanstack/react-router'
import { REASON_COUNTS, type ReasonCount } from '@software-factory/contract'
import { useFlow } from '@/lib/queries'
import { countLabel, reasonsOf, reasonWords } from '@/lib/standing'
import { cn } from '@/lib/utils'

/** What each count means, for the hover. */
const DEFINITION = {
  notStarted: 'No lead has begun the Issue.',
  inWork: 'A lead has the Issue: it runs, or waits on a named reason.',
  checking: 'Shipped and deployed; the watch is on.',
} as const satisfies Record<ReasonCount, string>

/**
 * Not started, In work and Checking Issues, counted once for the whole console (`FlowModel.work`): each a link to the Overview
 * filtered to that count. In work says how many of them run, and Not started and In work name their largest reasons beside
 * the number. The lamp is lit on In work while a lead runs. Checking comes last and quieter.
 */
export function Counts() {
  const flow = useFlow().data
  const work = flow?.work
  const reasons = flow ? reasonsOf(flow) : null
  return (
    <nav
      aria-label="Issues in flight"
      className="no-scrollbar flex min-w-0 flex-1 basis-0 items-center gap-x-0.5 overflow-x-auto sm:gap-x-1 min-[1280px]:flex-none min-[1280px]:basis-auto min-[1280px]:overflow-visible"
    >
      {REASON_COUNTS.map((key) => {
        const count = work?.[key]
        const label = countLabel(key)
        const share = key === 'inWork' && work ? `${work.running} running` : null
        const why = reasons && key !== 'checking' && count ? reasonWords(reasons[key], 1) : ''
        const all = reasons && key !== 'checking' ? reasonWords(reasons[key], Number.POSITIVE_INFINITY) : ''
        return (
          <Link
            key={key}
            title={`${count ?? '-'} ${label}. ${DEFINITION[key]}${share ? ` ${share}.` : ''}${all ? ` By reason: ${all}.` : ''}`}
            to="/"
            search={{ state: key } as never}
            className={cn(
              'inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1 text-xs sm:gap-1.5 sm:px-1.5 whitespace-nowrap text-muted-foreground tabular-nums outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
              key === 'checking' && 'opacity-70',
            )}
          >
            {/* only In work has a lamp, lit while a lead runs; the slot is kept on all three so the figures line up */}
            <span
              aria-hidden="true"
              className={cn(
                'size-2 rounded-full max-sm:hidden',
                key === 'inWork' && work?.running ? 'bg-good' : 'bg-transparent',
              )}
            />
            <span className="min-w-[1ch] text-right text-[13px] font-semibold text-foreground">{count ?? '-'}</span>{' '}
            <span>
              {label.toLowerCase()}
              {share ? <span data-part="share"> ({share})</span> : null}
              {why ? <span className="max-[1499px]:hidden">:</span> : null}
            </span>
            {why ? (
              <span data-part="reasons" className="max-w-[24ch] truncate max-[1499px]:hidden">
                {why}
              </span>
            ) : null}
          </Link>
        )
      })}
    </nav>
  )
}
