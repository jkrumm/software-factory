import type { ReactNode } from 'react'
import { FileTextIcon, ListChecksIcon, NotePencilIcon } from '@phosphor-icons/react'
import { Button } from 'basalt-ui/ui/button'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { type SideTab, TAB_WORDS } from '@/lib/talk'

const ICONS = { work: ListChecksIcon, result: FileTextIcon, notes: NotePencilIcon }

/** The side while nothing moves: a button a tab with its count, and a press opens the side there. */
export function SideStrip({
  tabs,
  counts,
  onOpen,
  add,
}: {
  tabs: readonly SideTab[]
  /** a zero is not drawn */
  counts: Partial<Record<SideTab, number>>
  onOpen: (tab: SideTab) => void
  /** what else can stand beside the talk, as at the end of the open side's tabs */
  add: ReactNode
}) {
  return (
    <div className="flex min-h-0 w-11 flex-col items-center gap-2 py-3" data-testid="talk-strip" data-shot="talk-strip">
      {tabs.map((tab) => {
        const Icon = ICONS[tab]
        const count = counts[tab] ?? 0
        const name = count > 0 ? `${TAB_WORDS[tab]}, ${count}` : TAB_WORDS[tab]
        return (
          <div key={tab} className="flex flex-col items-center">
            <Tooltip label={name}>
              <Button
                variant="ghost"
                size="sm"
                shape="icon"
                data-basalt-hit=""
                aria-label={name}
                onClick={() => onOpen(tab)}
              >
                <Icon />
              </Button>
            </Tooltip>
            {count > 0 ? (
              <span aria-hidden className="text-xs text-muted-foreground tabular-nums">
                {count}
              </span>
            ) : null}
          </div>
        )
      })}
      {add}
    </div>
  )
}
