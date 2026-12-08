import { Outlet } from '@tanstack/react-router'
import { InfoIcon } from '@phosphor-icons/react'
import { AppShell, type GlobalAction, type RailBlock } from 'basalt-ui/shell'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { BuildBlock } from '@/components/header/build-block'
import { HeaderConnection } from '@/components/header/connection'
import { FlowLine } from '@/components/header/flow-line'
import { NeedsCount } from '@/components/header/needs-count'
import { Logo } from '@/components/logo'
import { Notices } from '@/components/notices'
import { ConsolePalette } from '@/components/palette'
import { PeekHost } from '@/components/peek/host'
import { useListKeys } from '@/components/shortcuts'
import { NAV } from '@/lib/nav'
import { prefetchPalette } from '@/queries/palette'
import { useNeeds } from '@/queries/needs'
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
  const count = useNeeds().data?.counts.yours ?? 0
  usePalettePrefetch()
  useRecordVisits()
  useListKeys(!paletteOpen)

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
      <ConsolePalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </AppShell>
  )
}
