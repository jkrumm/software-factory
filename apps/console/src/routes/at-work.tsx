import { createFileRoute, linkOptions } from '@tanstack/react-router'
import { navTarget } from 'basalt-ui/router'
import { AtWorkLists } from '@/components/overview/at-work'
import { Page, PageHeader } from '@/components/page'
import { atWorkControls } from '@/lib/at-work-table'
import { useScreenReading } from '@/lib/screen-reading'
import { useAtWorkReading } from '@/queries/now'

export const Route = createFileRoute('/at-work')({
  /** `/at-work?station=landing&product=…` is a filtered view anyone can link. */
  validateSearch: atWorkControls.validateSearch,
  search: { middlewares: atWorkControls.middlewares },
  component: AtWork,
})

const OVERVIEW = { label: 'Factory', href: navTarget(linkOptions({ to: '/' })) }

/** The agents at work, the longest at its station first. Behind the Overview's belt. */
function AtWork() {
  const { reading, note } = useAtWorkReading()
  useScreenReading(reading)
  return (
    <Page fluid>
      <PageHeader title="At work" parent={OVERVIEW} {...(note ? { note } : {})} />
      <div className="flex min-w-0 flex-col gap-4">
        <AtWorkLists reading={reading} />
      </div>
    </Page>
  )
}
