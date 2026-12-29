import { CaretLeftIcon } from '@phosphor-icons/react'
import { createFileRoute, Link, useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useControl, useFormat, useNow } from 'basalt-ui'
import { SplitPage, useSizeClass } from 'basalt-ui/page'
import { Alert } from 'basalt-ui/ui/alert'
import { Button } from 'basalt-ui/ui/button'
import { useLayoutEffect, useRef, useState } from 'react'
import { Answer, Page, PageHead } from '@/components/page'
import { NeedsSkeleton } from '@/components/skeletons'
import { YoursList } from '@/components/yours/list'
import { Standing } from '@/components/yours/standing'
import { MatterView } from '@/components/yours/matter'
import { useOpenMatter } from '@/components/yours/open'
import { yoursAnswer } from '@/lib/answers'
import { yoursControls } from '@/lib/filters'
import { outbox } from '@/lib/outbox'
import { useScreen, useScreenNote } from '@/lib/screen'
import { nextHere } from '@/lib/yours'
import { yoursQuery } from '@/queries/yours'

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** this matter was opened from the list, which is the step behind */
    fromList?: boolean
  }
}

export const Route = createFileRoute('/yours')({
  /** `item` is the deep link of one matter: `/yours?item=<id>`. */
  validateSearch: yoursControls.validateSearch,
  search: { middlewares: yoursControls.middlewares },
  component: Yours,
})

function Yours() {
  const [rawItem] = useControl(yoursControls.field.item)
  const openId = rawItem || undefined
  const { yours, matter, items, unknown } = useOpenMatter(openId)
  const { data, error } = yours
  const screen = useScreen(yours)
  const note = useScreenNote(screen, error)
  const phone = useSizeClass() === 'compact'
  const now = useNow(30_000)
  const f = useFormat()
  const router = useRouter()
  const navigate = useNavigate()
  const client = useQueryClient()
  const fromList = useRouterState({ select: (state) => state.location.state.fromList === true })
  const place = useKeptPlace(phone, openId)

  if (!data)
    return (
      <Page>
        <PageHead title="Yours">
          <Answer loading={screen === 'loading' && !note} sentence="Yours" facts={[note]} />
        </PageHead>
        {screen === 'loading' ? <NeedsSkeleton /> : null}
      </Page>
    )

  const clearItem = () => yoursControls.field.item.clear({ replace: true })
  // one opened from the list goes back by the browser, to the same place; a cold link goes to the list
  const closeItem = () => (phone && fromList ? router.history.back() : clearItem())
  /** On a phone the next one that can be settled here opens; after the last, and on a wider screen, the list. */
  const answered = (id: string) => {
    if (!phone) return clearItem()
    const fresh = client.getQueryData(yoursQuery.queryKey) ?? data
    const next = nextHere(fresh?.matters ?? [], new Set([id, ...outbox.get().map((entry) => entry.matterId)]))
    if (next === undefined) return closeItem()
    void navigate({
      to: '/yours',
      search: yoursControls.field.item.link(next).search,
      // the list stays one step behind
      replace: true,
      state: (prior) => ({ ...prior, fromList }),
    })
  }
  const view = matter ? (
    <MatterView key={matter.id} matter={matter} items={items} phone={phone} onDone={() => answered(matter.id)} />
  ) : null

  return (
    <Page>
      <PageHead title="Yours">
        {/* on a phone one thing at a time: an open matter has the page to itself */}
        {phone && view !== null ? null : (
          <Answer
            testId="yours-sentence"
            {...yoursAnswer(data, { phone, readAt: error ? yours.dataUpdatedAt : null, time: (at) => f.time(at) })}
          />
        )}
      </PageHead>
      <div ref={place} className="flex min-w-0 flex-col gap-4">
        {unknown ? (
          <Alert tone="neutral">
            That one is already answered.{' '}
            <Link to="/yours" {...yoursControls.field.item.link('')} className="underline underline-offset-4">
              Back to the list
            </Link>
          </Alert>
        ) : null}
        {phone ? (
          // one thing at a time, also where the pane would have room for two
          view === null ? (
            <div className="flex min-w-0 flex-col gap-4">
              <YoursList
                yours={data}
                openId={openId}
                readAt={error ? yours.dataUpdatedAt : null}
                phone={phone}
                now={now}
              />
              <Standing />
            </div>
          ) : (
            <div className="grid min-w-0 gap-2">
              <Button variant="ghost" size="sm" className="justify-self-start" onClick={closeItem}>
                <CaretLeftIcon />
                Back to the list
              </Button>
              {view}
            </div>
          )
        ) : (
          <SplitPage
            selected={view !== null}
            onBack={closeItem}
            backLabel="Back to Yours"
            resize={{ id: 'yours', initial: 480, min: 360, max: 640 }}
            detail={() => view}
            list={() => (
              <div className="flex min-w-0 flex-col gap-4">
                <YoursList
                  yours={data}
                  openId={openId}
                  readAt={error ? yours.dataUpdatedAt : null}
                  phone={phone}
                  now={now}
                />
                <Standing />
              </div>
            )}
          />
        )}
      </div>
    </Page>
  )
}

/**
 * On a phone a matter takes the list's place in the same scroller: it opens at its head, and the list comes back where
 * it was left, by the Back link and by the browser's.
 */
function useKeptPlace(phone: boolean, openId: string | undefined) {
  // state, not a ref: the list's frame arrives after the skeleton, and the listener has to follow it
  const [el, ref] = useState<HTMLDivElement | null>(null)
  const left = useRef(0)
  const was = useRef(openId)
  useLayoutEffect(() => {
    const scroller = el?.closest('main')
    if (!phone || !scroller) return undefined
    if (openId !== was.current) {
      scroller.scrollTop = openId === undefined ? left.current : 0
      was.current = openId
    }
    if (openId !== undefined) return undefined
    const keep = () => {
      left.current = scroller.scrollTop
    }
    scroller.addEventListener('scroll', keep, { passive: true })
    return () => scroller.removeEventListener('scroll', keep)
  }, [el, phone, openId])
  return ref
}
