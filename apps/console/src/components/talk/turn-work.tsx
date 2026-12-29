import { CaretRightIcon } from '@phosphor-icons/react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { WorkLines } from '@/components/agent/work-lines'
import { lengthWords, type TurnWork } from '@/lib/work-lines'
import { NOW_WORDS } from '@software-factory/contract'

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

function Fold({ words, children }: { words: string; children: React.ReactNode }) {
  return (
    <Collapsible>
      <CollapsibleTrigger
        className="group flex"
        onClick={(event) => {
          const line = event.currentTarget
          if (line.hasAttribute('data-open')) return
          // at its end the conversation follows what grows: bring the clicked line back, so the whole opens below it
          setTimeout(() => line.scrollIntoView({ block: 'nearest' }), 150)
        }}
      >
        <span className="flex items-center gap-2 text-sm text-muted-foreground pointer-coarse:min-h-11">
          <CaretRightIcon aria-hidden="true" className="size-3 shrink-0 group-data-open:rotate-90" />
          {words}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  )
}

/**
 * What the agent did about a message, under it: while it works its newest sentences and its helpers, after the answer one
 * line that opens the whole. The names of files and commands are on the agent's page.
 */
export function TurnWorkView({ work }: { work: TurnWork }) {
  if (!work.open) {
    const helpers = work.helperCount > 0 ? `, ${count(work.helperCount, 'helper')}` : ''
    return (
      <div data-testid="talk-worked">
        <Fold words={`Worked for ${lengthWords(work.seconds * 1000)}${helpers}`}>
          <div className="pt-2">
            <WorkLines lines={work.lines} timed={false} />
          </div>
        </Fold>
      </div>
    )
  }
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
