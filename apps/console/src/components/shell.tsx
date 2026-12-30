import { ColumnsIcon, MicrophoneIcon, PlusIcon } from '@phosphor-icons/react'
import { NOW_WORDS } from '@software-factory/contract'
import { ActsHost } from '@/components/acts/host'
import { Outlet, useLocation, useRouter, useRouterState } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { useSizeClass } from 'basalt-ui/page'
import { AppShell, type GlobalAction, type MobileBar, type RailBlock, useHotkey } from 'basalt-ui/shell'
import { useCallback, useEffect, useRef, useState } from 'react'
import { lastChat } from '@/lib/about'
import { endsTheHead, leftTheHead } from '@/lib/away'
import { besideAddress, pageAt, roomSearch } from '@/lib/beside'
import type { Room } from '@/lib/rooms'
import { useSaidAbove } from '@/lib/path'
import { placeAt } from '@/lib/views'
import { useVisitMark } from '@/queries/needs'
import { useQuery } from '@tanstack/react-query'
import { createPortal } from 'react-dom'
import { HeaderStatus } from '@/components/header/status'
import { Logo } from '@/components/logo'
import { ConsolePalette } from '@/components/palette'
import { PeekHost } from '@/components/peek/host'
import { useListKeys } from '@/components/shortcuts'
import { useProductRail } from '@/components/rail'
import { useNewDocuments } from '@/queries/library'
import { RailStart } from '@/components/talk/chat-rail'
import { YoursPanel } from '@/components/yours/panel'
import { useThreads } from '@/queries/threads'
import { chatOfPath, handToIris, holdKeyboard, irisRecords, isIPhone } from '@/lib/iris'
import { NAV, RAIL_HIDDEN } from '@/lib/nav'
import type { CardSignal } from '@/lib/now'
import { RAIL_KEY } from '@/lib/rail'
import { atWorkQuery, useFrameSignal } from '@/queries/now'
import { useOutbox } from '@/queries/outbox'
import { useYours } from '@/queries/yours'
import { useRecordVisits } from '@/lib/recent'

/** Where the work surface is, once it exists: the panel over a page is placed in it, so it stays put while the page scrolls. */
function SurfaceMark({ onFound }: { onFound: (surface: Element | null) => void }) {
  return <span hidden ref={(el) => onFound(el?.closest('[data-slot="shell-surface"]') ?? null)} />
}

/** What the card says without its figures, handed up only when it changes: the card's clock must not redraw the app. */
function CardWatch({ onChange }: { onChange: (signal: FrameSignal) => void }) {
  const { tone, words, blind, act, limitsUnread } = useFrameSignal()
  useEffect(
    () => onChange({ tone, words, blind, act, limitsUnread }),
    [tone, words, blind, act, limitsUnread, onChange],
  )
  return null
}

type FrameSignal = CardSignal & { blind: boolean; act: string | null; limitsUnread: string | null }

const TONE_DOT = { calm: undefined, act: 'warn', down: 'bad', unread: undefined, loading: undefined } as const

/**
 * The phone has no rail: the first place carries a dot while something is his or broken or could not be read, and its
 * label says which. Grey is normal and draws none.
 */
const phoneBadge = ({ tone, words }: CardSignal) => {
  if (tone === 'calm' || tone === 'loading') return null
  const hue = TONE_DOT[tone]
  return { dot: true, label: words, ...(hue ? { tone: hue } : {}) } as const
}

/** The Overview's row: the agents at work, or in red how many things are broken. */
const overviewBadge = ({ tone, words, blind }: FrameSignal, agents: number | null) => {
  if (tone === 'down') return { text: words.split(':')[0] ?? words, tone: 'bad' } as const
  // what nobody could read is never shown as calm
  if (blind) return { dot: true, label: 'not read' } as const
  return agents === null || agents === 0 ? null : ({ live: agents, label: NOW_WORDS.atWork.word } as const)
}

/** The Limits row's dot: amber while an act of his helps, grey while what would say so could not be read. */
const limitsBadge = ({ act, limitsUnread }: FrameSignal) => {
  if (act !== null) return { dot: true, tone: 'warn', label: act } as const
  return limitsUnread === null ? null : ({ dot: true, label: limitsUnread } as const)
}

/** The Documents row: how many he never opened; a dot while nobody could read them. */
const documentsBadge = (fresh: number | 'unread' | null) => {
  if (fresh === 'unread') return { dot: true, label: 'not read' } as const
  return fresh === null || fresh === 0 ? null : ({ text: `${fresh} new`, tone: 'new' } as const)
}

const startBlock = (onFind: () => void): RailBlock => ({
  kind: 'custom',
  id: 'start',
  placement: 'top',
  // the icon rail draws the two behind one icon
  collapsed: { label: 'New chat and Find', icon: PlusIcon },
  render: () => <RailStart onFind={onFind} />,
})

/** A plain click on the bar's Find opens the palette over the page he is on; its address stays for a cold link. */
function useFindSlot(open: () => void): void {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return
      if (!(event.target instanceof Element) || !event.target.closest('a[href="/find"]')) return
      event.preventDefault()
      open()
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [open])
}

/**
 * The phone's bar: five places, no More. Its middle one hands voice to Iris where Iris records, and elsewhere begins a
 * chat with the field focused, so the keyboard's dictation serves.
 */
function useMobileBar(path: string): MobileBar {
  const router = useRouter()
  const [records] = useControl(irisRecords)
  const standing = useThreads().data?.threads.find((chat) => chat.standing)?.thread ?? null
  if (records && isIPhone(navigator.userAgent))
    return {
      more: false,
      action: { label: 'Speak, in Iris', icon: MicrophoneIcon, onPress: () => handToIris(chatOfPath(path, standing)) },
    }
  return {
    more: false,
    action: {
      label: 'New chat',
      icon: PlusIcon,
      onPress: () => {
        holdKeyboard()
        // oxlint-disable-next-line basalt/router-search -- `new` is that route's own validated param, no store field holds it; no basalt-ui gap
        void router.navigate({ to: '/chats', search: { new: true } })
      },
    },
  }
}

