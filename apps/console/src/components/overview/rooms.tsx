import { ColumnsIcon } from '@phosphor-icons/react'
import { Link, useNavigate, useRouter } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { useHotkey } from 'basalt-ui/shell'
import { Button } from 'basalt-ui/ui/button'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { use } from 'react'
import { useHours } from '@/components/overview/hours'
import { besideAddress, pageAt, roomSearch } from '@/lib/beside'
import { PaneContext } from '@/lib/pane'
import { type Room, ROOMS } from '@/lib/rooms'
import { lastChat } from '@/lib/about'

/** The top edge of a room: the names of all rooms, this one marked, and its sentence under them. */
export function RoomsEdge({ here, at }: { here: Room; at?: string }) {
  const [hours] = useHours()
  const carried = at || hours ? { ...(at ? { at } : {}), ...hours } : null
  const sentence = <p className="text-sm text-muted-foreground">{here.sentence}</p>
  // beside a chat the tab row names the room and offers the others
  if (use(PaneContext) !== null) return sentence
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <nav aria-label="Rooms" className="flex flex-wrap gap-1">
          {ROOMS.map((room) => (
            <Tooltip key={room.id} label={room.sentence}>
              <Link
                to={room.to}
                {...(carried ? { search: carried as never } : {})}
                aria-current={room.id === here.id ? 'page' : undefined}
                className={cn(
                  'inline-flex min-h-6 items-center rounded-md px-2 text-sm focus-ring pointer-coarse:min-h-11',
                  room.id === here.id ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:bg-muted',
                )}
              >
                {room.name}
              </Link>
            </Tooltip>
          ))}
        </nav>
        <ToChat room={here} />
      </div>
      {sentence}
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
