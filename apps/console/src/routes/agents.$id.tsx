import { createFileRoute, redirect } from '@tanstack/react-router'
import { AgentPage } from '@/components/agent/story'
import { Page } from '@/components/page'

const LEAD = /^lead-([1-9][0-9]*)-[1-9][0-9]*$/

/**
 * One agent. A change's lead (`lead-<issue>-<attempt>`) has no page of its own: it is the page of its change. A chat's
 * (`thread-<n>`) has no change and keeps this one.
 */
export const Route = createFileRoute('/agents/$id')({
  beforeLoad: ({ params }) => {
    const issue = LEAD.exec(params.id)?.[1]
    // oxlint-disable-next-line basalt/router-search -- `agent` is that route's own validated param, no store field holds it; no basalt-ui gap
    if (issue) throw redirect({ to: '/issues/$id', params: { id: issue }, search: { agent: params.id }, replace: true })
  },
  component: AgentRoute,
})

function AgentRoute() {
  const { id } = Route.useParams()
  return (
    <Page>
      <AgentPage key={id} session={id} />
    </Page>
  )
}
