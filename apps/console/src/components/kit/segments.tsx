import { cn } from 'basalt-ui/core/cn'
import { Segmented, SegmentedItem } from 'basalt-ui/ui/segmented'

export interface SegmentsProps<T extends string> {
  /** The group's accessible name ("Window"). */
  label: string
  choices: readonly { key: T; label: string; /** a hover title: what the choice keeps */ hint?: string }[]
  value: T
  onChange: (key: T) => void
  className?: string
}

/** basalt-ui's segmented control: one pressed button per choice, never a link (the choice is the screen's own state, not the URL's). */
export function Segments<T extends string>({ label, choices, value, onChange, className }: SegmentsProps<T>) {
  return (
    // the caller's classes place a box around the control, which owns its own height and display
    <div className={cn('flex min-w-0', className)}>
      {/* oxlint-disable-next-line basalt/control-home -- an adapter: the value and its place are the caller's (the Projects toolbar's own state), neither a form field nor a URL filter */}
      <Segmented<T> size="sm" aria-label={label} value={value} onValueChange={onChange}>
        {choices.map((choice) => (
          <SegmentedItem key={choice.key} value={choice.key} title={choice.hint}>
            {choice.label}
          </SegmentedItem>
        ))}
      </Segmented>
    </div>
  )
}
