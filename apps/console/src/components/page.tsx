import type { CardAction, HeadAction, HeadActions } from 'basalt-ui/cards'
import type { ControlsSlot } from 'basalt-ui/controls'
import { cn } from 'basalt-ui/core/cn'
import { Page as BasaltPage, PageBar, type PageBarProps, PageSummary } from 'basalt-ui/page'
import { useLocation } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { type ComponentProps, createContext, type ReactNode, use, useEffect } from 'react'
import { HeldHourWords } from '@/components/held-hour'
import { OfflineWords } from '@/components/offline-words'
import { screenReadAt } from '@/lib/connection'
import { keepAnswer, lastAnswer } from '@/lib/last-answer'
import { PaneContext } from '@/lib/pane'
import { usePathAbove } from '@/lib/path'
import { readWords } from '@/lib/sealed'

export { EmptyState } from 'basalt-ui/page'

type AnswerFacts = NonNullable<ComponentProps<typeof PageSummary>['facts']>

/** The acts a head draws, at most three; none is no act at all. */
export const headActs = ([first, second, third]: readonly HeadAction[]): HeadActions | undefined =>
  first && [first, second, third]

/** The act glued to the last word. On a touch screen its line keeps room for the 44 px box, or the
 * facts under it take it, and the box is lifted back to the middle of the words. */
function withMore(sentence: ReactNode, more: ReactNode): ReactNode {
  const words = typeof sentence === 'string' ? sentence : null
  const cut = words === null ? 0 : words.lastIndexOf(' ') + 1
  return (
    <>
      {words === null ? sentence : words.slice(0, cut)}
      <span className="whitespace-nowrap">
        {words?.slice(cut)}{' '}
        <span className="inline-flex h-lh items-center align-top pointer-coarse:h-11 pointer-coarse:-translate-y-1.5">
          {more}
        </span>
      </span>
    </>
  )
}

/** The page's name, under its head only: the `Answer` there is remembered, so a panel's or a sheet's never takes its place. */
const PageHeadContext = createContext<string | null>(null)

/** A head on its way: the sentence it said last and when; a page never read says its name, a panel holds both lines. */
function Waiting({ page, name }: { page: string | null; name: string | null }) {
  const now = useNow(30_000)
  const last = page === null ? undefined : lastAnswer(page)
  return (
    <div aria-busy="true" aria-label="Loading the answer" data-testid="answer-waiting">
      {last === undefined && name !== null ? (
        <PageSummary size="page" sentence={<span className="wrap-anywhere">{name}</span>} facts={[]} />
      ) : last === undefined ? (
        <PageSummary size="page" phase="loading" facts={[]} />
      ) : (
        <PageSummary
          size="page"
          sentence={<span className="wrap-anywhere text-muted-foreground">{last.sentence}</span>}
          facts={[readWords(new Date(last.at).toISOString(), now)]}
        />
      )}
    </div>
  )
}

/**
 * What a page, a panel or a document says first: the answer as one sentence, one line of facts under it and its acts at the
 * right end. The words are made by code from the read of the page (`lib/answers.ts` for the pages with no words of their own).
 * While `loading` a page's head says what it said last, greyed with its time (lib/last-answer.ts); one never
 * read before says the page's name. `kept: false`: words that are no answer, never remembered.
 */
export function Answer({
  sentence,
  facts = [],
  aside,
  more,
  actions,
  loading,
  old,
  testId,
  kept = true,
}: {
  sentence?: ReactNode
  facts?: AnswerFacts
  /** right behind the sentence: the sign that asks about it */
  aside?: ReactNode
  /** the "..." of the thing: it stands behind the last word, so a long sentence never leaves it on a line of its own */
  more?: ReactNode
  actions?: HeadActions | undefined
  loading?: boolean
  /** an old reading: its words are grey */
  old?: boolean
  testId?: string
  kept?: boolean
}) {
  const path = useLocation({ select: (location) => location.pathname })
  const name = use(PageHeadContext)
  const page = name === null ? null : path
  const words = kept && !loading && !old && typeof sentence === 'string' ? sentence : null
  useEffect(() => {
    if (page !== null && words !== null) keepAnswer(page, { sentence: words, at: screenReadAt() })
  }, [page, words])
  if (loading) return <Waiting page={page} name={name} />
  return (
    <PageSummary
      size="page"
      sentence={
        <span data-testid={testId} className={cn('wrap-anywhere', old && 'text-muted-foreground')}>
          {more === undefined ? sentence : withMore(sentence, more)}
        </span>
      }
      facts={facts}
      {...(aside === undefined ? {} : { aside })}
      {...(actions === undefined ? {} : { actions })}
    />
  )
}

