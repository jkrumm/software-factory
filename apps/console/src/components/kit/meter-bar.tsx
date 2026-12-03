import { Meter } from 'basalt-ui/ui/meter'
import type { Tone } from './tone'

/** A share above zero is drawn at least this wide, so a few percent of a short bar is still seen. */
const LEAST_SHARE = 0.02

/**
 * The bar alone, for a place that carries its own label and figure: basalt-ui's `Meter` in its parts form with one part
 * and no readout, which its scale form always writes. Decorative. Neutral is graphite, every other tone is full.
 */
export function MeterBar({ value, tone, className }: { value: number; tone: Tone; className?: string }) {
  const share = value > 0 ? Math.max(LEAST_SHARE, Math.min(1, value)) : 0
  return (
    <Meter
      aria-hidden="true"
      data-tone={tone}
      sentence="Share of the ceiling"
      parts={[{ label: 'Used', value: share, tone }]}
      max={1}
      common="neutral"
      caption=""
      className={className}
    />
  )
}
