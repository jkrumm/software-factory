import { cn } from 'basalt-ui/core/cn'
import { Meter } from 'basalt-ui/ui/meter'
import { useState } from 'react'
import { ChartTooltip } from './chart-frame'
import { LEAST_SHARE } from './meter-bar'
import type { Tone } from './tone'

export interface Segment {
  key: string
  label: string
  value: number
  /** The state's tone from the caller's explicit map (`LOZENGE_TONES`), the same tone the state has everywhere. */
  tone: Tone
  /** The tone at part strength: the second part of a tone in one bar (Checking beside In work) */
  faint?: boolean
}

export interface SegmentBarProps {
  /** The parts in order from the left; a zero part draws nothing and stays in the tooltip. */
  segments: Segment[]
  /** The value of a full bar; default the sum, so the bar always fills. A shared scale makes rows comparable. */
  scale?: number
  /** What the bar shows, for the accessible name ("Open Issues of argo"). */
  name: string
  className?: string
}

/**
 * A thin horizontal bar split into parts, each in its state's tone: basalt-ui's `Meter` in its parts form with no
 * readout. Hover shows every part with its count; the accessible name lists them. A neutral part is graphite.
 */
export function SegmentBar({ segments, scale, name, className }: SegmentBarProps) {
  const [shown, setShown] = useState(false)
  const total = segments.reduce((sum, s) => sum + s.value, 0)
  const full = Math.max(scale ?? total, total, 1)
  const words = segments.map((s) => `${s.value} ${s.label.toLowerCase()}`).join(', ')
  return (
    // the hover target is 24 px tall around the thin bar
    <div
      className={cn('relative flex h-6 w-full min-w-0 items-center', className)}
      onPointerEnter={() => setShown(true)}
      onPointerLeave={() => setShown(false)}
    >
      <Meter
        sentence={`${name}: ${words}`}
        parts={segments.map((s) => ({
          label: s.label,
          value: s.value > 0 ? Math.max(full * LEAST_SHARE, s.value) : 0,
          tone: s.tone,
          quiet: s.faint === true || s.tone === 'neutral',
        }))}
        max={full}
        common="neutral"
        caption=""
      />
      {shown ? (
        <ChartTooltip
          row={{ value: `${total} open`, label: name, lines: segments.map((s) => `${s.label} ${s.value}`) }}
          left="50%"
        />
      ) : null}
    </div>
  )
}
