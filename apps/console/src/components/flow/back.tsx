import { COUNT } from '@/components/flow/frame'
import { Link } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { listLink } from '@/lib/flow-links'
import { BACK_LISTS, type Back, refusedWords } from '@/lib/flow-picture'
import { format } from '@/lib/format'
import type { CSSProperties, ReactNode } from 'react'

/** A return: a line that leaves on the right, runs back under the picture and ends in an arrow up on the left. */
export function Return({
  className,
  style,
  children,
}: {
  className?: string
  style?: CSSProperties
  children: ReactNode
}) {
  return (
    <div
      className={cn('relative flex min-w-0 justify-center rounded-b-lg border-x-2 border-b-2 border-border', className)}
      style={style}
    >
      <svg aria-hidden viewBox="0 0 10 8" className="absolute -top-2 -left-px h-2 w-2.5 -translate-x-1/2 fill-border">
        <path d="M0 8 L5 0 L10 8 Z" />
      </svg>
      <div className="min-w-0 translate-y-1/2 self-end bg-background px-2">{children}</div>
    </div>
  )
}

/** What came back after it was live: each part opens its list. `refused`: the landings too, where no line draws them. */
export function CameBack({ back, refused, className }: { back: Back; refused?: boolean; className?: string }) {
  const parts = [
    { id: BACK_LISTS.faults, count: back.faults, words: back.faults === 1 ? 'fault filed' : 'faults filed' },
    { id: BACK_LISTS.again, count: back.again, words: 'broke again' },
    {
      id: BACK_LISTS.undone,
      count: back.undone,
      words: back.undone === null ? 'deploys put back: not read' : 'deploys put back',
    },
  ]
  return (
    <p
      data-testid="flow-back"
      className={cn('flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground', className)}
    >
      <span>Came back:</span>
      {parts.map((part) => (
        <Link key={part.id} {...listLink(part.id)} data-back={part.id} className={cn(COUNT, 'text-foreground')}>
          {/* one child: by touch the link is a flex box, which would drop the space between two */}
          <span>
            {part.count === null ? null : `${format.number(part.count)} `}
            <span className="font-normal">{part.words}</span>
          </span>
        </Link>
      ))}
      {refused && back.refused > 0 ? (
        <Link {...listLink(BACK_LISTS.refused)} data-back={BACK_LISTS.refused} className={cn(COUNT, 'font-normal')}>
          {refusedWords(back.refused)}
        </Link>
      ) : null}
    </p>
  )
}
