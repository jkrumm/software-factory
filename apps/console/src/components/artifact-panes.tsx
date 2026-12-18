import { CaretLineLeftIcon, CaretLineRightIcon } from '@phosphor-icons/react'
import type { ReactNode } from 'react'
import type { SectionProps } from 'basalt-ui/page'
import { Button, Pressable } from 'basalt-ui/ui/button'
import { Segmented, SegmentedItem } from 'basalt-ui/ui/segmented'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { READING_LABEL, READING_SIZES, type ReadingSize } from '@/lib/reading'
import { cn } from 'basalt-ui/core/cn'

/**
 * The sizes of the artifact page's panes, in px. Contents is a dense list of one-line entries (a long title is cut, the
 * full text on hover), so it narrows to 160; Comments never below a readable comment line; the document never below a
 * column that still holds a table.
 */
export const PANE = {
  document: 420,
  contentsMin: 160,
  contentsDefault: 200,
  commentsMin: 288,
  commentsDefault: 352,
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
    <Tooltip label={label}>
      <Button
        type="button"
        variant="ghost"
        shape="icon"
        size="sm"
        aria-label={label}
        onClick={onClick}
        className="shrink-0"
      >
        <Icon aria-hidden="true" />
      </Button>
    </Tooltip>
  )
}

/** A collapsed pane: a narrow strip with its name written upright, one click from open. */
export function Rail({
  label,
  count,
  icon,
  onExpand,
}: {
  label: string
  count?: number
  icon: ReactNode
  onExpand: () => void
}) {
  return (
    <div className="grid min-h-0 flex-1">
      <Tooltip label={`Show ${label}`}>
        <Pressable type="button" aria-label={`Show ${label}`} onClick={onExpand} className="group w-full">
          <span className="flex h-full flex-col items-center gap-3 py-4 text-muted-foreground transition-colors group-hover:bg-accent group-hover:text-foreground">
            {icon}
            <span className="pane-rail-label flex items-center gap-2 font-heading text-sm font-semibold tracking-tight">
              {label}
              {count === undefined ? null : <span className="font-normal tabular-nums">{count}</span>}
            </span>
          </span>
        </Pressable>
      </Tooltip>
    </div>
  )
}

/** The size of the letter that stands for each step, so the three read as small, default and large at a glance. */
const STEP_LETTER: Record<ReadingSize, string> = { smaller: 'text-xs', default: 'text-sm', larger: 'text-lg' }

/** The reading size as three steps, in the Aa menu of the artifact header: smaller, default, larger. */
export function ReadingSizeControl({ size, onChange }: { size: ReadingSize; onChange: (next: ReadingSize) => void }) {
  return (
    <div className="flex items-center gap-1.5">
      {/* oxlint-disable-next-line basalt/control-home -- a device preference (lib/reading.ts, a persisted store) switched in the artifact's own header, not a filter: the three steps read as one segmented switch; no basalt-ui gap */}
      <Segmented<ReadingSize> aria-label="Reading size" value={size} onValueChange={onChange}>
        {READING_SIZES.map((step) => (
          <Tooltip key={step} label={READING_LABEL[step]}>
            <SegmentedItem value={step} aria-label={READING_LABEL[step]}>
              <span aria-hidden="true" className={cn('font-semibold leading-none', STEP_LETTER[step])}>
                A
              </span>
            </SegmentedItem>
          </Tooltip>
        ))}
      </Segmented>
    </div>
  )
}
