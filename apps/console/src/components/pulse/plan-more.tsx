import { Alert } from 'basalt-ui/ui/alert'
import { planMoreWords } from '@/lib/pulse-page'
import { planNext } from '@/lib/runway'
import { usePulse } from '@/queries/pulse'

/**
 * The one act the Pulse asks of him when the queued work lasts under a day: plan more, starting with the products that ship
 * most and have nothing queued. Absent while the work lasts a day or more, and while the pulse reads.
 */
export function PlanMore() {
  const pulse = usePulse().data
  if (!pulse || !planNext(pulse.runway.all)) return null
  const words = planMoreWords(pulse.horizon.products)
  return (
    <Alert tone="accent" title="Plan more work" data-testid="pulse-plan-more">
      {words}
    </Alert>
  )
}
