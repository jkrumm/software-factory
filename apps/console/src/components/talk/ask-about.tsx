import type { ThreadAbout } from '@software-factory/contract'
import { ArrowUpRightIcon, CaretDownIcon, ChatCircleIcon, XIcon } from '@phosphor-icons/react'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { notify } from 'basalt-ui'
import { Button } from 'basalt-ui/ui/button'
import { Menu, MenuContent, MenuItem, MenuTrigger } from 'basalt-ui/ui/menu'
import type { MouseEvent } from 'react'
import { aboutStore, chipBox, chipLine, lastChat, withChip } from '@/lib/about'
import { aloneAddress, besideRoom, chipPage, roomSearch } from '@/lib/beside'
import { format } from '@/lib/format'
import { chatOfPath } from '@/lib/iris'
import { type Box, productOfBox } from '@/lib/talk'
import { useThreads } from '@/queries/threads'

/** A figure on the screen as a chip names it. `at`: when it was read; no chip without a reading. */
export interface Asked {
  /** the words on the screen */
  label: string
  /** the figure there */
  value: string
  /** the read behind it, for `factory read` */
  read: string
  args?: string[]
  at: string | null
  /** the place; left out: the page as it stands, a chosen hour included */
  address?: string
}

/** How many other chats the menu names. */
const OTHERS = 8

/** False once the factory says its chats are off: then nothing is asked from anywhere. */
export function useChatsOn(): boolean {
  return useThreads().data?.on.length !== 0
}

/** Puts a chip into a box and says where it went. Nothing is sent. */
export function useAsk() {
  const navigate = useNavigate()
  const router = useRouter()
  const chats = useThreads().data?.threads ?? []
  const nameOf = (box: Box): string =>
    typeof box === 'string' ? 'a new chat' : (chats.find((chat) => chat.thread === box)?.title ?? `chat ${box}`)
  const open = (box: Box) => {
    if (typeof box !== 'string') return void navigate({ to: '/chats/$id', params: { id: String(box) } })
    const product = productOfBox(box)
    // oxlint-disable-next-line basalt/router-search -- `new` and `for` are that route's own validated params, no store field holds them; no basalt-ui gap
    void navigate({ to: '/chats', search: { new: true, ...(product === null ? {} : { for: product }) } })
  }
  /** The page as it stands; from a room beside a chat, for any other box, the room's own page. */
  const wayBack = (box: Box): string => {
    const { pathname, search, searchStr } = router.state.location
    const page = chipPage(pathname, box)
    if (!page) return `${pathname}${searchStr}`
    return router.buildLocation({ ...aloneAddress(page), search: roomSearch(search, page.room) } as never).href
  }
  const put = (asked: Asked, to?: Box): void => {
    if (asked.at === null) return
    const box = to ?? chipBox(lastChat.get(), chats)
    const chip: ThreadAbout = {
      label: chipLine(asked.label, 200),
      value: chipLine(asked.value, 300),
      read: asked.read,
      args: asked.args ?? [],
      at: new Date(asked.at).toISOString(),
      address: asked.address ?? wayBack(box),
    }
    const store = aboutStore(box)
    const chips = withChip(store.get(), chip)
    if (chips === null) {
      notify('warning', { message: `Five chips are the most a message carries: ${nameOf(box)} has them`, key: 'about' })
      return
    }
    store.set(chips)
    // from the room beside that very chat there is nothing to open, and going there would close the room
    const here = besideRoom(router.state.location.pathname) && chatOfPath(router.state.location.pathname) === box
    notify('success', {
      message: `Added to ${nameOf(box)}`,
      key: 'about',
      ...(here ? {} : { action: { label: 'Open', run: () => open(box) } }),
    })
  }
  return { put, chats: chats.filter((chat) => chat.endedAt === null) }
}

/** The menu of the boxes a chip can go to: the other chats and a new one. */
function AskMenu({ label, onPick, className }: { label: string; onPick: (to: Box) => void; className?: string }) {
  const { chats } = useAsk()
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            shape="icon"
            aria-label={`Ask about ${label} in another chat`}
            {...(className ? { className } : {})}
          />
        }
      >
        <CaretDownIcon />
      </MenuTrigger>
      <MenuContent>
        {chats.slice(0, OTHERS).map((chat) => (
          <MenuItem key={chat.thread} onClick={() => onPick(chat.thread)}>
            {chat.title}
          </MenuItem>
        ))}
        <MenuItem onClick={() => onPick('new')}>New chat</MenuItem>
      </MenuContent>
    </Menu>
  )
}

/** "Ask about it", beside a list a number opens: the chip goes to the chat of the moment, or the one the menu names. */
export function AskAbout({
  quiet,
  row,
  ...asked
}: Asked & {
  /** the icon alone */
  quiet?: boolean
  /** a list's row: on touch one control, the chat of the moment */
  row?: boolean
}) {
  const { put } = useAsk()
  const chatsOn = useChatsOn()
  if (asked.at === null || !chatsOn) return null
  return (
    <span className="inline-flex shrink-0 items-center" data-testid="ask-about">
      <Button
        variant="ghost"
        size="sm"
        {...(quiet ? { shape: 'icon' as const } : {})}
        aria-label={`Ask about ${asked.label}`}
        onClick={() => put(asked)}
      >
        <ChatCircleIcon />
        {quiet ? null : 'Ask about it'}
      </Button>
      <AskMenu
        label={asked.label}
        onPick={(to) => put(asked, to)}
        {...(row ? { className: 'pointer-coarse:hidden' } : {})}
      />
    </span>
  )
}

const words = (chip: ThreadAbout): string =>
  `${chip.value} · ${format.time(new Date(chip.at), { hour: '2-digit', minute: '2-digit' })}`

/** The chips over a box, each with its cross, or in a message, each the way back to its place. */
export function AboutChips({
  about,
  onRemove,
}: {
  about: readonly ThreadAbout[]
  /** of a box: the chip at this place goes */
  onRemove?: (index: number) => void
}) {
  const router = useRouter()
  if (about.length === 0) return null
  const back = (address: string) => (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
    event.preventDefault()
    router.history.push(address)
  }
  return (
    <ul aria-label="About" className="flex min-w-0 flex-wrap gap-2" data-testid="talk-about">
      {about.map((chip, index) => (
        <li
          key={`${chip.address}:${chip.read}:${chip.label}`}
          className="flex max-w-full min-w-0 items-center gap-1 rounded-sm bg-accent py-1 pr-1 pl-3 text-sm"
          data-testid="talk-chip"
        >
          <a
            href={chip.address}
            onClick={back(chip.address)}
            className="flex min-w-0 items-center gap-2 rounded-sm py-0.5 pr-2 focus-ring"
          >
            <ArrowUpRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 wrap-anywhere">
              <span className="font-medium">{chip.label}</span>{' '}
              <span className="text-muted-foreground tabular-nums">{words(chip)}</span>
            </span>
          </a>
          {onRemove ? (
            <Button
              variant="ghost"
              size="sm"
              shape="icon"
              aria-label={`Remove ${chip.label}`}
              onClick={() => onRemove(index)}
            >
              <XIcon />
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  )
}
