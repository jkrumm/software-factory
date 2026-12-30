import { linkOptions } from '@tanstack/react-router'
import { yoursControls } from '@/lib/filters'

/** Where a matter's row leads from the page: its own address, one step of history. */
export const pageLink = (id: string) => linkOptions({ to: '/yours', search: yoursControls.field.item.link(id).search })

/**
 * Where it leads over another page: the same page with `?yours=` and the matter's panel over it, which keeps its scroll, its selection and its draft.
 * `data-peek`: on an artifact's own address the peek must not take the link for one to that artifact.
 */
export const drawerLink = (value: string) => ({
  ...linkOptions({
    to: '.',
    search: (prev: Record<string, unknown>) => ({ ...prev, yours: value }),
    resetScroll: false,
  }),
  'data-peek': 'off',
})
