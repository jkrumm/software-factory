import { CaretRightIcon } from '@phosphor-icons/react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import type { ReactNode } from 'react'

export interface FoldProps {
  title: string
  /** Shown beside the title. */
  count?: number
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
 * ring reach past its edge, and basalt's panel clips them.
 */
export function Fold({ title, count, open, onOpenChange, defaultOpen = false, children, className }: FoldProps) {
  return (
    <Collapsible
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={(next) => onOpenChange?.(next)}
      className={className === undefined ? 'min-w-0' : `min-w-0 ${className}`}
    >
      <CollapsibleTrigger className="group flex w-full">
        <span className="flex w-full items-center gap-2 border-b py-2 text-left text-md leading-normal font-semibold tracking-tight transition-colors group-hover:bg-accent">
          <CaretRightIcon
            weight="bold"
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90 motion-reduce:transition-none"
          />
          <span className="min-w-0 flex-1 truncate">{title}</span>
          {count === undefined ? null : (
            <span className="shrink-0 text-sm font-normal text-muted-foreground tabular-nums">{count}</span>
          )}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent keepMounted className="h-auto overflow-visible">
        <div className="pt-3">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  )
}
