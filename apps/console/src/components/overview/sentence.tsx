import type { NowHead } from '@software-factory/contract'
import { ArrowRightIcon, ArrowSquareOutIcon, ClockCountdownIcon } from '@phosphor-icons/react'
import { linkOptions } from '@tanstack/react-router'
import type { HeadAction } from 'basalt-ui/cards'
import { externalHref } from 'basalt-ui'
import { navTarget } from 'basalt-ui/router'
import { usePhone } from 'basalt-ui/page'
import { Status } from 'basalt-ui/ui/status'
import { useState } from 'react'
import { HeadPart } from '@/components/overview/part'
import { headActs } from '@/components/page'
import { AskAbout } from '@/components/talk/ask-about'
import { type Figures, figureWords } from '@/lib/now'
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
 * The answer of the Overview in one line: what came out while he was away, else what holds the factory back, and the
 * figures of now behind it. It never changes under a pointer: what he is about to press stays where it is, with its own reading time.
 */
export function Sentence({
  reading,
  figures,
  readArgs,
  onNow,
}: {
  reading: Reading<NowHead>
  /** the Overview's one line carries them; without them the why stands under the sentence */
  figures?: Figures
  readArgs: string[]
  /** the way out of a stretch of hours: with the head, where a touch finds it without scrolling */
  onNow?: () => void
}) {
  const [held, setHeld] = useState<Reading<NowHead> | null>(null)
  const shown = held ?? reading
  const said = figures ? figureWords(figures) : null
  // on a phone the figures take a line of their own: beside the headline they would be cut
  const phone = usePhone()
  const why = useWhy()
  // an absence says since when, a stretch what it shows, an idle factory why new work is stopped; else why so little
  // runs, where no figures stand beside
  const second = (kind: NowHead['kind'], line: string | null) => {
    if (kind === 'away' || onNow || (kind === 'idle' && line)) return [line]
    return figures ? [] : [why ?? line]
  }
  return (
    <div
      data-testid="overview-sentence"
      className="min-w-0"
      onPointerEnter={() => setHeld(reading.state === 'live' || reading.state === 'old' ? reading : null)}
      onPointerLeave={() => setHeld(null)}
    >
      <HeadPart name="sentence" reading={shown}>
        {({ kind, title, line, under }) => {
          // beside an act the line would wrap under it and take half of its touch target
          const below = !figures || phone || Boolean(under?.action)
          const now = onNow || said === null ? null : said
          const away = kind === 'away' && !onNow ? line : null
          // under a verdict that is not the limit's, the limit stands here in small
          const status = under?.needsHim ? (
            <Status key="under" tone="warn">
              {under.words}
            </Status>
          ) : (
            (under?.words ?? null)
          )
          const ask = <AskAbout label={title} value={line ?? title} read="now" args={readArgs} at={shown.readAt} />
          return {
            sentence: title,
            // the head of a held stretch speaks of past hours, never what the Overview says now
            kept: onNow === undefined,
            facts: [
              ...(!below && !onNow && !(kind === 'idle' && line) ? [] : second(kind, line)),
              // the figures of now would read as the figures of past hours
              ...(below ? [now, status] : []),
            ],
            // on a phone it would wrap between the sentence and its facts: it stands under the head
            ...(phone
              ? { after: ask }
              : {
                  aside: (
                    // above the facts: a line that runs under it would take the lower half of its touch target
                    <span className="relative z-1 inline-flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                      {!below && now !== null ? (
                        <span className="text-muted-foreground tabular-nums">{now}</span>
                      ) : null}
                      {!below && figures && away !== null ? (
                        <span className="text-muted-foreground">{away}</span>
                      ) : null}
                      {below || !status ? null : <span className="text-muted-foreground">{status}</span>}
                      {ask}
                    </span>
                  ),
                }),
            actions: headActs([
              ...(onNow ? [{ id: 'now', label: 'Back to now', icon: ClockCountdownIcon, run: onNow }] : []),
              ...(under?.action ? [actOf(under.action)] : []),
            ]),
          }
        }}
      </HeadPart>
    </div>
  )
}
