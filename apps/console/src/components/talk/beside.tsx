import { XIcon, PlusIcon, ArrowSquareOutIcon } from '@phosphor-icons/react'
import { Link, Outlet, useLocation, useNavigate, useRouter } from '@tanstack/react-router'
import { Button } from 'basalt-ui/ui/button'
import { Menu, MenuContent, MenuItem, MenuTrigger } from 'basalt-ui/ui/menu'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { type MouseEvent, useCallback, useState } from 'react'
import { SideScroll } from '@/components/talk/side'
import { aloneAddress, besideAddress, chatSearch, pageAt, type RoomPage, roomSearch } from '@/lib/beside'
import { PaneContext } from '@/lib/pane'
import { type Room, ROOMS } from '@/lib/rooms'

/** Moves the room beside a chat: to another, or with null away. What is the chat's in the address stays. */
export function useBeside(chat: string) {
  const navigate = useNavigate()
  const router = useRouter()
  return useCallback(
    (page: RoomPage | null, search: Record<string, unknown> = {}) => {
      const kept = chatSearch(router.state.location.search)
      void navigate(
        page
          ? ({ ...besideAddress(chat, page), search: { ...kept, ...search } } as never)
          : { to: '/chats/$id', params: { id: chat }, search: kept as never },
      )
    },
    [chat, navigate, router],
  )
}

/** The last tab, "+": the rooms that can stand beside the chat, by the list of rooms. */
export function AddRoom({
  open,
  onOpen,
  onPick,
}: {
  open: boolean
  onOpen: (open: boolean) => void
  onPick: (room: Room) => void
}) {
  return (
    <Menu open={open} onOpenChange={onOpen}>
      <MenuTrigger
        render={
          <Button variant="ghost" size="sm" shape="icon" data-basalt-hit="" aria-label="Put a room beside">
            <PlusIcon />
          </Button>
        }
      />
      <MenuContent>
        {ROOMS.map((room) => (
          <MenuItem key={room.id} onClick={() => onPick(room)}>
            {room.name}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  )
}

/** What a room's tab offers beside its name: its full page at the same place, and closing it. */
export function RoomActs({ room, onClose }: { room: Room; onClose: () => void }) {
  const location = useLocation()
  const search = roomSearch(location.search, room) as never
  const page = pageAt(location.pathname) ?? { room }
  return (
    <>
      <Tooltip label="Open alone">
        <Button
          variant="ghost"
          size="sm"
          shape="icon"
          data-basalt-hit=""
          aria-label="Open alone"
          nativeButton={false}
          render={<Link {...(aloneAddress(page) as { to: string })} search={search} />}
        >
          <ArrowSquareOutIcon />
        </Button>
      </Tooltip>
      <Tooltip label={`Close ${room.name}`}>
        <Button
          variant="ghost"
          size="sm"
          shape="icon"
          data-basalt-hit=""
          aria-label={`Close ${room.name}`}
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </Tooltip>
    </>
  )
}

/**
 * The room itself, told the width it has. A link to another room or to a place of Machines stays in this half; a link
 * to anything else leaves the chat, and Back returns.
 */
export function RoomPane({ chat }: { chat: string }) {
  const [width, setWidth] = useState<number | null>(null)
  const router = useRouter()
  const show = useBeside(chat)
  const measure = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    const observer = new ResizeObserver(() => setWidth(node.clientWidth))
    observer.observe(node)
    setWidth(node.clientWidth)
    return () => observer.disconnect()
  }, [])
  // in the capture phase: the link's own click sees it prevented and leaves it
  const stay = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return
    const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (!(anchor instanceof HTMLAnchorElement) || anchor.target === '_blank') return
    const url = new URL(anchor.href)
    if (url.origin !== window.location.origin) return
    const page = pageAt(url.pathname)
    if (!page) return
    event.preventDefault()
    show(page, router.options.parseSearch(url.search) as Record<string, unknown>)
  }
  return (
    <div
      ref={measure}
      className="@container flex min-h-0 flex-1 flex-col"
      data-testid="talk-room"
      data-shot="beside-room"
      onClickCapture={stay}
    >
      {width === null ? null : (
        <PaneContext value={width}>
          <SideScroll>
            <Outlet />
          </SideScroll>
        </PaneContext>
      )}
    </div>
  )
}
