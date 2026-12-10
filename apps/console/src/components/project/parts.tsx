import type { ReactNode } from 'react'
import { cn } from 'basalt-ui/core/cn'
import type { SwatchColor } from 'basalt-ui/ui/status'
import type { Tone } from '@/components/kit/tone'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Table as StaticTable, TableBody, TableHeader, TableRow } from 'basalt-ui/ui/table'

/** The look of a project's tables: a card step with hairlines between rows, scrolling inside itself when too narrow. */
export const TH = 'px-3 py-2 text-left text-xs font-medium text-muted-foreground'
export const TD = 'px-3 py-2 align-top'
export const NUM = 'text-right tabular-nums'
/** A column that a narrow pane folds under the row's title (the table `wraps`). */
export const WIDE_CELL = 'hidden @regular:table-cell'
/** The lamp beside an answer, in the colour of its tone; unlit where nothing is known. */
export const LAMP: Record<Tone, SwatchColor> = {
  good: 'var(--basalt-good)',
  warn: 'var(--basalt-warn)',
  bad: 'var(--basalt-bad)',
  accent: 'var(--basalt-brand)',
  neutral: 'var(--basalt-ink-faint)',
}

export const LINK =
  'rounded-sm outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:underline'

/** `wraps`: its words break to the pane's width instead of scrolling sideways, for a table that folds on a phone. */
export function Table({
  label,
  head,
  children,
  wraps = false,
}: {
  label: string
  head: ReactNode
  children: ReactNode
  wraps?: boolean
}) {
  const table = (
    <StaticTable aria-label={label} size="sm">
      <TableHeader>
        <TableRow>{head}</TableRow>
      </TableHeader>
      <TableBody>{children}</TableBody>
    </StaticTable>
  )
  if (wraps) return table
  return (
    <ScrollArea orientation="horizontal" aria-label={`${label} scroll area`}>
      {table}
    </ScrollArea>
  )
}

/** Machine words (commands, probe names, shas): mono, breaking anywhere. */
export function Mono({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('font-mono text-xs wrap-anywhere', className)}>{children}</span>
}

/** One quiet sentence where a list has nothing to show. */
export function None({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>
}
