import { createFileRoute } from '@tanstack/react-router'
import { WorkList } from '@/components/work/list'
import { workListControls } from '@/lib/work-list-table'
import { leadOnToWork } from '@/lib/work-route'

export const Route = createFileRoute('/work/')({
  /** `/work?station=landing&product=…` is a filtered view anyone can link. */
  validateSearch: workListControls.validateSearch,
  search: { middlewares: workListControls.middlewares },
  beforeLoad: ({ location }) => leadOnToWork(location.search as Record<string, unknown>, '/work'),
  component: () => <WorkList />,
})
