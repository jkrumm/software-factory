import { createFileRoute, Link } from '@tanstack/react-router'
import { useControl, useNow } from 'basalt-ui'
import { SplitPage, useSizeClass } from 'basalt-ui/page'
import { Alert } from 'basalt-ui/ui/alert'
import { Sheet, SheetContent } from 'basalt-ui/ui/sheet'
import { Page, PageHeader } from '@/components/page'
import { NeedsSkeleton } from '@/components/skeletons'
import { YoursList } from '@/components/yours/list'
import { MatterView } from '@/components/yours/matter'
import { useOpenMatter } from '@/components/yours/open'
import { yoursControls } from '@/lib/filters'
import { useScreen, useScreenNote } from '@/lib/screen'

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
  const sheet = useSizeClass() === 'compact'
  const now = useNow(30_000)

  if (!data)
    return (
      <Page fluid>
        <PageHeader title="Yours" loading={screen === 'loading'} {...(note ? { note } : {})} />
        {screen === 'loading' ? <NeedsSkeleton /> : null}
      </Page>
    )

  const closeItem = () => yoursControls.field.item.clear({ replace: true })
  const view = matter ? <MatterView key={matter.id} matter={matter} items={items} onDone={closeItem} /> : null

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
        ) : null}
        <SplitPage
          selected={view !== null && !sheet}
          onBack={closeItem}
          backLabel="Back to Yours"
          resize={{ id: 'yours', initial: 480, min: 360, max: 640 }}
          detail={() => (sheet ? null : view)}
          list={() => <YoursList yours={data} openId={openId} readAt={error ? yours.dataUpdatedAt : null} now={now} />}
        />
      </div>
      {sheet ? (
        <Sheet
          present="bottom"
          open={view !== null}
          onOpenChange={(open) => {
            if (!open) closeItem()
          }}
        >
          {matter ? <SheetContent title="Yours">{view}</SheetContent> : null}
        </Sheet>
      ) : null}
    </Page>
  )
}
