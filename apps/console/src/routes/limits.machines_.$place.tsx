import { createFileRoute } from '@tanstack/react-router'
import { PlaceRoom } from '@/components/overview/place-room'
import { machinesFilters } from '@/lib/filters'

export const Route = createFileRoute('/limits/machines_/$place')({
  validateSearch: machinesFilters.validateSearch,
  search: { middlewares: machinesFilters.middlewares },
  component: PlaceRoute,
})

function PlaceRoute() {
  return <PlaceRoom place={Route.useParams().place} />
}
