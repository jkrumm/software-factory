import type { HeadlineTarget, NeedItem, PulseModel } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { useFormat } from 'basalt-ui'
import type { QueryStateLike } from 'basalt-ui/cards'
import { Card, CardPhase } from 'basalt-ui/ui/card'
import { Status } from 'basalt-ui/ui/status'
import { Fragment } from 'react'
import { flowWords } from '@/lib/pulse'
import { ageShort, EXCEPTION_KINDS, type ExceptionCounts, exceptionCounts, exceptionWords } from '@/lib/pulse-page'

const LINK =
  'rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'

/** Where each kind of exception is looked at: the stalled leads and holds on Work, a red project on Projects. */
function ExceptionLink({ kind, count }: { kind: keyof ExceptionCounts; count: number }) {
  const words = exceptionWords[kind](count)
  if (count === 0) return <span>{words}</span>
  const body = <Status tone="warn">{words}</Status>
  if (kind === 'incidents')
    return (
      <Link to="/projects" className={LINK}>
        {body}
      </Link>
    )
  if (kind === 'stalled')
    return (
      <Link to="/work" search={{ state: 'waiting' } as never} className={LINK}>
        {body}
      </Link>
    )
  return (
    <Link to="/work" search={{ state: 'held' } as never} className={LINK}>
      {body}
    </Link>
  )
}

/** Where a part of the headline is looked at: the board on this page, what waits on him, or Capacity. */
const HEADLINE_LINK: Record<HeadlineTarget, { to: '/' | '/needs-you' | '/capacity'; hash?: string }> = {
  board: { to: '/', hash: 'pulse-board' },
  needs: { to: '/needs-you' },
  capacity: { to: '/capacity' },
}

/** The factory in one sentence, as the server words it; every part that has a place is a link to it. */
export function Headline({ pulse, query }: { pulse?: PulseModel; query: QueryStateLike }) {
  if (!pulse)
    return (
      <Card flush data-testid="pulse-head-phase">
        <CardPhase phase={query} className="flex flex-col" skeleton={{ height: 28 }}>
          {null}
        </CardPhase>
      </Card>
    )
  return (
    <p data-testid="pulse-head" className="min-w-0 text-lg font-semibold text-balance">
      {pulse.headline.parts.map((part, at) => {
        const words = at === 0 ? part.text.charAt(0).toUpperCase() + part.text.slice(1) : part.text
        return (
          <Fragment key={part.text}>
            {part.target ? (
              <Link {...HEADLINE_LINK[part.target]} className={`${LINK} underline decoration-border`}>
                {words}
              </Link>
            ) : (
              words
            )}
            {/* the separator stays with the part before it, so no line starts with one */}
            {at < pulse.headline.parts.length - 1 ? <span className="text-muted-foreground">{'\u00a0· '}</span> : null}
          </Fragment>
        )
      })}
    </p>
  )
}

/** The flow line, which describes and does not judge, and its exceptions under it. */
// fallow-ignore-next-line unused-export -- deleted by row wv-pulse-clean
export function PulseHead({ pulse, query }: { pulse?: PulseModel; query: QueryStateLike }) {
  const format = useFormat()
  // the phone has no card of its own for this read before it answers, so its loading and its failure show here
  if (!pulse)
    return (
      <Card flush data-testid="pulse-head-phase">
        <CardPhase phase={query} className="flex flex-col" skeleton={{ height: 48 }}>
          {null}
        </CardPhase>
      </Card>
    )
  const words = flowWords(pulse, (at) => format.time(new Date(at), { hour: '2-digit', minute: '2-digit' }))
  const counts = exceptionCounts(pulse)
  const alert = pulse.stale || pulse.flow.pace === 'idle'
  return (
    <div data-testid="pulse-head" className="flex min-w-0 flex-col gap-1">
      <p className="text-lg font-semibold">
        <Status tone={alert ? 'warn' : pulse.flow.pace === 'under' ? 'neutral' : 'good'}>{words.line}</Status>
      </p>
      <div
        data-testid="pulse-exceptions"
        className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground"
        title={pulse.exceptions.map((e) => e.words).join('. ') || undefined}
      >
        {EXCEPTION_KINDS.map((kind) => (
          <ExceptionLink key={kind} kind={kind} count={counts[kind]} />
        ))}
      </div>
    </div>
  )
}

/** Needs you, only while something waits for him: the oldest item and how many more. */
// fallow-ignore-next-line unused-export -- deleted by row wv-pulse-clean
export function NeedsBanner({ count, oldest, now }: { count: number; oldest?: NeedItem; now: number }) {
  if (count === 0) return null
  return (
    <Link
      to="/needs-you"
      data-testid="pulse-needs"
      className="flex min-w-0 items-center gap-3 rounded-lg border px-3 py-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span className="shrink-0 whitespace-nowrap">
        <Status tone="accent">{count === 1 ? '1 needs you' : `${count} need you`}</Status>
      </span>
      {oldest ? (
        <>
          <span className="min-w-0 truncate">{oldest.title}</span>
          <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">{ageShort(oldest.since, now)}</span>
        </>
      ) : null}
    </Link>
  )
}
