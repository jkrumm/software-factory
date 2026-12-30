import { cn } from 'basalt-ui/core/cn'
import type { LiveStatus } from '@/lib/live-status'

// the shape says it beside the color: a disc while live, a ring while late, a square while offline
const SHAPES: Record<LiveStatus['tone'], string> = {
  // oxlint-disable-next-line basalt/tw-off-law -- Status draws a disc alone, and this sign has no word beside it while all is well; no basalt-ui gap
  good: 'size-2 rounded-full bg-good',
  // oxlint-disable-next-line basalt/tw-off-law -- the ring of a late screen, a shape Status does not draw; no basalt-ui gap
  warn: 'size-2.5 rounded-full border-2 border-warn',
  // oxlint-disable-next-line basalt/tw-off-law -- the square of an offline screen, a shape Status does not draw; no basalt-ui gap
  bad: 'size-2 bg-bad',
}

export function Dot({ tone }: { tone: LiveStatus['tone'] }) {
  return <span aria-hidden="true" data-dot={tone} className={cn('shrink-0', SHAPES[tone])} />
}
