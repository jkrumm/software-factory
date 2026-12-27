import { createFileRoute } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { LimitRoom } from '@/components/overview/limit'
import { bottleneckFilters } from '@/lib/filters'

export const Route = createFileRoute('/bottleneck')({
  /** `at` is a past hour; without it the room is about this minute. */
  validateSearch: bottleneckFilters.validateSearch,
  search: { middlewares: bottleneckFilters.middlewares },
  component: Bottleneck,
})

function Bottleneck() {
  const [at] = useControl(bottleneckFilters.field.at)
  return <LimitRoom at={at} />
}
