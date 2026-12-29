import { linkOptions } from '@tanstack/react-router'
import type { PageLinkTabs } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { PLACES, type ViewTarget } from '@/lib/views'

/**
 * The views of the place `here` belongs to, as the tabs of its tool row: each an address, this one marked. `carried` goes
 * along to the others (the hour or the stretch that is kept).
 */
export function viewTabs(here: ViewTarget, carried?: Record<string, unknown>): PageLinkTabs {
  const place = PLACES.find(({ views }) => views.some(({ to }) => to === here))
  if (!place) throw new Error(`${here} is no view of a place`)
  return {
    label: place.name,
    links: place.views.map(({ to, name }) => ({
      label: name,
      href: navTarget(linkOptions({ to, ...(carried ? { search: carried as never } : {}) })),
      current: to === here,
    })),
  }
}
