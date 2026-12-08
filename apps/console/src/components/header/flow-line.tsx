import { Link } from '@tanstack/react-router'
import { useFormat } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import type { SizeClass } from 'basalt-ui/page'
import { Skeleton } from '@/components/kit/skeleton'
import { flowWords } from '@/lib/pulse'
import { usePulse } from '@/queries/pulse'

/** The room the line takes beside the breadcrumb at each window class; the rest of it is in the hover. */
const WIDTH = { compact: 'max-w-40', medium: 'max-w-120', expanded: 'max-w-160' } as const satisfies Record<
  SizeClass,
  string
>

/** The flow line of `GET /v1/pulse`, the link to the Pulse; the phone shows the pace alone. */
export function FlowLine({ sizeClass }: { sizeClass: SizeClass }) {
  const { data } = usePulse()
  const format = useFormat()
  if (!data) return <Skeleton height={20} width={sizeClass === 'compact' ? 112 : 280} />
  const words = flowWords(data, (at) => format.time(new Date(at), { hour: '2-digit', minute: '2-digit' }))
  return (
    <Link
      to="/"
      title={words.full}
      data-testid="flow-line"
      data-peek="off"
      className={cn(
        'flex min-w-0 items-center gap-1.5 rounded-sm text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
        WIDTH[sizeClass],
      )}
    >
      {/* a stall or an old reading is marked, so it does not read like the calm line beside the green connection dot */}
      {data.stale || data.flow.pace === 'idle' ? (
        // oxlint-disable-next-line basalt/tw-off-law -- a stall marker is a dot with no word of its own: a Status draws a word beside its dot and a dot alone never ships, so the line keeps its dot beside a truncated span
        <span aria-hidden="true" data-testid="flow-line-alert" className="size-1.5 shrink-0 rounded-full bg-warn" />
      ) : null}
      <span className="truncate">{sizeClass === 'compact' ? words.short : words.line}</span>
    </Link>
  )
}
