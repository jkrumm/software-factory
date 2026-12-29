import { Link } from '@tanstack/react-router'
import type { ControlsSlot } from 'basalt-ui/controls'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { LINK_TAB, linkTabs } from '@/components/page'
import { PLACES, type ViewTarget } from '@/lib/views'

/**
 * The views of the place `here` belongs to, as the tabs of its tool row: each an address, this one marked. `carried` goes
 * along to the others (the hour or the stretch that is kept).
 */
export function viewTabs(here: ViewTarget, carried?: Record<string, unknown>): ControlsSlot {
  const place = PLACES.find(({ views }) => views.some(({ to }) => to === here))
  if (!place) throw new Error(`${here} is no view of a place`)
  return linkTabs(
    place.name,
    place.views.map(({ to, name, sentence }) => (
      <Tooltip key={to} label={sentence}>
        <Link
          to={to}
          // the first view's address is the start of the others': only its own page marks it
          activeOptions={{ exact: true }}
          {...(carried ? { search: carried as never } : {})}
          aria-current={to === here ? 'page' : undefined}
          className={LINK_TAB}
        >
          {name}
        </Link>
      </Tooltip>
    )),
    'view-tabs',
  )
}