/** What a page or a panel says when it has nothing to show or could not load: the head's sentence, why, one act. */
export function Missing({ says, why, action }: { says: string; why?: string | undefined; action?: CardAction }) {
  const act: HeadAction | undefined =
    action === undefined
      ? undefined
      : 'href' in action
        ? { id: 'act', label: action.label, href: action.href }
        : { id: 'act', label: action.label, run: action.onClick }
  return <Answer sentence={says} facts={why ? [why] : []} actions={headActs(act ? [act] : [])} kept={false} />
}

/** What stands in a page's tool row: its tabs at the left; the search, the filters and the period at the right. */
export type Tools<K extends string = string> = Pick<
  PageBarProps<K>,
  'tabs' | 'search' | 'controls' | 'settings' | 'actions'
>

/** A tool row with no tabs is as high as one with them, so every first section starts at the same line. */
const NO_TABS: ControlsSlot = {
  kind: 'controls-slot',
  // a slot that counts none is not drawn at all
  count: 1,
  // as high as a link tab under a page head, which the band draws 16 px taller than a control
  render: () => <span aria-hidden className="hidden h-11 @regular:block" />,
}

/**
 * The one head of a page: its `Answer` 24 px under the header, then its tool row. Tabs that are addresses are PageBar's
 * `{ label, links }`. The first section starts at 144 px, with a
 * tool row at 192. `title` is the name in the header and of the window. Beside a chat the header and the tabs are the
 * chat's, so the pane keeps the answer and the filters.
 */
export function PageHead<K extends string>({
  title,
  parent,
  tools,
  line,
  children,
}: {
  title: string
  parent?: PageBarProps['parent']
  tools?: Tools<K>
  /** the head is one line, 56 px from the header to the first section (the Overview on a desk) */
  line?: boolean
  /** the `Answer`; none where an open document or an empty state says it */
  children?: ReactNode
}) {
  const pane = use(PaneContext) !== null
  usePathAbove(pane ? undefined : parent)
  if (pane) {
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
        // `data-size="page"` tells PageBar it stands under a page head, also where the head's part is still loading or
        // was not read and draws no `PageSummary` of its own beside the bar.
        <div
          data-testid="page-head"
          data-size="page"
          // 4 px over a tool row puts the first section at 192; without one the 16 px put it at 144
          // a line takes back half of the page's 24 px, so the sentence stands 12 px from both ends; a finger keeps the
          // room, or the head's act answers over less than 44 px
          className={cn(
            'box-content min-h-14 min-w-0',
            tools ? 'pb-1' : 'pb-4',
            // oxlint-disable-next-line basalt/app-spacing -- the drawing's 56 px head against Page's own 24 px inset: no basalt-ui gap
            line && 'pointer-fine:-mt-3 pointer-fine:min-h-8 pointer-fine:pb-3',
          )}
        >
          <PageHeadContext value={title}>{children}</PageHeadContext>
          <HeldHourWords />
          <OfflineWords />
        </div>
      ) : null}
      <PageBar
        title={title}
        {...(parent ? { parent } : {})}
        // a search starts at the page's left edge: the empty tab slot keeps 128 px and would stand before it
        {...(tools ? (tools.search ? tools : { tabs: NO_TABS, ...tools }) : {})}
      />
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
      <div className="relative w-full min-w-0">{children}</div>
    </BasaltPage>
  )
}
