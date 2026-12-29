import { createRootRoute, redirect } from '@tanstack/react-router'
import { Shell } from '@/components/shell'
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
    const lead = leadsTo(location.pathname, location.search)
    if (lead) throw redirect({ ...lead, search: lead.search as never, replace: true })
  },
  component: Shell,
})
