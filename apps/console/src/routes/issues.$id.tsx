import { createFileRoute } from '@tanstack/react-router'
import { IssueView } from '@/components/issue/view'
import { Page } from '@/components/page'
import { type TabKey, tabOf } from '@/lib/issue-page'
import { chainQuery } from '@/queries/work'
import { warm } from '@/queries/client'
import { prefetchDetail } from '@/queries/detail'

const LEAD = /^lead-[1-9][0-9]*-[1-9][0-9]*$/

export const Route = createFileRoute('/issues/$id')({
  /** An older link's `?tab=` opens the fold that now holds what that tab held. */
  validateSearch: (search: Record<string, unknown>): { tab?: TabKey; agent?: string } => {
    const tab = tabOf(search.tab)
    const agent = typeof search.agent === 'string' && LEAD.test(search.agent) ? search.agent : undefined
    return { ...(tab ? { tab } : {}), ...(agent ? { agent } : {}) }
  },
  /**
   * Starts the reads of the page without waiting for them (a hover or focus on any link to it runs this through the router's
   * intent preload): the page opens on its skeleton or, after a hover, on data. The chain is the aside's.
   */
  loader: ({ params }) => {
    prefetchDetail('issue', params.id)
    warm(chainQuery)
  },
  component: IssuePage,
})

function IssuePage() {
  const { id } = Route.useParams()
  const { tab, agent } = Route.useSearch()
  return (
    <Page>
      {/* keyed: each change mounts its folds with its own defaults */}
      <IssueView key={id} id={id} tab={tab} agent={agent} />
    </Page>
  )
}
