import { createFileRoute } from '@tanstack/react-router'
import { useControl, useNow } from 'basalt-ui'
import { filterSlot, spec } from 'basalt-ui/controls'
import { Button } from 'basalt-ui/ui/button'
import { CaretDownIcon } from '@phosphor-icons/react'
import { type ReactNode, useState } from 'react'
import { Headline } from '@/components/impact/head'
import { Decisions } from '@/components/impact/decisions'
import { HelpersSection } from '@/components/impact/helpers'
import { Insights } from '@/components/impact/insights'
import { PartChanges } from '@/components/impact/part-changes'
import { TwiceSection } from '@/components/impact/twice'
import { WentSection } from '@/components/impact/went'
import { PageStamp, Part } from '@/components/overview/part'
import { RoomsEdge } from '@/components/overview/rooms'
import { Page, PageHeader } from '@/components/page'
import { useConnection } from '@/lib/connection'
import { impactFilters } from '@/lib/filters'
import { headOf, SEEN_PART_WORDS, SEEN_PARTS, type SeenPart } from '@/lib/impact'
import { ROOMS } from '@/lib/rooms'
import {
  useChatProducts,
  useDecisionsReading,
  useHelpersReading,
  useImpactShippedReading,
  useInsightsReading,
  useNotUseful,
  usePartReading,
  useTwiceReading,
  useWentReading,
} from '@/queries/now'

export const Route = createFileRoute('/impact')({
  /** `window` of the head and of "twice", `part` of the bar that is open, `by` of the stack, `product` whose pairs are open. */
  validateSearch: impactFilters.validateSearch,
  search: { middlewares: impactFilters.middlewares },
  component: Impact,
})

const ROOM = ROOMS[7]

/** The part of the bar in the address; empty: none, and so is a word of no part. */
const partOf = (word: string): SeenPart | '' => SEEN_PARTS.find((part) => part === word) ?? ''

/** The page's container under 480 px: a phone. Measured, so a part folded away is not drawn at all. */
function useNarrow() {
  const [narrow, setNarrow] = useState(false)
  const measure = (node: HTMLDivElement | null) => {
    if (!node) return undefined
    const observer = new ResizeObserver(([entry]) => setNarrow((entry?.contentRect.width ?? 0) < 480))
    observer.observe(node)
    return () => observer.disconnect()
  }
  return { narrow, measure }
}

/** One column of the page on a wide screen; in one column its parts take their place in the page's own order. */
function Column({ children, className }: { children: ReactNode; className: string }) {
  return <div className={`contents min-w-0 @wide:flex @wide:flex-col @wide:gap-8 ${className}`}>{children}</div>
}

/**
 * Whether the work was worth it: who can see it, what is worth an act, where it went, what came of decisions and what had
 * to be done twice. Each part grows old with its own reading.
 */
function Impact() {
  const clock = useNow(30_000)
  const { label } = useConnection()
  const [window] = useControl(impactFilters.field.window)
  const [part, setPart] = useControl(impactFilters.field.part)
  const [by] = useControl(impactFilters.field.by)
  const [product, setProduct] = useControl(impactFilters.field.product)
  const open = partOf(part)
  const shipped = useImpactShippedReading(window)
  const changes = usePartReading(window, open)
  const insights = useInsightsReading()
  const products = useChatProducts()
  const notUseful = useNotUseful()
  const went = useWentReading(by)
  const decisions = useDecisionsReading()
  const twice = useTwiceReading(window)
  const helpers = useHelpersReading()
  // a phone shows the answer, what is worth an act and what was done twice; the rest is one tap below
  const [below, setBelow] = useState(false)
  const { narrow, measure } = useNarrow()
  const folded = narrow && !below

  const worth = (
    <div className="order-1 min-w-0">
      <Part name="insights" reading={insights} height={160}>
        {(cards, { old }) => (
          <Insights cards={cards} products={products} old={old} busy={notUseful.busy} dismiss={notUseful.dismiss} />
        )}
      </Part>
    </div>
  )
  const where = (
    <div className="order-4 min-w-0 @regular:order-2">
      <Part name="went" reading={went} height={320}>
        {(value) => <WentSection went={value} by={impactFilters.field.by} />}
      </Part>
    </div>
  )
  const came = (
    <div className="order-5 min-w-0 @regular:order-3">
      <Part name="decisions" reading={decisions} height={240}>
        {(value) => <Decisions lines={value.lines} noFigure={value.noFigure} />}
      </Part>
    </div>
  )
  const again = (
    <div className="order-2 min-w-0 @regular:order-4">
      <Part name="twice" reading={twice} height={120}>
        {(value) => <TwiceSection twice={value} open={product} onOpen={setProduct} />}
      </Part>
    </div>
  )
  const moved = (
    <div className="order-6 min-w-0 @regular:order-5">
      <Part name="helpers" reading={helpers} height={80}>
        {(value) => <HelpersSection helpers={value} />}
      </Part>
    </div>
  )

  return (
    <Page fluid>
      <PageHeader
        title={ROOM.name}
        controls={filterSlot([spec(impactFilters.field.window, 'Window', { as: 'segmented' })])}
        {...(shipped.note ? { note: shipped.note } : {})}
      />
      <div className="flex min-w-0 flex-col gap-6" data-now={clock}>
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
          <RoomsEdge here={ROOM} />
          <PageStamp reading={shipped.reading} way={label} />
        </div>
        <Part name="head" reading={shipped.reading} height={140}>
          {(model) => <Headline head={headOf(model.counts, model.otherWork, window)} open={open} />}
        </Part>
        {open === '' ? null : (
          <Part name="changes" reading={changes.reading} height={200} stamp={false}>
            {(lines) => (
              <Part name="head-of-changes" reading={shipped.reading} height={24} stamp={false}>
                {(model) => (
                  <PartChanges
                    title={SEEN_PART_WORDS[open]}
                    total={model.counts[open]}
                    lines={lines}
                    more={changes.more}
                    busy={changes.busy}
                    onClose={() => setPart('')}
                  />
                )}
              </Part>
            )}
          </Part>
        )}
        <div ref={measure} className="@container min-w-0">
          <div className="flex min-w-0 flex-col gap-8 @wide:grid @wide:grid-cols-3 @wide:items-start">
            <Column className="@wide:col-span-2">
              {folded ? null : where}
              {folded ? null : came}
            </Column>
            <Column className="@wide:col-span-1">
              {worth}
              {again}
              {folded ? null : moved}
            </Column>
            {folded ? (
              <div className="order-3 grid">
                <Button variant="ghost" onClick={() => setBelow(true)}>
                  <CaretDownIcon aria-hidden />
                  Where the work went, decisions and helpers
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </Page>
  )
}
