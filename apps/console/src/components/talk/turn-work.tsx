import { CaretRightIcon } from '@phosphor-icons/react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { WorkLines } from '@/components/agent/work-lines'
import { lengthWords, type TurnWork } from '@/lib/work-lines'
import { NOW_WORDS } from '@software-factory/contract'
import type { ReactNode } from 'react'

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

/** "Worked 4 min, 2 helpers": what an answered turn's work came to. */
export const workedWords = (work: TurnWork): string =>
  `Worked ${lengthWords(work.seconds * 1000)}${work.helperCount > 0 ? `, ${count(work.helperCount, 'helper')}` : ''}`

/** A line that opens what is under it; `line`: the quiet 20 px line of a turn, its caret behind the words. */
export function Fold({ words, children, line }: { words: ReactNode; children: ReactNode; line?: boolean }) {
  const caret = <CaretRightIcon aria-hidden="true" className="size-3 shrink-0 group-data-open:rotate-90" />
  return (
    <Collapsible>
      <CollapsibleTrigger
        className="group flex"
        onClick={(event) => {
          const trigger = event.currentTarget
          if (trigger.hasAttribute('data-open')) return
          // at its end the conversation follows what grows: bring the clicked line back, so the whole opens below it
          setTimeout(() => trigger.scrollIntoView({ block: 'nearest' }), 150)
        }}
      >
        {line ? (
          <span className="flex min-h-5 items-center gap-1 text-left text-xs text-muted-foreground tabular-nums pointer-coarse:min-h-11">
            {words}
            {caret}
          </span>
        ) : (
          <span className="flex items-center gap-2 text-sm text-muted-foreground pointer-coarse:min-h-11">
            {caret}
            {words}
          </span>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  )
}

/**
 * What the agent does about a message, under it while it works: its newest sentences and its helpers. Once answered it
 * stands in the turn's line (`turn-line.tsx`). The names of files and commands are on the agent's page.
 */
export function TurnWorkView({ work }: { work: TurnWork }) {
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="talk-work">
      {work.lines.length > 0 ? <WorkLines lines={work.lines} timed={false} /> : null}
      {work.helpers.length > 0 ? (
        <Fold words={`${count(work.helpers.length, 'helper')} ${NOW_WORDS.atWork.word}`}>
          <ul className="flex flex-col gap-1 pt-1 pl-5 text-sm text-muted-foreground">
            {work.helpers.map((helper) => (
              <li key={helper.id} className="wrap-anywhere">
                {helper.title}
              </li>
            ))}
          </ul>
        </Fold>
      ) : null}
    </div>
  )
}
