import type { HeadAction, HeadActions } from 'basalt-ui/cards'
import type { ControlsSlot } from 'basalt-ui/controls'
import { cn } from 'basalt-ui/core/cn'
import { Page as BasaltPage, PageBar, type PageBarProps, PageSummary } from 'basalt-ui/page'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { type ComponentProps, type ReactNode, use } from 'react'
import { PaneContext } from '@/lib/pane'

export { EmptyState } from '@/components/kit/empty-state'

type AnswerFacts = NonNullable<ComponentProps<typeof PageSummary>['facts']>

/** The acts a head draws, at most three; none is no act at all. */
export const headActs = ([first, second, third]: readonly HeadAction[]): HeadActions | undefined =>
  first && [first, second, third]

/**
 * What a page, a panel or a document says first: the answer as one sentence, one line of facts under it and its acts at the
 * right end. The words are made by code from the read of the page (`lib/answers.ts` for the pages with no words of their own).
 * `loading` holds the height of both lines.
 */
export function Answer({
  sentence,
  facts = [],
  aside,
  actions,
  loading,
  old,
  testId,
}: {
  sentence?: ReactNode
  facts?: AnswerFacts
  /** right behind the sentence: the sign that asks about it */
  aside?: ReactNode
  actions?: HeadActions | undefined
  loading?: boolean
  /** an old reading: its words are grey */
  old?: boolean
  testId?: string
}) {
  if (loading) return <PageSummary size="page" phase="loading" facts={[]} />
  return (
    <PageSummary
      size="page"
      sentence={
        <span data-testid={testId} className={cn('wrap-anywhere', old && 'text-muted-foreground')}>
          {sentence}
        </span>
      }
      facts={facts}
      {...(aside === undefined ? {} : { aside })}
      {...(actions === undefined ? {} : { actions })}
    />
  )
}

/** What stands in a page's tool row: its tabs at the left; the search, the filters and the period at the right. */
export type Tools<K extends string = string> = Pick<
  PageBarProps<K>,
  'tabs' | 'search' | 'controls' | 'settings' | 'actions'
>

/** The tabs of a tool row that are addresses: `LINK_TAB` on each link; the open one carries `aria-current`. */
export const linkTabs = (label: string, links: ReactNode, testId?: string): ControlsSlot => ({
  kind: 'controls-slot',
  count: 1,
  render: () => (
    <nav aria-label={label} data-testid={testId} className="flex min-w-0">
      <ScrollArea orientation="horizontal" ref={showCurrent}>
        <div className="flex gap-1">{links}</div>
      </ScrollArea>
    </nav>
  ),
})

/** A tool row with no tabs is as high as one with them, so every first section starts at the same line. */
const NO_TABS: ControlsSlot = {
  kind: 'controls-slot',
  // a slot that counts none is not drawn at all
  count: 1,
  render: () => <span aria-hidden className="hidden h-8 @regular:block" />,
}

/** The open one stands in view when the page opens, also at the far end of a phone's row. */
function showCurrent(row: HTMLElement | null) {
  const current = row?.querySelector('[aria-current]')
  if (!row || !current) return
  const past = current.getBoundingClientRect().right - row.getBoundingClientRect().right
  // the next name shows its start, so that the row reads as more
  if (past > 0) row.scrollLeft += past + 40
}

export const LINK_TAB =
  'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-ctrl border border-transparent px-2.5 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors focus-ring hover:bg-accent pointer-coarse:h-11 aria-[current]:border-border aria-[current]:bg-accent aria-[current]:text-foreground'

/**
 * The one head of a page: its `Answer` 24 px under the header, then its tool row. The first section starts at 144 px, with a
 * tool row at 192. `title` is the name in the header and of the window. Beside a chat the header and the tabs are the
 * chat's, so the pane keeps the answer and the filters.
 */
export function PageHead<K extends string>({
  title,
  parent,
  tools,
  children,
}: {
  title: string
  parent?: PageBarProps['parent']
  tools?: Tools<K>
  /** the `Answer`; none where an open document or an empty state says it */
  children?: ReactNode
}) {
  if (use(PaneContext) !== null) {
    const filters = tools?.controls?.render()
    return (
      // oxlint-disable-next-line basalt/page-root -- a head inside a chat's pane, no page: no basalt-ui gap
      <>
        <div className="flex min-w-0 flex-col gap-4 pb-4">
          {children}
          {filters ? <div className="flex flex-wrap items-center justify-end gap-2">{filters}</div> : null}
        </div>
      </>
    )
  }
  return (
    // oxlint-disable-next-line basalt/page-root -- a page's head, drawn inside Page, which holds the bar; no basalt-ui gap
    <>
      {children ? (
        <div
          data-testid="page-head"
          // oxlint-disable-next-line basalt/viewport-keyed -- goes with the page's gutter, which changes at the window's width; upstream:issue_12788
          className={cn('box-content min-h-14 min-w-0', tools ? 'pb-6 md:pb-8' : 'pb-2 md:pb-4')}
        >
          {children}
        </div>
      ) : null}
      <PageBar title={title} {...(parent ? { parent } : {})} {...(tools ? { tabs: NO_TABS, ...tools } : {})} />
    </>
  )
}

/** A page takes the whole width; `fill` gives it the height too, and its panes scroll (an open document). */
export function Page({ children, fill }: { children: ReactNode; fill?: boolean }) {
  if (use(PaneContext) !== null) return <div className="relative w-full min-w-0">{children}</div>
  if (fill) return <BasaltPage fill>{children}</BasaltPage>
  return (
    <BasaltPage>
      {/* `relative` makes this the containing block of an absolute descendant (a chart's sr-only table), so `main` clips it
          and the document never scrolls */}
      {/* at the 16 px gutter the tool row keeps no room under its line, so the gap gives it; the head takes it back above */}
      {/* oxlint-disable-next-line basalt/viewport-keyed -- goes with the page's gutter, which changes at the window's width; upstream:issue_12788 */}
      <div className="relative flex w-full min-w-0 flex-col gap-2 md:block">{children}</div>
    </BasaltPage>
  )
}
