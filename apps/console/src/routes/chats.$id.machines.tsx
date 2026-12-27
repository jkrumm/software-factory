import { createFileRoute } from '@tanstack/react-router'
import { MachinesRoom } from '@/components/overview/machines-room'
import { machinesFilters } from '@/lib/filters'

export const Route = createFileRoute('/chats/$id/machines')({
  validateSearch: machinesFilters.validateSearch,
  search: { middlewares: machinesFilters.middlewares },
  component: MachinesRoom,
})
