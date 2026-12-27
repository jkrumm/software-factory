import type { ThreadView } from '@software-factory/contract'
import { useNow } from 'basalt-ui'
import { agentWords } from '@/lib/talk'

type Open = { storedAt: string; takenAt: string | null; heldWhy: string | null }

/** The line over the box: after Send there is never an empty place. */
export function AgentLine({
  agent,
  open,
  heardAt,
  unreachable,
}: {
  agent: ThreadView['agent']
  open: Open | null
  heardAt: string | null
  unreachable: boolean
}) {
  const now = useNow(1_000)
  const words = unreachable
    ? 'The factory does not answer. What you write is kept and sent.'
    : agentWords({ agent, open, heardAt, now })
  return (
    <p className="line-clamp-3 min-h-5 text-sm text-muted-foreground" aria-live="polite" data-testid="talk-line">
      {words}
    </p>
  )
}
