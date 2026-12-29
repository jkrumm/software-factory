/**
 * What `g` and a letter opens, and what the nav declaration names (`nav`): the places in the order of the owner's day (Factory,
 * Yours, Work, Results, Limits, Documents, Chats), then the views that keep a key of their own. The wide rail lists the
 * chats themselves and draws no Chats row. A place's views are `views.ts`. Plain data with no React or icon import, so
 * the tests and the key list read it as it is; `nav.ts` adds the icons.
 */
export const SCREENS = [
  { to: '/', label: 'Factory', key: 'O', nav: true },
  { to: '/yours', label: 'Yours', key: 'Y', nav: true },
  { to: '/work', label: 'Work', key: 'C', nav: true },
  { to: '/results', label: 'Results', key: 'R', nav: true },
  { to: '/limits', label: 'Limits', key: 'H', nav: true },
  { to: '/documents', label: 'Documents', key: 'L', nav: true },
  { to: '/chats', label: 'Chats', key: 'T', nav: true },
  { to: '/pulse', label: 'Pulse', key: 'P', nav: false },
  { to: '/factory', label: 'Figures', key: 'F', nav: false },
  { to: '/limits/subscriptions', label: 'Subscriptions', key: 'S', nav: false },
  { to: '/limits/machines', label: 'Machines', key: 'M', nav: false },
  { to: '/results/impact', label: 'Impact', key: 'I', nav: false },
] as const satisfies ReadonlyArray<{
  to: string
  label: string
  key: string
  nav: boolean
}>

export type Screen = (typeof SCREENS)[number]
export type ScreenTarget = Screen['to']
