import { Alert } from 'basalt-ui/ui/alert'
import { usePulse } from '@/queries/pulse'

/** The paused products, one line each in the server's words; nothing while none is paused. */
export function Paused() {
  const paused = usePulse().data?.paused ?? []
  return paused.map((one) => (
    <Alert key={one.project} tone="neutral">
      {one.words}
    </Alert>
  ))
}