/** Opens the chat he was in last with this room at its right, hour and filters kept; B does it too. */
function useBesideAChat(room: Room | null): () => void {
  const router = useRouter()
  const open = () => {
    if (!room) return
    const last = lastChat.get()
    const { pathname, search } = router.state.location
    void router.navigate({
      ...besideAddress(last === null ? 'talk' : String(last), pageAt(pathname) ?? { room }),
      search: roomSearch(search as Record<string, unknown>, room),
    } as never)
  }
  useHotkey('B', open, { enabled: room !== null, meta: { name: 'Beside a chat' } })
  return open
}

/** The header: the path (the shell's breadcrumb), how live the screen is, and beside a chat on a room's own page. */
const headerActions = (beside: (() => void) | null): readonly GlobalAction[] => [
  { id: 'status', label: 'Live status', kind: 'custom', render: () => <HeaderStatus /> },
  ...(beside
    ? [
        {
          id: 'beside',
          label: 'Beside a chat',
          kind: 'button' as const,
          icon: ColumnsIcon,
          // a phone has one pane
          mobile: 'hidden' as const,
          onClick: beside,
        },
      ]
    : []),
]

const BRAND = { name: 'Factory', logo: Logo }

/** The window's title is the path: the place of a view, what a page says stands above it, the page's name. */
const pathOf = (pathname: string, above: string | undefined, page: string | undefined): string => {
  const place = placeAt(pathname)
  const view = place && pathname !== place.views[0].to ? place.name : undefined
  const parts = [view, above, page].filter((part, i, all) => part !== undefined && all.indexOf(part) === i)
  return parts.length === 0 ? '' : `${parts.join(' / ')} · `
}

/** The acts of every link stand around the whole frame: the rail's rows offer them too. */
export function Shell() {
  return (
    <ActsHost>
      <Frame />
    </ActsHost>
  )
}

function Frame() {
  const [paletteOpen, setPaletteOpen] = useState(false)
  const openPalette = useCallback(() => setPaletteOpen(true), [])
  const router = useRouter()
  const head = useYours().data?.head
  const count = head?.count ?? 0
  const [card, setCard] = useState<FrameSignal>({
    tone: 'loading',
    words: 'reading',
    blind: false,
    act: null,
    limitsUnread: null,
  })
  // the shell's own line between rail and section bar: under 840 px
  const bar = useSizeClass() === 'compact'
  useRecordVisits()
  useListKeys()
  useVisitMark()
  useOutbox()
  useFindSlot(openPalette)
  // the away head is over once he opens a place other than the first screen or its "Look at"
  const path = useLocation({ select: (location) => location.pathname })
  const last = useRef(path)
  useEffect(() => {
    if (endsTheHead(last.current, path)) leftTheHead()
    last.current = path
  }, [path])
  const mobileBar = useMobileBar(path)
  const [surface, setSurface] = useState<Element | null>(null)
  // beside a chat the panel takes the shell's dock, so it is rendered under the shell; over a page it is not
  const beside = useRouterState({
    select: (state) =>
      state.location.pathname.startsWith('/chats/') &&
      (state.location.search as { peekBeside?: unknown }).peekBeside === 'yes',
  })
  const above = useSaidAbove()
  const products = useProductRail(path, card.blind)
  const agents = useQuery(atWorkQuery).data?.agents.length ?? null
  const overview = bar ? phoneBadge(card) : overviewBadge(card, agents)
  const limits = limitsBadge(card)
  // the phone's bar has no Documents row
  const documents = documentsBadge(useNewDocuments(!bar))
  // a room beside a chat is the chat's page: it offers no second way there
  const room = path.startsWith('/chats/') ? null : (pageAt(path)?.room ?? null)
  const openBeside = useBesideAChat(room)

  return (
    <>
      <AppShell
        nav={NAV}
        hidden={bar ? [] : RAIL_HIDDEN}
        mobileBar={mobileBar}
        brand={BRAND}
        storageKey={RAIL_KEY}
        // 24 px of page inset from the tablet up, 16 on a phone: the place every head starts from
        roomy
        badges={{
          ...(count > 0
            ? { yours: { count, ...(!bar && head && head.minutes > 0 ? { text: `takes ${head.minutes} min` } : {}) } }
            : {}),
          ...(overview ? { overview } : {}),
          ...(!bar && limits ? { limits } : {}),
          ...(!bar && documents ? { documents } : {}),
        }}
        // a phone has no rail to draw them in
        blocks={bar ? [] : [startBlock(openPalette), products]}
        globalActions={headerActions(room ? openBeside : null)}
        documentTitle={({ page, brand, count: waiting }) =>
          `${waiting ? `(${waiting}) ` : ''}${pathOf(path, above, page)}${brand}`
        }
        titleCount={count > 0 ? count : undefined}
      >
        <CardWatch onChange={setCard} />
        <Outlet />
        <SurfaceMark onFound={setSurface} />
        {beside ? <PeekHost beside /> : null}
        <ConsolePalette
          open={paletteOpen || path === '/find'}
          onOpenChange={(open) => {
            setPaletteOpen(open)
            // closed with nothing picked on the page that is only Find
            if (!open && router.state.location.pathname === '/find') void router.navigate({ to: '/', replace: true })
          }}
        />
      </AppShell>
      {surface && !beside ? createPortal(<PeekHost />, surface) : null}
      {surface ? createPortal(<YoursPanel />, surface) : null}
    </>
  )
}
