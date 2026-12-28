import { SidebarSimpleIcon } from '@phosphor-icons/react'
import { ControlHome } from 'basalt-ui/controls'
import { cn } from 'basalt-ui/core/cn'
import { Button } from 'basalt-ui/ui/button'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Select } from 'basalt-ui/ui/select'
import { Tabs, TabsList, TabsTrigger } from 'basalt-ui/ui/tabs'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import type { ReactNode } from 'react'
import { PLANS_AS_ROWS, TAB_WORDS, type ChatPlan, type TalkTab } from '@/lib/talk'

/** The room's tab among the chat's own. */
const ROOM_TAB = 'room'

/** The picker's value for "no plan named": the rows of an undertaking with many plans. */
const ALL = 'all'

/** The row of tabs over what stands beside the talk, with the plan picker at its end. */
export function TabRow({
  tabs,
  tab,
  onTab,
  plans,
  plan,
  onPlan,
  fold,
  counts,
  room,
  add,
}: {
  /** what waits for him behind a tab; a zero is not drawn */
  counts?: Partial<Record<TalkTab, number>>
  tabs: readonly TalkTab[]
  tab: TalkTab
  onTab: (tab: TalkTab) => void
  /** in the order of the picker; empty where the tab shows no plan */
  plans: readonly ChatPlan[]
  /** the open plan, else null */
  plan: string | null
  onPlan: (plan: string) => void
  /** the button that folds the talk away, where there is one */
  fold?: { folded: boolean; toggle: () => void } | undefined
  /** the room beside the chat: its tab, whether it is the one drawn, and what its tab offers */
  room?: { name: string; shown: boolean; show: () => void; acts: ReactNode } | undefined
  /** the last tab, "+" */
  add?: ReactNode
}) {
  const many = plans.length > PLANS_AS_ROWS
  return (
    // with a room's tab or a plan picker the row is long: its tabs, acts or picker take a second line before one is cut
    <div
      className={cn(
        'flex min-w-0 items-center gap-2 pointer-coarse:min-h-11',
        (room || plans.length > 1) && 'flex-wrap',
      )}
    >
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
      {plans.length > 1 ? (
        <div className="ml-auto max-w-56 min-w-0">
          <ControlHome home="view-mode">
            <Select
              aria-label="Plan"
              size="sm"
              className="w-full"
              value={plan ?? (many ? ALL : (plans[0]?.plan ?? ALL))}
              onValueChange={(value) => onPlan(value === ALL || value === null ? '' : value)}
              options={[
                ...(many ? [{ value: ALL, label: `All ${plans.length} plans` }] : []),
                ...plans.map((one) => ({ value: one.plan, label: one.name })),
              ]}
            />
          </ControlHome>
        </div>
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
