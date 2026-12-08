import { cn } from 'basalt-ui/core/cn'
import type { ReactNode } from 'react'
import { InfoHint, type InfoWord } from '@/components/kit'

/** The quiet line above a group of the list: its words, its count and the word's definition. The section names itself by `id`. */
export function GroupHeading({ id, label, count, hint }: { id: string; label: string; count: number; hint: InfoWord }) {
  return (
    <div className="flex items-center gap-1">
      {/* oxlint-disable-next-line basalt/primitive-bypass -- a muted group label under the larger Intake line, whose id names its section; Section draws a title-size heading with an id of its own; upstream:5764 */}
      <h2 id={id} className="text-sm font-medium text-muted-foreground">
        {label} <span className="tabular-nums">{count}</span>
      </h2>
      <InfoHint word={hint} />
    </div>
  )
}

/** A field of an item under its small label in capitals, an h4 below the item's own title. */
export function Labelled({
  label,
  hint,
  className,
  children,
}: {
  label: string
  hint?: InfoWord
  className?: string
  children: ReactNode
}) {
  return (
    <section className={cn('grid gap-1', className)}>
      {/* oxlint-disable-next-line basalt/primitive-bypass -- a field label in capitals at level 4; Section draws only an h2 or h3 at title size; upstream:5764 */}
      <h4 className="flex items-center gap-0.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {label}
        {hint ? <InfoHint word={hint} /> : null}
      </h4>
      {children}
    </section>
  )
}
