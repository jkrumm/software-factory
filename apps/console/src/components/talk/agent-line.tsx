import type { ThreadView } from '@software-factory/contract'
import { ClockIcon, StopIcon } from '@phosphor-icons/react'
import { useNow } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { Button } from 'basalt-ui/ui/button'
import { Status } from 'basalt-ui/ui/status'
import { format } from '@/lib/format'
import { agentWords, everyWords, stoppable } from '@/lib/talk'

type Open = Pick<ThreadView['messages'][number], 'takenAt' | 'heldWhy' | 'state'> & { n?: number }
type Rhythm = NonNullable<ThreadView['rhythm']>

const day = (at: Date): string => format.date(at, 'long', { year: undefined })

const untilWords = (until: string): string => day(new Date(`${until}T12:00:00`))

function nextWords(next: string, atNow: number): string {
  const at = new Date(next)
  const time = format.time(at, { hour: '2-digit', minute: '2-digit' })
  return format.date(at) === format.date(new Date(atNow)) ? time : `${day(at)}, ${time}`
}

/**
 * The one line over the box: what the agent is at, else what the chat waits for, and its rhythm beside it. After Send
 * there is never an empty place. Each has its way to end at the line's end.
 */
export function AgentLine({
  agent,
  open,
  heardAt,
  unreachable,
  stopping = false,
  onStop,
  waiting = null,
  rhythm = null,
  ending = false,
  onStopRhythm,
}: {
  agent: ThreadView['agent']
  open: Open | null
  heardAt: string | null
  unreachable: boolean
  stopping?: boolean
  onStop: () => void
  /** what the chat waits for, where the agent is at nothing */
  waiting?: string | null
  /** the chat's clock */
  rhythm?: Rhythm | null
  ending?: boolean
  onStopRhythm: () => void
}) {
  const now = useNow(1_000)
  const words = unreachable
    ? 'The factory does not answer. What you write is kept and sent.'
    : agentWords({ agent, open, heardAt, now })
  const stop = !unreachable && stoppable(agent, open)
  const live = !unreachable && agent?.state === 'working' && open?.state !== 'stopped'
  const said = words ?? waiting
  return (
    // a band only while there is a turn or a message to end: the drawing's working line
    <div
      className={cn(
        '@container flex min-h-5 min-w-0 items-center gap-2 rounded-lg',
        stop && 'min-h-9 bg-muted px-3 py-1',
      )}
      data-shot={said === null && !stop && !rhythm ? undefined : 'agent-line'}
    >
      {words === null && (waiting !== null || rhythm) ? (
        // narrow: with the rhythm's words hidden for "Stop answering", its clock would stand alone
        <ClockIcon
          className={cn('shrink-0 text-muted-foreground', stop && waiting === null && '@max-regular:hidden')}
          aria-hidden="true"
        />
      ) : null}
      <p
        className={cn(
          'min-w-0 text-sm text-muted-foreground tabular-nums',
          rhythm ? 'truncate' : 'line-clamp-3 flex-1',
        )}
        aria-live="polite"
        data-testid="talk-line"
      >
        {live && said !== null ? <Status tone="good">{said}</Status> : said}
      </p>
      {rhythm ? (
        <span
          className="flex min-w-0 flex-1 items-center gap-2 @max-regular:min-w-fit"
          data-testid="talk-rhythm"
          data-shot="talk-rhythm"
        >
          <span className={cn('min-w-0 flex-1 truncate text-sm text-muted-foreground', stop && '@max-regular:sr-only')}>
            Looks {everyWords(rhythm.every)}
            <span className="@max-regular:sr-only">
              {' '}
              until {untilWords(rhythm.until)}
              {rhythm.next ? `, next ${nextWords(rhythm.next, now)}` : ''}
            </span>
          </span>
          {/* narrow: one stop at a time, and never a bare square; while an answer runs it is the answer's */}
          <span className={cn('shrink-0', stop && '@max-regular:hidden')}>
            <Button variant="ghost" size="sm" disabled={ending} onClick={onStopRhythm}>
              <StopIcon />
              Stop looking
            </Button>
          </span>
        </span>
      ) : null}
      {stop ? (
        <Button variant="ghost" size="sm" className="shrink-0" disabled={stopping} onClick={onStop}>
          <StopIcon />
          Stop answering
        </Button>
      ) : null}
    </div>
  )
}
