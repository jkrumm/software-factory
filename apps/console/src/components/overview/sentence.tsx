import type { NowHead } from '@software-factory/contract'
import { ArrowRightIcon, ArrowSquareOutIcon, ClockCountdownIcon } from '@phosphor-icons/react'
import { linkOptions } from '@tanstack/react-router'
import type { HeadAction } from 'basalt-ui/cards'
import { externalHref } from 'basalt-ui'
import { navTarget } from 'basalt-ui/router'
import { Status } from 'basalt-ui/ui/status'
import { useState } from 'react'
import { HeadPart } from '@/components/overview/part'
import { headActs } from '@/components/page'
import { AskAbout } from '@/components/talk/ask-about'
import type { Reading } from '@/lib/sealed'
import { useWhy } from '@/queries/now'

/** An address outside the Console opens beside it, a path of its own in place. */
const actOf = ({ words, target }: NonNullable<NonNullable<NowHead['under']>['action']>): HeadAction => ({
  id: 'under',
  label: words,
  ...(target.startsWith('/')
    ? { icon: ArrowRightIcon, href: navTarget(linkOptions({ to: target as never })) }
    : { icon: ArrowSquareOutIcon, href: externalHref(target) }),
})

/**
 * The answer of the Overview: what came out while he was away, else what holds the factory back and what it does about it.
 * It never changes under a pointer: what he is about to press stays where it is, with its own reading time.
 */
export function Sentence({
  reading,
  readArgs,
  onNow,
}: {
  reading: Reading<NowHead>
  readArgs: string[]
  /** the way out of a stretch of hours: with the head, where a touch finds it without scrolling */
  onNow?: () => void
}) {
  const [held, setHeld] = useState<Reading<NowHead> | null>(null)
  const shown = held ?? reading
  const why = useWhy()
  return (
    <div
      data-testid="overview-sentence"
      className="min-w-0"
      onPointerEnter={() => setHeld(reading.state === 'live' || reading.state === 'old' ? reading : null)}
      onPointerLeave={() => setHeld(null)}
    >
      <HeadPart name="sentence" reading={shown}>
        {({ kind, title, line, under }) => ({
          sentence: title,
          // the head of a held stretch speaks of past hours, never what the Overview says now
          kept: onNow === undefined,
          // one line of why: an absence says since when, a stretch nothing; else the server's line of why so little runs,
          // and the verdict's own sentence only where there is none.
          facts: [
            kind === 'away' || onNow ? line : (why ?? line),
            kind === 'away' && !onNow ? why : undefined,
            under?.needsHim ? (
              <Status key="under" tone="warn">
                {under.words}
              </Status>
            ) : (
              under?.words
            ),
          ],
          // above the facts: the why line runs under it and would take the lower half of its touch target
          aside: (
            <span className="relative z-1">
              <AskAbout label={title} value={line ?? title} read="now" args={readArgs} at={shown.readAt} />
            </span>
          ),
          actions: headActs([
            ...(onNow ? [{ id: 'now', label: 'Back to now', icon: ClockCountdownIcon, run: onNow }] : []),
            ...(under?.action ? [actOf(under.action)] : []),
          ]),
        })}
      </HeadPart>
    </div>
  )
}
