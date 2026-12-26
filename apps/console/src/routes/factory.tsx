import { createFileRoute } from '@tanstack/react-router'
import { SubscriptionsLink } from '@/components/capacity/subscriptions'
import { AgentsSection } from '@/components/factory/agents'
import { MachineDetails, MachinesSection } from '@/components/factory/machines'
import { ProjectsSection } from '@/components/factory/projects'
import { TargetsSection, FrictionPanel } from '@/components/factory/targets'
import { TeamSection } from '@/components/factory/team'
import { Page, PageHeader } from '@/components/page'
import { factoryFilters } from '@/lib/filters'
import { useScreen, useScreenNote } from '@/lib/screen'
import { useAccounts } from '@/queries/figures'
import { useNow } from 'basalt-ui'

export const Route = createFileRoute('/factory')({
  /** `hours` is the machines' window, `days` the targets'. */
  validateSearch: factoryFilters.validateSearch,
  search: { middlewares: factoryFilters.middlewares },
  component: Factory,
})

/**
 * The agents' side of the factory on one page: the subscriptions' answer in a sentence, the machines and what limits them, the projects that need a look, the six targets, what each agent filed and what came of it, the friction and the team's lines
 * (`docs/design/factory.md`). Each section reads and shows its own loading and failure, so one slow read holds up no other.
 */
function Factory() {
  const now = new Date(useNow(30_000))
  const accounts = useAccounts()
  const screen = useScreen(accounts)
  const note = useScreenNote(screen, accounts.error)
  return (
    <Page fluid>
      <PageHeader title="Figures" {...(note ? { note } : {})} />
      <div className="grid min-w-0 gap-10 @container">
        <SubscriptionsLink query={accounts} now={now} />
        <MachinesSection now={now} />
        <ProjectsSection now={now.getTime()} />
        <TargetsSection />
        <AgentsSection />
        <div className="grid min-w-0 items-start gap-10 @wide:grid-cols-2">
          <FrictionPanel />
          <TeamSection now={now.getTime()} />
        </div>
        <MachineDetails />
      </div>
    </Page>
  )
}
