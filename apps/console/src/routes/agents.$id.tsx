import { createFileRoute } from '@tanstack/react-router'
import { AgentPage } from '@/components/agent/story'
import { Page } from '@/components/page'

/** One agent, a lead (`lead-<issue>-<attempt>`) or a chat's (`thread-<n>`). */
export const Route = createFileRoute('/agents/$id')({ component: AgentRoute })

function AgentRoute() {
  const { id } = Route.useParams()
  return (
    <Page wide>
      <AgentPage key={id} session={id} />
    </Page>
  )
}
