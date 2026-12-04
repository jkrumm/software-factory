import { CaretLineLeftIcon, CaretLineRightIcon, TextAaIcon } from '@phosphor-icons/react'
import type { ReactNode } from 'react'
import type { SectionProps } from 'basalt-ui/page'
import { Button, Pressable } from 'basalt-ui/ui/button'
import { Segmented, SegmentedItem } from 'basalt-ui/ui/segmented'
import { READING_LABEL, READING_SIZES, type ReadingSize } from '@/lib/reading'
import { cn } from 'basalt-ui/core/cn'

/**
 * The sizes of the artifact page's panes, in px. Contents never narrows below the width where a 12-character word fits
 * unbroken (about 100 px of text at the entries' size, plus the padding); Comments never below a readable comment line;
 * the document never below a column that still holds a table.
 */
export const PANE = {
  document: 420,
  contentsMin: 176,
  contentsDefault: 240,
  commentsMin: 288,
  rail: 40,
} as const

/** The key under which a browser remembers the panes' sizes; the layout of two panes and of three are kept apart. */
export const PANES_KEY = 'console-artifact-panes'

/** A pane's own control (fold it away) as the controls of the pane's Section, at the end of its title row. */
export const paneControls = (action: ReactNode): SectionProps['controls'] =>
  action === undefined || action === null ? undefined : { kind: 'controls-slot', count: 1, render: () => action }

/** A pane's own control: it folds the pane into its rail. */
export function CollapseButton({
  label,
  onClick,
  side,
}: {
  label: string
  onClick: () => void
  side: 'left' | 'right'
}) {
  const Icon = side === 'left' ? CaretLineLeftIcon : CaretLineRightIcon
  return (
    <Button
      type="button"
      variant="ghost"
      shape="icon"
      size="sm"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="shrink-0"
    >
      <Icon aria-hidden="true" />
    </Button>
  )
}

/** A collapsed pane: a narrow strip with its name written upright, one click from open. */
export function Rail({
  label,
  count,
  icon,
  onExpand,
  className,
}: {
  label: string
  count?: number
  icon: ReactNode
  onExpand: () => void
  className?: string
}) {
  return (
    <div className="grid min-h-0 flex-1">
      <Pressable
        type="button"
        aria-label={`Show ${label}`}
        title={`Show ${label}`}
        onClick={onExpand}
        className="group w-full"
      >
        <span
          className={cn(
            'flex h-full flex-col items-center gap-3 py-4 text-muted-foreground transition-colors group-hover:bg-accent group-hover:text-foreground',
            className,
          )}
        >
          {icon}
          <span className="pane-rail-label flex items-center gap-2 font-heading text-sm font-semibold tracking-tight">
            {label}
            {count === undefined ? null : <span className="font-normal tabular-nums">{count}</span>}
          </span>
        </span>
      </Pressable>
    </div>
  )
}

/** The size of the letter that stands for each step, so the three read as small, default and large at a glance. */
const STEP_LETTER: Record<ReadingSize, string> = { smaller: 'text-xs', default: 'text-sm', larger: 'text-lg' }

/** The reading size as three steps in the header: smaller, default, larger. */
export function ReadingSizeControl({ size, onChange }: { size: ReadingSize; onChange: (next: ReadingSize) => void }) {
  return (
    <div className="flex items-center gap-1.5">
      <TextAaIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
      {/* oxlint-disable-next-line basalt/control-home -- a device preference (lib/reading.ts, a persisted store) switched in the artifact's own header, not a filter: the three steps read as one segmented switch */}
      <Segmented<ReadingSize> size="sm" aria-label="Reading size" value={size} onValueChange={onChange}>
        {READING_SIZES.map((step) => (
          <SegmentedItem key={step} value={step} aria-label={READING_LABEL[step]} title={READING_LABEL[step]}>
            <span aria-hidden="true" className={cn('font-semibold leading-none', STEP_LETTER[step])}>
              A
            </span>
          </SegmentedItem>
        ))}
      </Segmented>
    </div>
  )
}
