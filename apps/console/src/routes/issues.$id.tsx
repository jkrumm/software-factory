import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { IssueView } from '@/components/issue/view'
import { Page } from '@/components/page'
import { type TabKey, tabOf } from '@/lib/issue-page'
import { chainQuery } from '@/queries/work'
import { warm } from '@/queries/client'
import { prefetchDetail } from '@/queries/detail'

export const Route = createFileRoute('/issues/$id')({
  /**
   * `?tab=way|overview|activity|evidence|checkpoints` (Its way, Overview, History, Evidence, Asks); the bare address is Its way
   * for a closed change and the overview for an open one.
   */
  validateSearch: (search: Record<string, unknown>): { tab?: TabKey } => {
    const tab = tabOf(search.tab)
    return tab ? { tab } : {}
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
  const { tab } = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  return (
    <Page wide>
      <IssueView
        id={id}
        tab={tab}
        onTab={(next) => void navigate({ search: next ? { tab: next } : {}, replace: true })}
      />
    </Page>
  )
}
