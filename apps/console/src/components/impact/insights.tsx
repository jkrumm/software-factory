import { Link } from '@tanstack/react-router'
import type { ThreadsView } from '@software-factory/contract'
import { notify } from 'basalt-ui'
import { DividedItem, DividedList, Facts, Section } from 'basalt-ui/page'
import { Pairs } from '@/components/impact/twice'
import { Button, buttonVariants } from 'basalt-ui/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { CopyIcon, EyeSlashIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { actCommand, type InsightCard, INSIGHTS_SHOWN } from '@/lib/impact'
import { listOf } from '@/lib/shipped'

/** Whether the changes behind an insight are a list of shipped changes of its product. */
const hasChanges = (rule: InsightCard['rule']): boolean => rule === 'not-live' || rule === 'paused-changing'

/** How many changes an open "Why" lists before the rest is asked for. */
const WHY_PAIRS = 5

function CardPairs({ pairs }: { pairs: NonNullable<InsightCard['pairs']> }) {
  const [all, setAll] = useState(false)
  const more = all ? 0 : pairs.length - WHY_PAIRS
  return (
    <>
      <Pairs pairs={all ? pairs : pairs.slice(0, WHY_PAIRS)} />
      {more > 0 ? (
        <Button size="sm" variant="ghost" className="justify-self-start" onClick={() => setAll(true)}>
          {more} more changes
        </Button>
      ) : null}
    </>
  )
}

function Why({ card }: { card: InsightCard }) {
  return (
    <div data-testid="insight-why" className="grid min-w-0 gap-2 pt-2 text-sm">
      <Facts
        rows={[
          { label: 'How it was counted', value: card.counted },
          { label: 'Source', value: card.source },
          { label: 'What could be wrong', value: card.couldBeWrong },
          { label: 'Read again', value: card.nextReading },
        ]}
      />
      {hasChanges(card.rule) ? (
        <Link
          {...listOf({ window: '30d', product: card.product })}
          className={`${buttonVariants({ variant: 'ghost', size: 'sm' })} justify-self-start`}
        >
          The changes there
        </Link>
      ) : null}
      {card.pairs ? <CardPairs pairs={card.pairs} /> : null}
    </div>
  )
}

function Card({
  card,
  products,
  old,
  busy,
  dismiss,
}: {
  card: InsightCard
  products: ThreadsView['on'] | undefined
  old: boolean
  busy: boolean
  dismiss: (id: number) => void
}) {
  const copy = (act: string) =>
    navigator.clipboard.writeText(actCommand({ id: card.id, product: card.product, act }, products)).then(
      () => notify('success', { message: 'Command copied. Run it to say it in a chat.' }),
      () => notify('error', { title: 'Not copied', message: 'The browser did not let the clipboard be written.' }),
    )
  return (
    <DividedItem>
      <div data-testid="insight" className="grid min-w-0 gap-2">
        <p className="font-medium wrap-anywhere">{card.claim}</p>
        <p className="tabular-nums">
          {card.figure === null ? null : <span className="font-semibold">{card.figure} </span>}
          <span className="text-sm text-muted-foreground">{card.window}</span>
        </p>
        {/* an act naming a plan is longer than a button can hold: the sentence wraps, the button copies it */}
        {card.act === null || old ? null : <p className="text-sm wrap-anywhere">{card.act}</p>}
        <Collapsible>
          <div className="flex flex-wrap items-center gap-1">
            {card.act === null || old ? null : (
              <Button size="sm" data-act="insight" onClick={() => void copy(card.act ?? '')}>
                <CopyIcon aria-hidden />
                Copy command
              </Button>
            )}
            <CollapsibleTrigger>Why</CollapsibleTrigger>
            {old ? null : (
              <Button
                size="sm"
                variant="ghost"
                data-act="not-useful"
                className="ml-auto"
                disabled={busy}
                onClick={() => dismiss(card.id)}
              >
                <EyeSlashIcon aria-hidden />
                Not useful
              </Button>
            )}
          </div>
          <CollapsibleContent>
            <Why card={card} />
          </CollapsibleContent>
        </Collapsible>
        {card.done === null ? null : <p className="text-sm text-muted-foreground">{card.done}</p>}
      </div>
    </DividedItem>
  )
}

/** At most three things worth an act, the rest behind "1 more". With none the part is not drawn. */
export function Insights({
  cards,
  ...rest
}: {
  cards: readonly InsightCard[]
  products: ThreadsView['on'] | undefined
  old: boolean
  busy: boolean
  dismiss: (id: number) => void
}) {
  const [all, setAll] = useState(false)
  if (cards.length === 0) return null
  const shown = all ? cards : cards.slice(0, INSIGHTS_SHOWN)
  const more = cards.length - shown.length
  return (
    <Section title="Worth an act">
      <div data-testid="insights" className="min-w-0">
        <DividedList label="Worth an act">
          {shown.map((card) => (
            <Card key={card.id} card={card} {...rest} />
          ))}
        </DividedList>
      </div>
      {more > 0 ? (
        <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
          {more} more
        </Button>
      ) : null}
    </Section>
  )
}
