import { createFileRoute } from '@tanstack/react-router'
import { WorkList } from '@/components/work/list'
import { workListControls } from '@/lib/work-list-table'
import { leadOnToWork } from '@/lib/work-route'
import { queryClient } from '@/queries/client'
import { chainQuery } from '@/queries/work'

/**
 * Who waits on whom, as a drawing, under the list's own filters: here until a plan's page draws its order.
 */
export const Route = createFileRoute('/work/chain')({
  validateSearch: workListControls.validateSearch,
  search: { middlewares: workListControls.middlewares },
  beforeLoad: ({ location }) => leadOnToWork(location.search as Record<string, unknown>, '/work/chain'),
  loader: () => {
    void queryClient.query(chainQuery).catch(() => {})
    void import('@/components/chain/graph')
  },
  component: () => <WorkList view="chain" />,
})
