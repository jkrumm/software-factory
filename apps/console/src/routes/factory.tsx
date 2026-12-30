import { ArrowRightIcon } from '@phosphor-icons/react'
import { createFileRoute, linkOptions } from '@tanstack/react-router'
import { navTarget } from 'basalt-ui/router'
import { MachineDetails, MachinesSection } from '@/components/factory/machines'
import { ProjectsSection } from '@/components/factory/projects'
import { TeamSection } from '@/components/factory/team'
import { Answer, Page, PageHead } from '@/components/page'
import { RESULTS } from '@/lib/path'
import { viewTabs } from '@/components/views'
import { factoryFilters } from '@/lib/filters'
import { useScreen, useScreenNote } from '@/lib/screen'
import { answer } from '@/lib/subscriptions'
import { useAccounts } from '@/queries/figures'
import { useNow } from 'basalt-ui'

export const Route = createFileRoute('/factory')({
  /** `hours` is the machines' window. */
  validateSearch: factoryFilters.validateSearch,
  search: { middlewares: factoryFilters.middlewares },
  component: Factory,
})

/**
 * The agents' side of the factory on one page: the subscriptions' answer in a sentence, the machines and what limits them,
 * the projects that need a look and the team's lines
 * (`docs/design/factory.md`). Each section reads and shows its own loading and failure, so one slow read holds up no other.
 */
function Factory() {
  const now = new Date(useNow(30_000))
  const accounts = useAccounts()
  const screen = useScreen(accounts)
  const note = useScreenNote(screen, accounts.error)
  const said = accounts.data ? answer(accounts.data, now) : null
  return (
    <Page>
      <PageHead title="Figures" parent={RESULTS} tools={{ tabs: viewTabs('/factory') }}>
        <Answer
          loading={screen === 'loading' && !note}
          sentence={said?.head ?? 'Figures'}
          kept={said !== null}
          facts={[note, said?.under]}
          actions={[
            {
              id: 'subscriptions',
              label: 'Subscriptions',
              icon: ArrowRightIcon,
              href: navTarget(linkOptions({ to: '/limits/subscriptions' })),
            },
          ]}
        />
      </PageHead>
      <div className="grid min-w-0 gap-10 @container">
        <MachinesSection now={now} />
        <ProjectsSection now={now.getTime()} />
        <TeamSection now={now.getTime()} />
        <MachineDetails />
      </div>
    </Page>
  )
}
