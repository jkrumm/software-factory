import { ColumnsIcon } from '@phosphor-icons/react'
import { Link, useNavigate, useRouter } from '@tanstack/react-router'
import type { ControlsSlot } from 'basalt-ui/controls'
import { useHotkey } from 'basalt-ui/shell'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { type ReactNode, use } from 'react'
import { useHours } from '@/components/overview/hours'
import { LINK_TAB, linkTabs, PageHead } from '@/components/page'
import { besideAddress, pageAt, roomSearch } from '@/lib/beside'
import { PaneContext } from '@/lib/pane'
import { type Room, ROOMS } from '@/lib/rooms'
import { lastChat } from '@/lib/about'
import type { Reading } from '@/lib/sealed'
import { useScreenReading } from '@/lib/screen-reading'

/**
 * A room's head: its answer, then the tool row with the names of all rooms, this one marked, and at the right its filters and
 * "Beside a chat". Beside a chat the chat's tabs name the room, so only its answer and filters stand in the pane.
 */
export function RoomHead({
  here,
  reading,
  controls,
  note,
  at,
  answer,
  children,
}: {
  here: Room
  /** the room's main reading: the header's status takes its time and its age */
  reading: Reading<unknown>
  controls?: ControlsSlot<'page' | 'global'>
  note?: string
  at?: string
  /** its `HeadPart` */
  answer: ReactNode
  /** the room itself */
  children?: ReactNode
}) {
  const [hours] = useHours()
  useScreenReading(reading)
  const toChat = useToChat(here, use(PaneContext) === null)
  const carried = at || hours ? { ...(at ? { at } : {}), ...hours } : null
  const names = ROOMS.map((room) => (
    <Tooltip key={room.id} label={room.sentence}>
      <Link
        to={room.to}
        {...(carried ? { search: carried as never } : {})}
        aria-current={room.id === here.id ? 'page' : undefined}
        className={LINK_TAB}
      >
        {room.name}
      </Link>
    </Tooltip>
  ))
  return (
    <>
      <PageHead
        title={here.name}
        tools={{
          tabs: linkTabs('Rooms', names),
          ...(controls ? { controls } : {}),
          actions: [{ id: 'beside', label: 'Beside a chat', icon: ColumnsIcon, onClick: toChat }],
        }}
      >
        {answer}
      </PageHead>
      {note ? <p className="pb-4 text-sm text-muted-foreground">{note}</p> : null}
      {children}
    </>
  )
}

/** Opens the chat he was in last with this room at its right, hour and filters kept; its key works on the room's own page. */
function useToChat(room: Room, alone: boolean): () => void {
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
  useHotkey('B', open, { enabled: alone, meta: { name: 'Beside a chat' } })
  return open
}
