import type { ControlsSlot } from 'basalt-ui/controls'
import { cn } from 'basalt-ui/core/cn'
import { Page as BasaltPage, PageBar, type PageAction, type PageBarProps, useSizeClass } from 'basalt-ui/page'
import type { ReactNode } from 'react'
import { Skeleton } from '@/components/kit/skeleton'

export { EmptyState } from '@/components/kit/empty-state'

/**
 * A screen's page bar and the note under it. The shell names the screen in its breadcrumb (`title`) and the bar holds the
 * screen's filters; a screen has no sentence of its own under them. `compact` tightens the space under the bar (a screen
 * that fills the viewport). `loading` holds the note's line with a skeleton, so the content below does not move when
 * the note arrives.
 */
export function PageHeader({
  title,
  note,
  compact,
  loading,
  controls,
  parent,
  actions,
  holdBar,
}: {
  title: string
  note?: string
  compact?: boolean
  loading?: boolean
  /** the screen's filters: `filterSlot([...])` */
  controls?: ControlsSlot<'page' | 'global'>
  parent?: PageBarProps['parent']
  actions?: readonly [PageAction?, PageAction?]
  /** a screen with filters, still loading: their bar's height is held, so the content does not move when it comes */
  holdBar?: boolean
}) {
  const empty = !loading && !note
  // a band of actions alone: the gutter under its rule is the space the content needs, so no second one is added
  const bandOnly = empty && actions && !controls && !parent && !holdBar
  return (
    // oxlint-disable-next-line basalt/page-root -- a page header, not a page: it is drawn inside Page, which holds the bar; no basalt-ui gap
    <>
      <PageBar
        title={title}
        {...(controls ? { controls } : {})}
        {...(parent ? { parent } : {})}
        {...(actions ? { actions } : {})}
      />
      {holdBar ? <div aria-hidden data-testid="page-bar-held" className="h-11 border-b" /> : null}
      {/* the space under the band is its own padding: the page's column has no gap to give it */}
      {bandOnly ? null : (
        <header
          className={cn(
            compact ? 'flex flex-wrap items-baseline gap-x-3 gap-y-0.5 pb-3' : 'flex flex-col gap-1 pb-6',
            empty && 'pb-4',
            (controls || actions || parent || holdBar) && !empty && 'pt-4',
          )}
        >
          {loading ? <Skeleton height={20} width={compact ? 160 : 144} /> : null}
          {loading && compact ? (
            <div className="w-full @regular:hidden">
              <Skeleton height={20} width="60%" />
            </div>
          ) : null}
          {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
        </header>
      )}
    </>
  )
}

/** `fluid` takes the content area's width with no cap (a card grid); `wide` caps at the 2xl screen; `full` fills the content area and its height from 1200 px up (a canvas such as the Chain). */
export function Page({
  children,
  wide,
  full,
  fluid,
}: {
  children: ReactNode
  wide?: boolean
  full?: boolean
  fluid?: boolean
}) {
  const fill = useSizeClass() === 'expanded' && full === true
  const width = full || fluid ? '' : `mx-auto ${wide ? 'max-w-screen-2xl' : 'max-w-4xl'}`
  return (
    <BasaltPage {...(fill ? { fill: { min: 704 } } : {})}>
      {/* `relative` makes this the containing block of an absolute descendant (a chart's sr-only table), so `main` clips it
          and the document never scrolls; the side padding adds to the shell's gutter (8 px on a phone) */}
      <div
        className={`relative w-full min-w-0 ${width} ${full ? 'flex flex-col' : ''} ${fill ? 'h-full px-4 py-4' : 'px-2 @wide:px-0'}`}
      >
        {children}
      </div>
    </BasaltPage>
  )
}
