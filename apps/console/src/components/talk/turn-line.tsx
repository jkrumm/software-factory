import type { ReactNode } from 'react'
import { WorkLines } from '@/components/agent/work-lines'
import { Fold, workedWords } from '@/components/talk/turn-work'
import type { TurnWork } from '@/lib/work-lines'

/**
 * The one line of a turn, under its answer: what it worked, what it ordered, when. A press opens the steps and the
 * orders; where there is nothing to open it is plain words.
 */
export function TurnLine({
  said,
  work,
  orders,
  time,
  menu,
  children,
}: {
  /** who spoke, where it is not the agent */
  said?: string | undefined
  /** of an answered turn; null: nothing is known of it */
  work: TurnWork | null
  orders: string | null
  /** when the answer was stored; null: it has none yet */
  time: string | null
  menu?: ReactNode
  /** what the press opens beside the steps: the orders, their cards with them; null: none */
  children: ReactNode
}) {
  const words = [said, work ? workedWords(work) : null, orders, time].filter(Boolean).join(' · ')
  if (words === '') return null
  const opens = (work?.lines.length ?? 0) > 0 || children !== null
  return (
    <div className="flex min-w-0 items-start gap-1" data-testid="talk-turn">
      <div className="min-w-0 flex-1">
        {opens ? (
          <Fold words={words} line>
            <div className="flex min-w-0 flex-col gap-2 py-2">
              {work && work.lines.length > 0 ? <WorkLines lines={work.lines} timed={false} /> : null}
              {children}
            </div>
          </Fold>
        ) : (
          <p className="min-h-5 text-xs leading-5 text-muted-foreground tabular-nums">{words}</p>
        )}
      </div>
      {menu}
    </div>
  )
}
