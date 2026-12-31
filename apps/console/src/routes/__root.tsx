import { createRootRoute, redirect, useLocation } from '@tanstack/react-router'
import { notify } from 'basalt-ui'
import { useEffect } from 'react'
import { Shell } from '@/components/shell'
import { keepMoved, takeMoved } from '@/lib/moved'
import { leadsTo } from '@/lib/old-addresses'
import { peekOf, type PeekSearch, peekSearch } from '@/lib/peek'
import { yoursOpen, type YoursSearch } from '@/lib/yours'

export const Route = createRootRoute({
  /** `?peek=` opens an Issue or an artifact in the panel over any page (`lib/peek.ts`), `?yours=` what is his. */
  validateSearch: (search: Record<string, unknown>): PeekSearch & YoursSearch => {
    const yours = yoursOpen(search)
    const all = { ...peekSearch(peekOf(search)), ...(yours === null ? {} : { yours }) }
    return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined))
  },
  /** An address that is gone leads on with its filters (`lib/old-addresses.ts`), before "not found" is drawn. */
  beforeLoad: ({ location }) => {
    const lead = leadsTo(location.pathname, location.search, location.hash)
    if (!lead) return
    const { moved, ...to } = lead
    if (moved) keepMoved(moved)
    throw redirect({ ...to, search: to.search as never, replace: true })
  },
  component: Root,
})

function Root() {
  const pathname = useLocation({ select: (location) => location.pathname })
  // an effect of the root runs after the shell's: the toasts have their place by then
  useEffect(() => {
    const moved = takeMoved()
    if (moved) notify('info', { message: moved })
  }, [pathname])
  return <Shell />
}
