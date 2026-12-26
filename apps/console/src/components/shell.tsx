import { Outlet, useLocation } from '@tanstack/react-router'
import { AppShell, type GlobalAction } from 'basalt-ui/shell'
import { useEffect, useRef, useState } from 'react'
import { leftTheHead } from '@/lib/away'
import { useVisitMark } from '@/queries/needs'
import { createPortal } from 'react-dom'
import { HeaderConnection } from '@/components/header/connection'
import { YoursCount } from '@/components/header/yours-count'
import { Logo } from '@/components/logo'
import { Notices } from '@/components/notices'
import { ConsolePalette } from '@/components/palette'
import { PeekHost } from '@/components/peek/host'
import { useListKeys } from '@/components/shortcuts'
import { YoursDrawer } from '@/components/yours/drawer'
import { NAV } from '@/lib/nav'
import { prefetchPalette } from '@/queries/palette'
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

/** The header: the page's name (the shell's breadcrumb), what waits on the owner when anything does, and the connection when it is not live. */
const HEADER_ACTIONS: readonly GlobalAction[] = [
  { id: 'yours', label: 'Yours', kind: 'custom', mobile: 'hidden', render: () => <YoursCount /> },
  { id: 'connection', label: 'Connection', kind: 'custom', render: () => <HeaderConnection /> },
]

const BRAND = { name: 'Factory', logo: Logo }

export function Shell() {
  const [paletteOpen, setPaletteOpen] = useState(false)
  const count = useYours().data?.head.count ?? 0
  usePalettePrefetch()
  useRecordVisits()
  useListKeys()
  useVisitMark()
  // the away head of the first screen is over once he opens another place
  const path = useLocation({ select: (location) => location.pathname })
  const last = useRef(path)
  useEffect(() => {
    if (last.current === '/' && path !== '/') leftTheHead()
    last.current = path
  }, [path])

  return (
    <AppShell
      nav={NAV}
      brand={BRAND}
      storageKey="console-rail"
      badges={count > 0 ? { yours: { count } } : {}}
      globalActions={HEADER_ACTIONS}
      search={{ onOpen: () => setPaletteOpen(true) }}
      titleCount={count > 0 ? count : undefined}
    >
      <Notices />
      <Outlet />
      <PeekSurface />
      <YoursDrawer />
      <ConsolePalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </AppShell>
  )
}
