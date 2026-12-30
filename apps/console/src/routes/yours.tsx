import { Loading } from '@/components/loading'
import { LaptopIcon, PlayIcon } from '@phosphor-icons/react'
import type { DeskPushReply } from '@software-factory/contract'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { notify, useControl, useFormat, useNow } from 'basalt-ui'
import { shotState } from 'basalt-ui/data'
import { useSizeClass } from 'basalt-ui/page'
import { Alert } from 'basalt-ui/ui/alert'
import { Button } from 'basalt-ui/ui/button'
import { Answer, headActs, Page, PageHead } from '@/components/page'
import { YoursList } from '@/components/yours/list'
import { YoursSide } from '@/components/yours/side'
import { yoursAnswer } from '@/lib/answers'
import { pushDesk } from '@/lib/api'
import { yoursControls } from '@/lib/filters'
import { pushWords } from '@/lib/needs'
import { useScreen, useScreenNote } from '@/lib/screen'
import { useSettle } from '@/lib/settle'
import { sitting } from '@/lib/sitting'
import { useYours } from '@/queries/yours'

export const Route = createFileRoute('/yours')({
  /** `item` is the deep link of one matter: `/yours?item=<id>`, which opens it in the panel (`components/yours/panel.tsx`). */
  validateSearch: yoursControls.validateSearch,
  search: { middlewares: yoursControls.middlewares },
  component: Yours,
})

function Yours() {
  const [rawItem] = useControl(yoursControls.field.item)
  const yours = shotState(useYours())
  const { data, error } = yours
  const screen = useScreen(yours)
  const note = useScreenNote(screen, error)
  const phone = useSizeClass() === 'compact'
  const now = useNow(30_000)
  const f = useFormat()
  const navigate = useNavigate()
  // the manual override of the desk pass: it runs now and every MacBook command that waits is pushed as a dialog
  const push = useSettle<void, DeskPushReply>({
    send: () => pushDesk(),
    keys: [['yours'], ['errands']],
    onSent: (reply) => notify('success', { message: pushWords(reply) }),
  })

  if (!data)
    return (
      <Page>
        <PageHead title="Yours">
          <Answer loading={screen === 'loading' && !note} sentence="Yours" facts={[note]} kept={false} />
        </PageHead>
        {screen === 'loading' ? <Loading what="what needs you" size={48} rows={6} /> : null}
      </Page>
    )

  // one sitting is at the MacBook: a phone has no button for it
  const sittable = !phone && data.matters.some((matter) => matter.group === 'macbook')
  const doThemNow = {
    id: 'sitting',
    label: 'Do them now',
    icon: PlayIcon,
    primary: true,
    run: () => {
      sitting.set(null)
      void navigate({ to: '/yours/sitting' })
    },
  }

  const toPush = data.matters.some((matter) => matter.group === 'macbook' && matter.command !== null)

  return (
    <Page>
      <PageHead title="Yours">
        <Answer
          testId="yours-sentence"
          {...yoursAnswer(data, { readAt: error ? yours.dataUpdatedAt : null, time: (at) => f.time(at) })}
          actions={headActs(sittable ? [doThemNow] : [])}
        />
      </PageHead>
      <div className="grid min-w-0 grid-cols-1 items-start gap-8 @wide:grid-cols-12">
        <div className="flex min-w-0 flex-col gap-4 @wide:col-span-8">
          {toPush ? (
            <Button variant="secondary" className="self-start" disabled={push.disabled} onClick={() => push.send()}>
              <LaptopIcon />
              Push to MacBook
            </Button>
          ) : null}
          {push.error ? <Alert tone="bad">{push.error}</Alert> : null}
          <YoursList yours={data} openId={rawItem || undefined} now={now} />
        </div>
        <div className="min-w-0 @wide:col-span-4">
          <YoursSide />
        </div>
      </div>
    </Page>
  )
}
