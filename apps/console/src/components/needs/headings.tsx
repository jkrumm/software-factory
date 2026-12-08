import { cn } from 'basalt-ui/core/cn'
import { Section } from 'basalt-ui/page'
import type { ReactNode } from 'react'
import { infoOf, type InfoWord } from '@/components/kit'

/** A group of the list under its quiet heading: its words, its count and the word's definition. */
export function NeedGroup({
  label,
  count,
  hint,
  children,
}: {
  label: string
  count: number
  hint: InfoWord
  children: ReactNode
}) {
  return (
    <Section title={label} summary={String(count)} info={infoOf(hint)} headingLevel={3}>
      {children}
    </Section>
  )
}

/** A field of an item under its quiet label, an h4 below the item's own title. */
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
    <div className={cn('min-w-0', className)}>
      <Section title={label} headingLevel={4} {...(hint ? { info: infoOf(hint) } : {})}>
        <div className="grid gap-1">{children}</div>
      </Section>
    </div>
  )
}
