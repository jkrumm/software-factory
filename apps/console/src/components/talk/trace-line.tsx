import type { ThreadView } from '@software-factory/contract'
import { useNow } from 'basalt-ui'
import { Strip } from '@/components/overview/faults'
import { faultSteps } from '@/lib/faults'

type ChatMessage = ThreadView['messages'][number]

/** A line of the factory about a fault, its times under it. */
export function TraceLine({ message }: { message: ChatMessage }) {
  const now = useNow(60_000)
  const fault = message.trace?.fault
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <p className="min-w-0 text-sm wrap-anywhere text-muted-foreground" data-testid="talk-note">
        {message.text}
      </p>
      {fault ? (
        <div className="@container w-full">
          <Strip steps={faultSteps(fault, now)} />
        </div>
      ) : null}
    </div>
  )
}
