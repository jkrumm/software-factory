import { HandIcon, PulseIcon, QuestionIcon, WarningIcon } from '@phosphor-icons/react'
import { linkOptions, Outlet, useLocation } from '@tanstack/react-router'
import { useSizeClass } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { AppShell, type GlobalAction, type RailBlock } from 'basalt-ui/shell'
import { useEffect, useRef, useState } from 'react'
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
import { YoursDrawer } from '@/components/yours/drawer'
import { NAV } from '@/lib/nav'
import type { CardSignal } from '@/lib/now'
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
 * The phone has no rail: the first place carries a dot while the card is amber, red or could not read, and its label says
 * which. Grey is normal and draws none. The dot has no amber or red of its own yet (plan row ov-bui-dot).
 */
const cardBadge = ({ tone, words }: CardSignal) =>
  tone === 'calm' || tone === 'loading' ? null : ({ dot: true, label: words } as const)

/** The header: the page's name (the shell's breadcrumb), what waits on the owner when anything does, and the connection when it is not live. */
const HEADER_ACTIONS: readonly GlobalAction[] = [
  { id: 'yours', label: 'Yours', kind: 'custom', mobile: 'hidden', render: () => <YoursCount /> },
  { id: 'connection', label: 'Connection', kind: 'custom', render: () => <HeaderConnection /> },
]

const BRAND = { name: 'Factory', logo: Logo }

export function Shell() {
  const [paletteOpen, setPaletteOpen] = useState(false)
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
  // the away head is over once he opens a place other than the first screen or its "Look at"
  const path = useLocation({ select: (location) => location.pathname })
  const last = useRef(path)
  useEffect(() => {
    if (endsTheHead(last.current, path)) leftTheHead()
    last.current = path
  }, [path])

  return (
    <AppShell
      nav={NAV}
      brand={BRAND}
      storageKey="console-rail"
      badges={{
        ...(count > 0 ? { yours: { count } } : {}),
        ...(dot ? { overview: dot } : {}),
      }}
      blocks={[cardBlock(card, path === '/')]}
      globalActions={HEADER_ACTIONS}
      search={{ onOpen: () => setPaletteOpen(true) }}
      titleCount={count > 0 ? count : undefined}
    >
      <CardWatch onChange={setCard} />
      <Notices />
      <Outlet />
      <PeekSurface />
      <YoursDrawer />
      <ConsolePalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </AppShell>
  )
}
