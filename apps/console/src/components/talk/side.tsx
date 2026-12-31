import { ArrowLineRightIcon, SidebarSimpleIcon } from '@phosphor-icons/react'
import { cn } from 'basalt-ui/core/cn'
import { Button } from 'basalt-ui/ui/button'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Tabs, TabsList, TabsTrigger } from 'basalt-ui/ui/tabs'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import type { ReactNode } from 'react'
import { TAB_WORDS, type TalkTab } from '@/lib/talk'

/** The room's tab among the chat's own. */
const ROOM_TAB = 'room'

/** The row of tabs over what stands beside the talk. */
export function TabRow({
  tabs,
  tab,
  onTab,
  fold,
  onClose,
  counts,
  room,
  add,
}: {
  /** what waits for him behind a tab; a zero is not drawn */
  counts?: Partial<Record<TalkTab, number>>
  tabs: readonly TalkTab[]
  tab: TalkTab
  onTab: (tab: TalkTab) => void
  /** the button that folds the talk away, where there is one */
  fold?: { folded: boolean; toggle: () => void } | undefined
  /** the button that folds the side to its strip, where there is one */
  onClose?: (() => void) | undefined
  /** the room beside the chat: its tab, whether it is the one drawn, and what its tab offers */
  room?: { name: string; shown: boolean; show: () => void; acts: ReactNode } | undefined
  /** the last tab, "+" */
  add?: ReactNode
}) {
  return (
    // with a room's tab the row is long: its tabs or acts take a second line before one is cut
    <div className={cn('flex min-w-0 items-center gap-2 pointer-coarse:min-h-11', room && 'flex-wrap')}>
      {fold ? (
        <Tooltip label={fold.folded ? 'Show the talk (Mod+.)' : 'Fold the talk away (Mod+.)'}>
          <Button
            variant="ghost"
            size="sm"
            shape="icon"
            data-basalt-hit=""
            aria-label={fold.folded ? 'Show the talk' : 'Fold the talk away'}
            aria-pressed={fold.folded}
            onClick={fold.toggle}
          >
            <SidebarSimpleIcon />
          </Button>
        </Tooltip>
      ) : null}
      <Tabs
        className="max-w-full min-w-0"
        value={room?.shown ? ROOM_TAB : tab}
        onValueChange={(value) =>
          value === ROOM_TAB ? room?.show() : onTab(tabs.find((one) => one === value) ?? 'talk')
        }
      >
        <TabsList {...(room ? { className: 'flex-wrap' } : {})}>
          {tabs.map((one) => (
            <TabsTrigger key={one} value={one} {...(counts?.[one] ? { count: counts[one] } : {})}>
              {TAB_WORDS[one]}
            </TabsTrigger>
          ))}
          {room ? <TabsTrigger value={ROOM_TAB}>{room.name}</TabsTrigger> : null}
        </TabsList>
      </Tabs>
      {add}
      {room?.shown ? <div className="ml-auto flex items-center">{room.acts}</div> : null}
      {onClose ? (
        <Tooltip label="Fold the side away">
          <Button
            className="ml-auto"
            variant="ghost"
            size="sm"
            shape="icon"
            data-basalt-hit=""
            aria-label="Fold the side away"
            onClick={onClose}
          >
            <ArrowLineRightIcon />
          </Button>
        </Tooltip>
      ) : null}
    </div>
  )
}

/** A side tab's content in its own scroller. */
export function SideScroll({ children }: { children: ReactNode }) {
  return (
    <div className="@container min-h-0 flex-1" data-testid="talk-side">
      <ScrollArea className="max-h-full">
        <div className="flex min-w-0 flex-col gap-3 p-3">{children}</div>
      </ScrollArea>
    </div>
  )
}
