import { createFileRoute } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { shotState } from 'basalt-ui/data'
import { usePhone } from 'basalt-ui/page'
import { Page, PageHeader } from '@/components/page'
import { NeedsSkeleton } from '@/components/skeletons'
import { YoursList } from '@/components/yours/list'
import { Sitting } from '@/components/yours/sitting'
import { useScreen, useScreenNote } from '@/lib/screen'
import { useYours } from '@/queries/yours'

export const Route = createFileRoute('/yours_/sitting')({ component: SittingPage })

function SittingPage() {
  const yours = shotState(useYours())
  const { data, error } = yours
  const screen = useScreen(yours)
  const note = useScreenNote(screen, error)
  // no command runs from a phone: the address shows the list, with what needs the MacBook open
  const phone = usePhone()
  const now = useNow(30_000)
  if (data && !phone) return <Sitting yours={data} />
  return (
    <Page fluid>
      <PageHeader title="Yours" loading={screen === 'loading'} {...(note ? { note } : {})} />
      {screen === 'loading' ? <NeedsSkeleton /> : null}
      {data ? <YoursList yours={data} openId={undefined} readAt={null} phone now={now} macbookOpen /> : null}
    </Page>
  )
}
