import { createFileRoute } from '@tanstack/react-router'
import { WorkList } from '@/components/work/list'
import { workListControls } from '@/lib/work-list-table'

export const Route = createFileRoute('/chats/$id/queue')({
  validateSearch: workListControls.validateSearch,
  search: { middlewares: workListControls.middlewares },
  component: WorkList,
})
