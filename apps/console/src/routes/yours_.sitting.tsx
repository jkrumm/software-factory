import { Loading } from '@/components/loading'
import { createFileRoute } from '@tanstack/react-router'
import { useFormat, useNow } from 'basalt-ui'
import { shotState } from 'basalt-ui/data'
import { usePhone } from 'basalt-ui/page'
import { Answer, Page, PageHead } from '@/components/page'
import { YoursList } from '@/components/yours/list'
import { Sitting } from '@/components/yours/sitting'
import { yoursAnswer } from '@/lib/answers'
import { useScreen, useScreenNote } from '@/lib/screen'
import { useYours } from '@/queries/yours'

export const Route = createFileRoute('/yours_/sitting')({ component: SittingPage })

function SittingPage() {
  const yours = shotState(useYours())
  const { data, error } = yours
  const screen = useScreen(yours)
  const note = useScreenNote(screen, error)
  // no command runs from a phone: the address shows the list
  const phone = usePhone()
  const now = useNow(30_000)
  const f = useFormat()
  if (data && !phone) return <Sitting yours={data} />
  return (
    <Page>
      <PageHead title="Yours">
        <Answer
          testId="yours-sentence"
          loading={screen === 'loading' && !note}
          {...(data
            ? yoursAnswer(data, { readAt: null, time: (at) => f.time(at) })
            : { sentence: 'Yours', facts: [note], kept: false })}
        />
      </PageHead>
      {screen === 'loading' ? <Loading what="what needs you" size={48} rows={6} /> : null}
      {data ? <YoursList yours={data} openId={undefined} now={now} /> : null}
    </Page>
  )
}
