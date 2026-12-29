import { Link } from '@tanstack/react-router'
import { CheckCircleIcon, ClockIcon, WarningIcon } from '@phosphor-icons/react'
import { RowList } from 'basalt-ui/cards'
import { cn } from 'basalt-ui/core/cn'
import { Button } from 'basalt-ui/ui/button'
import { Card } from 'basalt-ui/ui/card'
import { Swatch } from 'basalt-ui/ui/status'
import { useState } from 'react'
import { Part } from '@/components/overview/part'
import { TONE_TEXT } from '@/components/kit/tone'
import { LAMP, LINK } from '@/components/project/parts'
import { yoursControls } from '@/lib/filters'
import { CARDS_SHOWN, type FaultCard, type StepView, type WrongLine } from '@/lib/faults'
import type { Reading } from '@/lib/sealed'

/** A link that looks like one where no hover can show it. */
const SEEN_LINK = cn(
  LINK,
  'inline-flex min-h-6 items-center justify-self-start underline underline-offset-4 pointer-coarse:min-h-11',
)

/** The lamp beside a line, as tall as the line: red while it lasts. */
function Lamp({ lit }: { lit: boolean }) {
  return (
    <span className="flex h-6 shrink-0 items-center">
      <Swatch color={lit ? LAMP.bad : LAMP.neutral} />
    </span>
  )
}

/** The stroke of a step's bar: red from down until the way back, the accent for the way back, faint where nothing happened. */
const STROKE: Record<StepView['key'], string> = {
  change: LAMP.neutral,
  down: LAMP.bad,
  seen: LAMP.bad,
  repair: LAMP.bad,
  wayBack: LAMP.accent,
  up: LAMP.good,
}

/** Solid where it happened, hatched where nobody knows, fading to the right while it lasts. */
function Bar({ step }: { step: StepView }) {
  return (
    <svg aria-hidden="true" className={cn('h-1 w-full', step.state === 'open' && 'mask-r-from-0%')}>
      <line
        x1="0"
        x2="100%"
        y1="50%"
        y2="50%"
        strokeWidth="4"
        stroke={step.state === 'known' ? STROKE[step.key] : LAMP.neutral}
        {...(step.state === 'unknown' ? { strokeDasharray: '3 3' } : {})}
      />
    </svg>
  )
}

const MISSING_WORDS = { known: '', unknown: 'not known', open: 'not yet' } as const

/** The times of one fault side by side, stacked where the card is narrow. */
export function Strip({ steps }: { steps: readonly StepView[] }) {
  return (
    <ol aria-label="Times" className="grid grid-cols-3 gap-x-2 gap-y-3 @regular:grid-cols-6">
      {steps.map((step) => (
        <li key={step.key} data-state={step.state} className="grid min-w-0 content-start gap-1">
          <Bar step={step} />
          <span className="text-sm tabular-nums">
            {step.time ?? <span className="text-muted-foreground">{MISSING_WORDS[step.state]}</span>}
          </span>
          <span className="text-xs text-muted-foreground">{step.label}</span>
        </li>
      ))}
    </ol>
  )
}

/** One fault: what, since when, who is on it, when it is looked at again, and whether anything is his. */
function Fault({ card }: { card: FaultCard }) {
  const [open, setOpen] = useState(false)
  return (
    <Card>
      <div data-testid="fault-card" data-ended={card.ended} className="flex min-w-0 gap-2">
        <Lamp lit={!card.ended} />
        <div className="grid min-w-0 flex-1 content-start gap-2">
          <div className="flex min-w-0 items-start justify-between gap-x-4">
            <p
              className={cn(
                'min-w-0 text-md font-semibold wrap-anywhere',
                card.ended ? 'text-muted-foreground' : TONE_TEXT.bad,
              )}
            >
              {card.what}
            </p>
            <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
              <ClockIcon aria-hidden="true" />
              {open ? 'Hide times' : 'Times'}
            </Button>
          </div>
          <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground tabular-nums">
            <span>{card.since}</span>
            {card.onIt ? (
              <Link to="/issues/$id" params={{ id: String(card.onIt.issue) }} className={SEEN_LINK}>
                {card.onIt.words}
              </Link>
            ) : null}
            {card.looksAgain ? <span>{card.looksAgain}</span> : null}
          </p>
          {card.ended ? null : card.matter ? (
            <Link
              to="/yours"
              search={yoursControls.field.item.link(card.matter.id).search}
              className={cn(SEEN_LINK, 'text-sm')}
            >
              {card.matter.act}
            </Link>
          ) : (
            <p className="text-sm text-muted-foreground">{card.rest}</p>
          )}
          {open ? (
            <div className="grid gap-2">
              <Strip steps={card.steps} />
              {card.change ? (
                <p className="text-sm text-muted-foreground wrap-anywhere">
                  Changed before:{' '}
                  <Link to="/issues/$id" params={{ id: String(card.change.issue) }} className={SEEN_LINK}>
                    {card.change.title ?? `Issue ${card.change.issue}`}
                  </Link>
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </Card>
  )
}

/** Up to three cards, the rest behind one line. */
function Cards({ cards }: { cards: readonly FaultCard[] }) {
  const [all, setAll] = useState(false)
  if (cards.length === 0) return null
  const rest = cards.length - CARDS_SHOWN
  return (
    <section aria-label="Broken" data-shot="faults" className="grid gap-3">
      {(all ? cards : cards.slice(0, CARDS_SHOWN)).map((card) => (
        <Fault key={card.id} card={card} />
      ))}
      {rest > 0 ? (
        <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `${rest} more`}
        </Button>
      ) : null}
    </section>
  )
}

/** The cards above the limit: no fault, no place taken; a list that could not be read says so. */
export function FaultCards({
  reading,
  className,
  openOnly,
}: {
  reading: Reading<FaultCard[]>
  className?: string
  /** the Overview: a card only while its fault lasts, the ended one is a line of "Went wrong" */
  openOnly?: boolean
}) {
  // most days there is no card: nothing is held open while the first read is out
  if (reading.state === 'loading') return null
  return (
    <Part name="faults" reading={reading} height={0} className={cn('empty:hidden', className)}>
      {(cards) => <Cards cards={openOnly ? cards.filter((card) => !card.ended) : cards} />}
    </Part>
  )
}

/** "Went wrong": what is open and what was open in the last day. */
export function WentWrong({ reading }: { reading: Reading<WrongLine[]> }) {
  return (
    <Part name="went wrong" reading={reading} height={64} className="text-sm">
      {(lines) => (
        <div data-shot="went-wrong">
          <RowList
            size={48}
            label="Went wrong"
            items={lines.map((line) => ({
              key: line.id,
              label: line.what,
              detail: line.words,
              sign: line.open
                ? { icon: WarningIcon, label: 'Open', tone: 'bad' }
                : { icon: CheckCircleIcon, label: 'Over' },
            }))}
          />
        </div>
      )}
    </Part>
  )
}
