import { CaretRightIcon } from '@phosphor-icons/react'
import { cn } from 'basalt-ui/core/cn'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import type { ReactNode } from 'react'

export interface FoldProps {
  title: string
  /** Shown beside the title. */
  count?: number
  /** A quiet line after the title that wraps under it where there is no room: what is inside, read without opening. */
  summary?: ReactNode
  /** A fold inside a section: a quiet small title that does not compete with the section's heading. */
  quiet?: boolean
  /** Controlled: with `open`, the parent owns the state and hears `onOpenChange`. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Uncontrolled: the state it starts in. */
  defaultOpen?: boolean
  children: ReactNode
  className?: string
}

/**
 * basalt's collapsible with the Console's header: a full-width row with a caret that turns when open, and a count. The
 * panel stays at its own height and does not clip, so it does not animate: a chart's tooltip, a card's shadow and a focus
 * ring reach past its edge. The starting and ending styles hold that height too: from basalt's zero the panel stayed empty
 * for half the transition, then jumped and moved what sits below it away from a click.
 */
export function Fold({
  title,
  count,
  summary,
  quiet,
  open,
  onOpenChange,
  defaultOpen = false,
  children,
  className,
}: FoldProps) {
  return (
    <Collapsible
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={(next) => onOpenChange?.(next)}
      className={className === undefined ? 'min-w-0' : `min-w-0 ${className}`}
    >
      <CollapsibleTrigger className="group flex w-full">
        <span
          className={cn(
            'flex w-full items-center gap-2 border-b py-2 text-left leading-normal transition-colors group-hover:bg-accent',
            quiet ? 'text-sm text-muted-foreground' : 'text-md font-semibold tracking-tight',
          )}
        >
          <CaretRightIcon
            weight="bold"
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90 motion-reduce:transition-none"
          />
          {summary === undefined ? (
            <span className="min-w-0 flex-1 truncate">{title}</span>
          ) : (
            <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
              <span>{title}</span>
              <span className="text-sm font-normal text-muted-foreground tabular-nums">{summary}</span>
            </span>
          )}
          {count === undefined ? null : (
            <span className="shrink-0 text-sm font-normal text-muted-foreground tabular-nums">{count}</span>
          )}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent
        keepMounted
        className="h-auto overflow-visible data-ending-style:h-auto data-starting-style:h-auto"
      >
        <div className="pt-3">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  )
}
