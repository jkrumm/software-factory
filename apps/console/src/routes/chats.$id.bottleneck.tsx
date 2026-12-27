import { createFileRoute } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { LimitRoom } from '@/components/overview/limit'
import { bottleneckFilters } from '@/lib/filters'

export const Route = createFileRoute('/chats/$id/bottleneck')({
  validateSearch: bottleneckFilters.validateSearch,
  search: { middlewares: bottleneckFilters.middlewares },
  component: Beside,
})

function Beside() {
  const [at] = useControl(bottleneckFilters.field.at)
  return <LimitRoom at={at} />
}
