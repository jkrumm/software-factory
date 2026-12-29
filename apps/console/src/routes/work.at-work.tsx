import { createFileRoute } from '@tanstack/react-router'
import { AtWorkLists } from '@/components/overview/at-work'
import { Page, PageHead } from '@/components/page'
import { HeadPart } from '@/components/overview/part'
import { viewTabs } from '@/components/views'
import { atWorkAnswer } from '@/lib/answers'
import { atWorkControls } from '@/lib/at-work-table'
import { useScreenReading } from '@/lib/screen-reading'
import { useAtWorkReading } from '@/queries/now'
import { STATE_LABELS } from '@software-factory/contract'

export const Route = createFileRoute('/work/at-work')({
  /** `/work/at-work?station=landing&product=…` is a filtered view anyone can link. */
  validateSearch: atWorkControls.validateSearch,
  search: { middlewares: atWorkControls.middlewares },
  component: AtWork,
})

/** The agents at work, the longest at its station first. The belt and the flow lead here. */
function AtWork() {
  const { reading, note } = useAtWorkReading()
  useScreenReading(reading)
  return (
    <Page>
      <PageHead title={STATE_LABELS.atWork} tools={{ tabs: viewTabs('/work/at-work') }}>
        <HeadPart reading={reading}>{({ rows }) => ({ sentence: atWorkAnswer(rows.length), facts: [note] })}</HeadPart>
      </PageHead>
      <AtWorkLists reading={reading} />
    </Page>
  )
}
