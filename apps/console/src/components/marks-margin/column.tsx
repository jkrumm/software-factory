import { type CSSProperties, type ReactNode, useEffect, useState } from 'react'
import { vars } from 'basalt-ui/core/cn'
import { MARK_GAP, stackMarks } from '@/lib/doc-marks'

/** What a placed part of the column is given: where it stands, and the measure its height is read by. */
export interface Placed {
  ref: (element: HTMLElement | null) => void
  style: CSSProperties
  className: string
}

export interface ColumnPart {
  id: string
  /** the height of its place, from the column's top; 0: on top */
  want: number
  /** its height before it is measured */
  height: number
  render: (placed: Placed) => ReactNode
}

const PLACE = 'absolute inset-x-3 top-(--top)'

/**
 * The margin beside a document: each part at the height of its place, pushed down where two would touch, the `held` one
 * keeping its height (`lib/doc-marks.ts`). The parts keep the order they are given in, so `head` stays on top and
 * `cards` are one list.
 */
export function MarkColumn({
  head,
  cards,
  tail,
  held,
  minHeight = 0,
}: {
  head?: ColumnPart | undefined
  cards: readonly ColumnPart[]
  /** under the last card: the fold of the seen ones, or a hint where there is none */
  tail: ReactNode
  held: string | null
  /** at least as tall as this (the document of a frame, whose scroll the column follows) */
  minHeight?: number
}) {
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map())
  const [observer] = useState(
    () =>
      new ResizeObserver((entries) => {
        setHeights((was) => {
          const next = new Map(was)
          let changed = false
          for (const { target } of entries) {
            const id = (target as HTMLElement).dataset.stack ?? (target as HTMLElement).dataset.annotation
            const height = (target as HTMLElement).offsetHeight
            if (id === undefined || next.get(id) === height) continue
            next.set(id, height)
            changed = true
          }
          return changed ? next : was
        })
      }),
  )
  useEffect(() => () => observer.disconnect(), [observer])
  const [measure] = useState(() => (element: HTMLElement | null) => {
    if (!element) return
    observer.observe(element)
    return () => observer.unobserve(element)
  })

  const parts = head ? [head, ...cards] : [...cards]
  const heightOf = (part: ColumnPart) => heights.get(part.id) ?? part.height
  const tops = stackMarks(
    parts.map((part) => ({ id: part.id, want: part.want, height: heightOf(part) })),
    held,
  )
  const end = Math.max(0, ...parts.map((part) => (tops.get(part.id) ?? 0) + heightOf(part) + MARK_GAP))
  const placed = (top: number): Placed => ({ ref: measure, className: PLACE, style: vars({ '--top': `${top}px` }) })

  return (
    <div
      className="relative h-(--column) min-w-0"
      style={vars({ '--column': `${Math.max(end + (tail === null ? 0 : 72), minHeight)}px` })}
    >
      {head?.render(placed(tops.get(head.id) ?? 0))}
      <ul>{cards.map((card) => card.render(placed(tops.get(card.id) ?? 0)))}</ul>
      {tail === null ? null : (
        <div className={PLACE} style={vars({ '--top': `${end}px` })}>
          {tail}
        </div>
      )}
    </div>
  )
}
