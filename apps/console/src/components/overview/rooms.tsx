import { ColumnsIcon } from '@phosphor-icons/react'
import { Link, useNavigate, useRouter } from '@tanstack/react-router'
import type { ControlsSlot } from 'basalt-ui/controls'
import { cn } from 'basalt-ui/core/cn'
import { PageBar } from 'basalt-ui/page'
import { useHotkey } from 'basalt-ui/shell'
import { Button } from 'basalt-ui/ui/button'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { type ReactNode, use } from 'react'
import { useHours } from '@/components/overview/hours'
import { PageHeader } from '@/components/page'
import { besideAddress, pageAt, roomSearch } from '@/lib/beside'
import { PaneContext } from '@/lib/pane'
import { type Room, ROOMS } from '@/lib/rooms'
import { lastChat } from '@/lib/about'
import type { Reading } from '@/lib/sealed'
import { useScreenReading } from '@/lib/screen-reading'

/**
 * The head of a room, one line above its headline: the names of all rooms, this one marked, and at the right its filters
 * and "Beside a chat". Beside a chat the tab row names the room, so only its note and filters stand in the pane.
 */
export function RoomHead({
  here,
  reading,
  controls,
  note,
  at,
  children,
}: {
  here: Room
  /** the room's main reading: the header's status takes its time and its age */
  reading: Reading<unknown>
  controls?: ControlsSlot<'page' | 'global'>
  note?: string
  at?: string
  /** the room itself, which follows the line at once */
  children?: ReactNode
}) {
  const [hours] = useHours()
  useScreenReading(reading)
  const carried = at || hours ? { ...(at ? { at } : {}), ...hours } : null
  if (use(PaneContext) !== null)
    return (
      // oxlint-disable-next-line basalt/page-root -- beside a chat the room is a pane, no page: no basalt-ui gap
      <>
        <PageHeader title={here.name} {...(controls ? { controls } : {})} {...(note ? { note } : {})} />
        {children}
      </>
    )
  const shown = controls?.render()
  return (
    // oxlint-disable-next-line basalt/page-root -- a room's head and body, drawn inside Page, which holds the bar; no basalt-ui gap
    <div className="flex min-w-0 flex-col gap-4">
      <PageBar title={here.name} />
      <div className="flex min-w-0 flex-col gap-1">
        <div
          data-testid="room-line"
          className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-2 pointer-coarse:gap-y-3"
        >
          {/* its names wrap in one flow with the controls, so "Beside a chat" takes the room left of the last name */}
          <nav aria-label="Rooms" className="contents">
            {ROOMS.map((room) => (
              <Tooltip key={room.id} label={room.sentence}>
                <Link
                  to={room.to}
                  {...(carried ? { search: carried as never } : {})}
                  aria-current={room.id === here.id ? 'page' : undefined}
                  className={cn(
                    'inline-flex min-h-6 items-center rounded-md px-2 text-sm focus-ring pointer-coarse:min-h-11',
                    room.id === here.id
                      ? 'bg-muted font-medium text-foreground'
                      : 'text-muted-foreground hover:bg-muted',
                  )}
                >
                  {room.name}
                </Link>
              </Tooltip>
            ))}
          </nav>
          <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2 pointer-coarse:min-h-11 pointer-coarse:gap-y-3">
            {shown ? (
              <div data-slot="page-bar-controls" className="flex flex-wrap items-center justify-end gap-2">
                {shown}
              </div>
            ) : null}
            <ToChat room={here} />
          </div>
        </div>
        {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
      </div>
      {children}
    </div>
  )
}

/** Opens the chat he was in last with this room at its right, hour and filters kept. */
function ToChat({ room }: { room: Room }) {
  const navigate = useNavigate()
  const router = useRouter()
  const open = () => {
    const last = lastChat.get()
    const { pathname, search } = router.state.location
    void navigate({
      ...besideAddress(last === null ? 'talk' : String(last), pageAt(pathname) ?? { room }),
      search: roomSearch(search as Record<string, unknown>, room),
    } as never)
  }
  useHotkey('B', open, { meta: { name: 'Beside a chat' } })
  return (
    <Tooltip label="Your last chat (B)">
      <Button variant="ghost" size="sm" data-basalt-hit="" onClick={open}>
        <ColumnsIcon />
        <span className="@max-regular:sr-only">Beside a chat</span>
      </Button>
    </Tooltip>
  )
}
