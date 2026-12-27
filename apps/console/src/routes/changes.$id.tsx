import { createFileRoute, linkOptions } from '@tanstack/react-router'
import { navTarget } from 'basalt-ui/router'
import { CHANGE_DAYS_MAX } from '@software-factory/contract'
import { ChangeById } from '@/components/overview/change'
import { Page, PageHeader } from '@/components/page'
import { useChangesReading } from '@/queries/now'

export const Route = createFileRoute('/changes/$id')({ component: ChangePage })

/** One change to the machine at its own address: `act-<n>` or `loop-<n>`. */
function ChangePage() {
  const { id } = Route.useParams()
  const reading = useChangesReading(CHANGE_DAYS_MAX)
  return (
    <Page wide>
      <PageHeader title="Change" parent={{ label: 'Changes', href: navTarget(linkOptions({ to: '/changes' })) }} />
      <ChangeById reading={reading} id={id} />
    </Page>
  )
}
