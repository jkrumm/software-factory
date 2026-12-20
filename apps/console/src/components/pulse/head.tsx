import type { HeadlineTarget, NeedItem, PulseModel } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import type { QueryStateLike } from 'basalt-ui/cards'
import { useSizeClass } from 'basalt-ui/page'
import { cn } from 'basalt-ui/core/cn'
import { Card, CardPhase } from 'basalt-ui/ui/card'
import { Status } from 'basalt-ui/ui/status'
import { Fragment } from 'react'
import { ageShort } from '@/lib/pulse-page'

const LINK =
  'rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'

/** Where a part of the headline is looked at: the runway on this page, what waits on him, or Capacity. */
const HEADLINE_LINK: Record<HeadlineTarget, { to: '/' | '/needs-you' | '/factory'; hash?: string }> = {
  board: { to: '/', hash: 'pulse-runway' },
  needs: { to: '/needs-you' },
  capacity: { to: '/factory' },
}

/** The factory in one sentence, as the server words it; every part that has a place is a link to it. */
export function Headline({ pulse, query }: { pulse?: PulseModel; query: QueryStateLike }) {
  // the tablet's one screen holds the roadmap under the sentence: a size down keeps it to as few lines as it can
  const tablet = useSizeClass() === 'medium'
  if (!pulse)
    return (
      <Card flush data-testid="pulse-head-phase">
        <CardPhase phase={query} className="flex flex-col" skeleton={{ height: 28 }}>
          {null}
        </CardPhase>
      </Card>
    )
  return (
    <p data-testid="pulse-head" className={cn('min-w-0 font-semibold text-balance', tablet ? 'text-base' : 'text-lg')}>
      {pulse.headline.parts.map((part, at) => {
        const first = at === 0 ? part.text.charAt(0).toUpperCase() + part.text.slice(1) : part.text
        // a range ("2–3 h") stays on one line: no break beside its dash
        const words = first.replace(/(\d)–(\d)/g, '$1\u2060–\u2060$2')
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
