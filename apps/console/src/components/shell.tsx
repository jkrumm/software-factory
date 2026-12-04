import { Outlet, useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
// oxlint-disable-next-line basalt/import-boundary -- the Console binds G sequences and shows chords with the hotkeys library; moves to defineCommands with the palette
import { useHotkey, useHotkeys } from '@tanstack/react-hotkeys'
import { InfoIcon } from '@phosphor-icons/react'
import { AppShell, type GlobalAction, type RailBlock } from 'basalt-ui/shell'
import { lazy, Suspense, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { BuildBlock } from '@/components/header/build-block'
import { HeaderConnection } from '@/components/header/connection'
import { FlowLine } from '@/components/header/flow-line'
import { NeedsCount } from '@/components/header/needs-count'
import { Logo } from '@/components/logo'
import { Notices } from '@/components/notices'
import { PeekHost } from '@/components/peek/host'
import { useListKeys } from '@/components/shortcuts'
import { NAV, SCREEN_LIST } from '@/lib/nav'
import { peekOf } from '@/lib/peek'
import { prefetchPalette } from '@/queries/palette'
import { useNeeds } from '@/queries/needs'
import { useRecordVisits } from '@/lib/recent'
import { parentOf } from '@/lib/shortcuts'

const loadPalette = () => import('@/components/palette').then((m) => ({ default: m.CommandPalette }))
// cmdk and its dialog are a chunk of their own; it is fetched on idle after the first paint, not with it
const CommandPalette = lazy(loadPalette)
// the help overlay is fetched the first time `?` is pressed
const ShortcutsDialog = lazy(() =>
  import('@/components/shortcuts-dialog').then((m) => ({ default: m.ShortcutsDialog })),
)

/** Another popup (a popover, the palette, a menu) is open: Escape is its. */
const OTHER_POPUP = '[role="dialog"][data-open], [role="menu"], [role="listbox"]'

/** The page bar's first control, search or filter; a page with none has no filter, and `/` searches instead. */
const PAGE_FILTER = '[data-slot="page-bar-search"] input, [data-slot="page-bar-controls"] button'

function focusPageFilter(): boolean {
  const target = document.querySelector<HTMLElement>(PAGE_FILTER)
  if (!target || target.getClientRects().length === 0) return false
  target.focus()
  return true
}

/** Mounts the palette once it is wanted: its chunk is loaded (idle) or it was opened. Mounted closed it already holds its data. */
function PaletteHost({
  open,
  preloaded,
  onOpenChange,
}: {
  open: boolean
  preloaded: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [mounted, setMounted] = useState(false)
  if ((open || preloaded) && !mounted) setMounted(true)
  if (!mounted) return null
  return (
    <Suspense fallback={null}>
      <CommandPalette open={open} onOpenChange={onOpenChange} />
    </Suspense>
  )
}

/** The palette's 550 KB lists wait this long after the page is idle, so they never share the first seconds with what the screen shows. */
const PALETTE_PREFETCH_DELAY_MS = 4000

/** Fetches the palette chunk when the browser is idle after the first paint, its lists a few seconds later. */
function usePalettePreload(): boolean {
  const [preloaded, setPreloaded] = useState(false)
  useEffect(() => {
    const load = () =>
      void loadPalette().then(() => {
        setPreloaded(true)
        setTimeout(prefetchPalette, PALETTE_PREFETCH_DELAY_MS)
      })
    if (typeof requestIdleCallback === 'function') {
      const id = requestIdleCallback(load, { timeout: 2000 })
      return () => cancelIdleCallback(id)
    }
    const id = setTimeout(load, 200)
    return () => clearTimeout(id)
  }, [])
  return preloaded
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

/** The header: the flow line, what waits on the owner, and the connection. */
const HEADER_ACTIONS: readonly GlobalAction[] = [
  { id: 'flow', label: 'Flow line', kind: 'custom', render: ({ sizeClass }) => <FlowLine sizeClass={sizeClass} /> },
  { id: 'needs', label: 'Needs you', kind: 'custom', mobile: 'hidden', render: () => <NeedsCount /> },
  { id: 'connection', label: 'Connection', kind: 'custom', render: () => <HeaderConnection /> },
]

// under the places (a custom block takes no foot placement); on the icon rail it is a button that opens it
const RAIL_BLOCKS: readonly RailBlock[] = [
  { kind: 'custom', id: 'build', collapsed: { label: 'Build', icon: InfoIcon }, render: () => <BuildBlock /> },
]

const BRAND = { name: 'Factory', logo: Logo }

export function Shell() {
  const [paletteOpen, setPaletteOpen] = useState(false)
  const navigate = useNavigate()
  const count = useNeeds().data?.counts.yours ?? 0
  const preloaded = usePalettePreload()
  const [helpOpen, setHelpOpen] = useState(false)
  const [helpMounted, setHelpMounted] = useState(false)
  const router = useRouter()
  const location = useRouterState({ select: (state) => state.location })
  const peekOpen = peekOf(location.search) !== null
  const parent = parentOf(location.pathname)
  const free = !paletteOpen && !helpOpen
  useRecordVisits()

  useHotkey('Mod+K', () => setPaletteOpen((open) => !open))
  useHotkey(
    '?',
    () => {
      setHelpMounted(true)
      setHelpOpen((open) => !open)
    },
    { enabled: !paletteOpen },
  )
  useHotkey(
    '/',
    () => {
      if (!focusPageFilter()) setPaletteOpen(true)
    },
    { enabled: free },
  )
  // Escape on a page of one thing goes back (or to its list); an open panel, popup or field keeps its own Escape
  useHotkey(
    'Escape',
    () => {
      if (document.querySelector(OTHER_POPUP) || !parent) return
      if (router.history.canGoBack()) router.history.back()
      else void navigate({ to: parent })
    },
    { enabled: free && !peekOpen && parent !== null, ignoreInputs: true, ignoreDefaultPrevented: true },
  )
  useHotkeys(
    SCREEN_LIST.map(({ to, key }) => ({ hotkey: ['G', key] as const, callback: () => void navigate({ to }) })),
    { enabled: free },
  )
  useListKeys(free)

  return (
    <AppShell
      nav={NAV}
      brand={BRAND}
      storageKey="console-rail"
      badges={count > 0 ? { needs: { count } } : {}}
      blocks={RAIL_BLOCKS}
      globalActions={HEADER_ACTIONS}
      search={{ onOpen: () => setPaletteOpen(true) }}
      titleCount={count > 0 ? count : undefined}
    >
      <Notices />
      <Outlet />
      <PeekSurface />
      <PaletteHost open={paletteOpen} preloaded={preloaded} onOpenChange={setPaletteOpen} />
      {helpMounted ? (
        <Suspense fallback={null}>
          <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
        </Suspense>
      ) : null}
    </AppShell>
  )
}
