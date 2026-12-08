import {
  ChatTextIcon,
  FileTextIcon,
  FlagIcon,
  FunnelIcon,
  HandIcon,
  type Icon,
  MapTrifoldIcon,
  PauseIcon,
  SignpostIcon,
} from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { shotState } from 'basalt-ui/data'
import { Badge } from 'basalt-ui/ui/badge'
import type { MouseEvent, ReactNode } from 'react'
import { ListCard, ROW_LINK } from '@/components/pulse/list-card'
import { EMPTY_CAUSE, type NextLine, nextLines } from '@/lib/next-page'
import { isPlainClick, openPeek } from '@/lib/peek'
import { ageShort } from '@/lib/pulse-page'
import { needsFilters } from '@/lib/filters'
import { useNeeds } from '@/queries/needs'

const KIND: Record<NextLine['kind'], { icon: Icon; word: string }> = {
  errand: { icon: HandIcon, word: 'Errand' },
  decision: { icon: SignpostIcon, word: 'Decision' },
  review: { icon: FileTextIcon, word: 'Review' },
  gate: { icon: FlagIcon, word: 'Gate' },
  comment: { icon: ChatTextIcon, word: 'Comment ask' },
  switch: { icon: FunnelIcon, word: 'Queue switch' },
  pause: { icon: PauseIcon, word: 'Paused Issue' },
  planning: { icon: MapTrifoldIcon, word: 'Planning' },
}

function Words({ line }: { line: NextLine }) {
  const { target, words } = line
  const body: ReactNode = <span className="line-clamp-2 break-words">{words}</span>
  if (target === null) return body
  if (target.type === 'issue')
    return (
      <Link to="/issues/$id" params={{ id: target.id }} data-keynav="" className={ROW_LINK}>
        {body}
      </Link>
    )
  if (target.type === 'switches')
    return (
      <Link to="/needs-you" data-keynav="" className={ROW_LINK}>
        {body}
      </Link>
    )
  // the item opens in the peek, over the Pulse; a modifier click still takes the page
  const peek = (event: MouseEvent) => {
    if (!isPlainClick(event)) return
    event.preventDefault()
    openPeek({ kind: 'need', id: target.id })
  }
  return (
    <Link
      to="/needs-you"
      search={needsFilters.field.item.link(target.id).search}
      onClick={peek}
      data-keynav=""
      className={ROW_LINK}
    >
      {body}
    </Link>
  )
}

function Line({ line, now }: { line: NextLine; now: number }) {
  const kind = KIND[line.kind]
  return (
    <li data-testid="next-line" className="relative flex min-w-0 gap-2 rounded-md px-2 py-1.5 has-[a]:hover:bg-muted">
      <span className="flex h-5 shrink-0 items-center text-muted-foreground" title={kind.word}>
        <kind.icon aria-hidden="true" className="size-icon" />
        <span className="sr-only">{kind.word}: </span>
      </span>
      <div className="flex min-w-0 grow flex-col gap-1 text-sm">
        <div className="flex items-start gap-2">
          <div className="min-w-0 grow">
            <Words line={line} />
          </div>
          {line.since ? (
            <span className="shrink-0 text-xs leading-5 text-muted-foreground tabular-nums">
              {ageShort(line.since, now)}
            </span>
          ) : null}
        </div>
        {line.holds || line.defaultWords ? (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
            {line.holds ? <Badge tone={line.holds.tone}>{line.holds.words}</Badge> : null}
            {line.defaultWords ? <span>{line.defaultWords}</span> : null}
          </p>
        ) : null}
        {line.tried ? <p className="line-clamp-2 text-xs break-words text-muted-foreground">{line.tried}</p> : null}
      </div>
    </li>
  )
}

/** What is next for him: at most five of his acts and holds, in the read's order. It reads and moves no marker. */
export function NextForYou({ now }: { now: number }) {
  const query = shotState(useNeeds())
  const lines = query.data ? nextLines(query.data) : []
  return (
    <ListCard
      name="pulse-next"
      title="Next for you"
      info="Your Errands, Decisions, reviews and gates and the holds you set, the one that holds the most first, then the product that runs dry first. At most five."
      query={query}
      empty={lines.length === 0}
      cause={EMPTY_CAUSE.next}
      height={252}
    >
      <ol className="flex flex-col">
        {lines.map((line) => (
          <Line key={line.key} line={line} now={now} />
        ))}
      </ol>
    </ListCard>
  )
}
