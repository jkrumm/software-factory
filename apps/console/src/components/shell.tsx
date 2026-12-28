import {
  ChatsIcon,
  HandIcon,
  MicrophoneIcon,
  PlusIcon,
  PulseIcon,
  QuestionIcon,
  WarningIcon,
} from '@phosphor-icons/react'
import { linkOptions, Outlet, useLocation, useRouter } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { useSizeClass } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { AppShell, type GlobalAction, type MobileBar, type RailBlock } from 'basalt-ui/shell'
import { useCallback, useEffect, useRef, useState } from 'react'
import { endsTheHead, leftTheHead } from '@/lib/away'
import { useVisitMark } from '@/queries/needs'
import { createPortal } from 'react-dom'
import { HeaderConnection } from '@/components/header/connection'
import { YoursCount } from '@/components/header/yours-count'
import { Logo } from '@/components/logo'
import { Notices } from '@/components/notices'
import { FactoryCard } from '@/components/overview/card'
import { ConsolePalette } from '@/components/palette'
import { PeekHost } from '@/components/peek/host'
import { useListKeys } from '@/components/shortcuts'
import { ChatRail } from '@/components/talk/chat-rail'
import { YoursDrawer } from '@/components/yours/drawer'
import { useThreads } from '@/queries/threads'
import { chatOfPath, handToIris, holdKeyboard, irisRecords, isIPhone } from '@/lib/iris'
import { NAV, RAIL_HIDDEN } from '@/lib/nav'
import type { CardSignal } from '@/lib/now'
import { RAIL_KEY } from '@/lib/rail'
import { useCardReadings } from '@/queries/now'
import { prefetchPalette } from '@/queries/palette'
import { useOutbox } from '@/queries/outbox'
import { useYours } from '@/queries/yours'
import { useRecordVisits } from '@/lib/recent'

/** The palette's 550 KB lists wait this long after the page is idle, so they never share the first seconds with what the screen shows. */
const PALETTE_PREFETCH_DELAY_MS = 4000

/** Fetches the palette's lists once the browser is idle after the first paint. */
function usePalettePrefetch(): void {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = () => {
      timer = setTimeout(prefetchPalette, PALETTE_PREFETCH_DELAY_MS)
    }
    if (typeof requestIdleCallback === 'function') {
      const id = requestIdleCallback(load, { timeout: 2000 })
      return () => {
        cancelIdleCallback(id)
        clearTimeout(timer)
      }
    }
    load()
    return () => clearTimeout(timer)
  }, [])
}

/**
 * The peek lies over the work surface, so it stays put while the page under it scrolls: the shell has no slot for it, so
 * it is placed in the surface once that exists.
 */
function PeekSurface() {
  const [surface, setSurface] = useState<Element | null>(null)
  return (
    <>
      <span hidden ref={(el) => setSurface(el?.closest('[data-slot="shell-surface"]') ?? null)} />
      {surface ? createPortal(<PeekHost />, surface) : null}
    </>
  )
}

/** What the card says without its figures, handed up only when it changes: the card's clock must not redraw the app. */
function CardWatch({ onChange }: { onChange: (signal: CardSignal) => void }) {
  const { signal } = useCardReadings()
  const { tone, words } = signal
  useEffect(() => onChange({ tone, words }), [tone, words, onChange])
  return null
}

const TONE_DOT = { calm: undefined, act: 'warn', down: 'bad', unread: undefined, loading: undefined } as const
/** The collapsed icon says its state by its shape too: a dot's colour alone tells red from amber to nobody who sees one. */
const TONE_ICON = {
  calm: PulseIcon,
  act: HandIcon,
  down: WarningIcon,
  unread: QuestionIcon,
  loading: PulseIcon,
} as const

/** The card above the places; collapsed it is an icon with its dot that opens it. */
const cardBlock = (signal: CardSignal, current: boolean): RailBlock => {
  const dot = TONE_DOT[signal.tone]
  return {
    kind: 'custom',
    id: 'factory',
    placement: 'top',
    href: navTarget(linkOptions({ to: '/' })),
    current,
    collapsed: {
      label: `Factory: ${signal.words}`,
      icon: TONE_ICON[signal.tone],
      ...(dot ? { dot } : {}),
    },
    render: () => <FactoryCard />,
  }
}

/**
 * The phone has no rail: the first place carries a dot while the card is amber, red or could not read, in the card's
 * colour, and its label says which. Grey is normal and draws none.
 */
const cardBadge = ({ tone, words }: CardSignal) => {
  if (tone === 'calm' || tone === 'loading') return null
  const hue = TONE_DOT[tone]
  return { dot: true, label: words, ...(hue ? { tone: hue } : {}) } as const
}

const chatsBlock = (onFind: () => void): RailBlock => ({
  kind: 'custom',
  id: 'chats',
  placement: 'nav',
  collapsed: { label: 'Chats', icon: ChatsIcon },
  render: () => <ChatRail onFind={onFind} />,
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

/** The header: the page's name (the shell's breadcrumb), what waits on the owner when anything does, and the connection when it is not live. */
const HEADER_ACTIONS: readonly GlobalAction[] = [
  { id: 'yours', label: 'Yours', kind: 'custom', mobile: 'hidden', render: () => <YoursCount /> },
  { id: 'connection', label: 'Connection', kind: 'custom', render: () => <HeaderConnection /> },
]

const BRAND = { name: 'Factory', logo: Logo }

export function Shell() {
  const [paletteOpen, setPaletteOpen] = useState(false)
  const openPalette = useCallback(() => setPaletteOpen(true), [])
  const router = useRouter()
  const count = useYours().data?.head.count ?? 0
  const [card, setCard] = useState<CardSignal>({ tone: 'loading', words: 'reading' })
  // the shell's own line between rail and section bar: under 840 px
  const bar = useSizeClass() === 'compact'
  const dot = bar ? cardBadge(card) : null
  usePalettePrefetch()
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

  return (
    <AppShell
      nav={NAV}
      hidden={bar ? [] : RAIL_HIDDEN}
      mobileBar={mobileBar}
      brand={BRAND}
      storageKey={RAIL_KEY}
      badges={{
        ...(count > 0 ? { yours: { count } } : {}),
        ...(dot ? { overview: dot } : {}),
      }}
      // a phone has no rail to draw them in
      blocks={bar ? [] : [cardBlock(card, path === '/'), chatsBlock(openPalette)]}
      globalActions={HEADER_ACTIONS}
      titleCount={count > 0 ? count : undefined}
    >
      <CardWatch onChange={setCard} />
      <Notices />
      <Outlet />
      <PeekSurface />
      <YoursDrawer />
      <ConsolePalette
        open={paletteOpen || path === '/find'}
        onOpenChange={(open) => {
          setPaletteOpen(open)
          // closed with nothing picked on the page that is only Find
          if (!open && router.state.location.pathname === '/find') void router.navigate({ to: '/', replace: true })
        }}
      />
    </AppShell>
  )
}
