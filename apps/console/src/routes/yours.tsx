import type { NeedItem } from '@software-factory/contract'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useControl, useNow } from 'basalt-ui'
import { shotState } from 'basalt-ui/data'
import { Section, SplitPage, useSizeClass } from 'basalt-ui/page'
import { Alert } from 'basalt-ui/ui/alert'
import { Sheet, SheetContent } from 'basalt-ui/ui/sheet'
import { useState } from 'react'
import { NeedDetail } from '@/components/needs/card'
import { Page, PageHeader } from '@/components/page'
import { NeedsSkeleton } from '@/components/skeletons'
import { YoursList } from '@/components/yours/list'
import { yoursControls } from '@/lib/filters'
import { useScreen, useScreenNote } from '@/lib/screen'
import { idsOfOpen } from '@/lib/yours'
import { useNeeds, useOpenIssueCards, useVisitMark } from '@/queries/needs'
import { useYours } from '@/queries/yours'

export const Route = createFileRoute('/yours')({
  /** `item` is the deep link of one matter: `/yours?item=<id>`. */
  validateSearch: yoursControls.validateSearch,
  search: { middlewares: yoursControls.middlewares },
  component: Yours,
})

function Yours() {
  useVisitMark()
  const yours = shotState(useYours())
  // the open matter's body is what Needs you draws, from the same read
  const needs = useNeeds()
  const { data, error } = yours
  const screen = useScreen(yours)
  const note = useScreenNote(screen, error)
  const [rawItem] = useControl(yoursControls.field.item)
  const openId = rawItem || undefined
  const sheet = useSizeClass() === 'compact'
  const now = useNow(30_000)
  const cards = useOpenIssueCards()
  const [sent, setSent] = useState<string | null>(null)
  // a snapshot restored from storage may be older than the item: say it is settled only on data fetched since the page opened
  const [openedAt] = useState(() => Date.now())

  if (!data)
    return (
      <Page fluid>
        <PageHeader title="Yours" loading={screen === 'loading'} {...(note ? { note } : {})} />
        {screen === 'loading' ? <NeedsSkeleton /> : null}
      </Page>
    )

  const closeItem = () => yoursControls.field.item.clear({ replace: true })
  const onSent = (message: string) => {
    setSent(message)
    closeItem()
  }
  const ids = openId === undefined ? [] : idsOfOpen(data, openId)
  const items = (needs.data?.items ?? []).filter((item) => ids.includes(item.id))
  const unknown = openId !== undefined && needs.dataUpdatedAt >= openedAt && items.length === 0
  const titles = new Map((cards.data?.issues ?? []).map((card) => [card.ref, card.title]))
  const body = (item: NeedItem) => (
    <NeedDetail
      key={item.id}
      item={item}
      issueTitle={item.issue ? (titles.get(item.issue) ?? null) : null}
      onSent={onSent}
    />
  )
  const [first] = items

  return (
    <Page fluid>
      <PageHeader title="Yours" />
      <div className="flex min-w-0 flex-col gap-4">
        {unknown ? (
          <Alert tone="neutral">
            That one is already answered.{' '}
            <Link to="/yours" {...yoursControls.field.item.link('')} className="underline underline-offset-4">
              Back to the list
            </Link>
          </Alert>
        ) : sent ? (
          <Alert tone="neutral">{sent}</Alert>
        ) : null}
        <SplitPage
          selected={items.length > 0 && !sheet}
          onBack={closeItem}
          backLabel="Back to Yours"
          resize={{ id: 'yours', initial: 480, min: 360, max: 640 }}
          detail={() =>
            sheet || items.length === 0 ? null : (
              <div className="grid min-w-0 gap-6">
                {items.map((item) => (
                  <Section key={item.id} title={item.title}>
                    {body(item)}
                  </Section>
                ))}
              </div>
            )
          }
          list={() => (
            <YoursList yours={data} openId={openId} readAt={error ? yours.dataUpdatedAt : null} now={now} />
          )}
        />
      </div>
      {sheet ? (
        <Sheet
          present="bottom"
          open={first !== undefined}
          onOpenChange={(open) => {
            if (!open) closeItem()
          }}
        >
          {first ? (
            <SheetContent title={first.title}>
              <div className="grid min-w-0 gap-6">{items.map(body)}</div>
            </SheetContent>
          ) : null}
        </Sheet>
      ) : null}
    </Page>
  )
}
