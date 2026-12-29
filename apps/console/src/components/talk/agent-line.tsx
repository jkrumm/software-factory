import type { ThreadView } from '@software-factory/contract'
import { StopIcon } from '@phosphor-icons/react'
import { useNow } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { Button } from 'basalt-ui/ui/button'
import { Status } from 'basalt-ui/ui/status'
import type { ReactNode } from 'react'
import { agentWords, stoppable } from '@/lib/talk'

type Open = Pick<ThreadView['messages'][number], 'takenAt' | 'heldWhy' | 'state'> & { n?: number }

/** The line over the box: after Send there is never an empty place. Stop stands beside it while there is work to end. */
export function AgentLine({
  agent,
  open,
  heardAt,
  unreachable,
  stopping = false,
  onStop,
  idle = null,
  beside = false,
}: {
  agent: ThreadView['agent']
  open: Open | null
  heardAt: string | null
  unreachable: boolean
  stopping?: boolean
  /** absent where the line only tells: it then has no Stop */
  onStop?: () => void
  /** what stands where the agent is at nothing */
  idle?: ReactNode
  /** the second copy, beside the talk: it is not announced again */
  beside?: boolean
}) {
  const now = useNow(1_000)
  const words = unreachable
    ? 'The factory does not answer. What you write is kept and sent.'
    : agentWords({ agent, open, heardAt, now })
  const stop = onStop !== undefined && !unreachable && stoppable(agent, open)
  const live = !unreachable && agent?.state === 'working' && open?.state !== 'stopped'
  return (
    // a band only while there is a turn or a message to end: the drawing's working line
    <div
      className={cn('flex min-h-5 items-center gap-2 rounded-lg', stop && 'min-h-9 bg-muted px-3 py-1')}
      data-shot={beside || (words === null && !stop) ? undefined : 'agent-line'}
    >
      <p
        className="line-clamp-3 min-w-0 flex-1 text-sm text-muted-foreground"
        aria-live={beside ? 'off' : 'polite'}
        data-testid={beside ? 'plan-line' : 'talk-line'}
      >
        {live && words !== null ? <Status tone="good">{words}</Status> : (words ?? idle)}
      </p>
      {stop ? (
        <Button variant="ghost" size="sm" className="shrink-0" disabled={stopping} onClick={onStop}>
          <StopIcon />
          Stop answering
        </Button>
      ) : null}
    </div>
  )
}
