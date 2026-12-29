import { Link } from '@tanstack/react-router'
import { cn, vars } from 'basalt-ui/core/cn'
import { agentLink } from '@/lib/flow-links'
import { PART_WORDS, PARTS, type Served, type StandingCard } from '@/lib/flow-room'

const STATE_DOT = {
  awake: 'bg-foreground',
  asleep: 'border-2 border-muted-foreground',
  paused: 'hatch-wait border border-muted-foreground',
  off: 'border border-border',
} as const

/** `tall`: the act on a line of its own, where the part above is narrow. */
function Agent({ card, tall }: { card: StandingCard; tall: boolean }) {
  return (
    <li className="min-w-0">
      <Link
        {...agentLink(card.id)}
        data-standing={card.id}
        data-state={card.state}
        className={cn(
          'flex min-w-0 items-baseline gap-x-2 rounded-md text-xs focus-ring hover:bg-muted pointer-coarse:min-h-11 pointer-coarse:items-center',
          tall && 'flex-wrap',
        )}
      >
        <span aria-hidden className={cn('size-2 shrink-0 self-center rounded-full', STATE_DOT[card.state])} />
        <span className="shrink-0 font-medium">{card.name}</span>
        {card.time ? <span className="shrink-0 text-muted-foreground tabular-nums">{card.time}</span> : null}
        <span className={cn('min-w-0 truncate text-muted-foreground', tall && 'basis-full pl-4')}>{card.act}</span>
      </Link>
    </li>
  )
}

/**
 * The standing agents as one strip below the picture, each with its last act, each under the part it serves: `widths` are
 * those parts' px where the picture runs from left to right, else each group says its part. A press opens its panel.
 */
export function Strip({ standing, widths }: { standing: StandingCard[]; widths?: Record<Served, number> }) {
  if (standing.length === 0) return null
  const groups = PARTS.map((part) => ({ part, cards: standing.filter((card) => card.part === part) }))
  return (
    <section
      aria-label="Standing agents"
      data-testid="flow-standing"
      className={cn('min-w-0 border-t pt-3', widths ? 'flex' : 'grid gap-3 @regular:grid-cols-2')}
    >
      {groups.map(({ part, cards }) =>
        cards.length === 0 && !widths ? null : (
          <div
            key={part}
            data-part-of={part}
            className={cn('min-w-0', widths && 'w-(--part) shrink-0 pr-4')}
            style={vars({ '--part': `${widths?.[part] ?? 0}px` })}
          >
            {widths ? null : <p className="pb-1 text-xs text-muted-foreground">{PART_WORDS[part]}</p>}
            <ul
              aria-label={PART_WORDS[part]}
              className={cn('grid content-start gap-1', widths && part === 'stations' && 'grid-cols-2 gap-x-4')}
            >
              {cards.map((card) => (
                <Agent key={card.id} card={card} tall={widths !== undefined} />
              ))}
            </ul>
          </div>
        ),
      )}
    </section>
  )
}
