import { createFileRoute, linkOptions } from '@tanstack/react-router'
import { navTarget } from 'basalt-ui/router'
import { CHANGE_DAYS_MAX } from '@software-factory/contract'
import { ChangeAnswer, ChangeById } from '@/components/overview/change'
import { Page, PageHead } from '@/components/page'
import { useChangesReading } from '@/queries/now'

export const Route = createFileRoute('/results/changes/$id')({ component: ChangePage })

/** One change to the machine at its own address: `act-<n>` or `loop-<n>`. */
function ChangePage() {
  const { id } = Route.useParams()
  const reading = useChangesReading(CHANGE_DAYS_MAX)
  return (
    <Page>
      <PageHead
        title="Change"
        parent={{
          label: 'Changes',
          href: navTarget(linkOptions({ to: '/results/fast', search: { open: 'changes' } as never })),
        }}
      >
        <ChangeAnswer reading={reading} id={id} />
      </PageHead>
      <ChangeById reading={reading} id={id} />
    </Page>
  )
}
