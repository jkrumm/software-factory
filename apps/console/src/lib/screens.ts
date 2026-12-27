/**
 * The screens in the order of the owner's day: the places (Factory, Yours, Documents, Chats) and under "Before" the
 * pages that are replaced or go (Work, Pulse, Figures). `nav` marks a screen the nav declaration names; the wide rail
 * lists the chats themselves and draws no Chats row. `key` is the second key of the `g` chord. A place's address changes when its own row rebuilds it; the old one
 * redirects. Plain data with no React or icon import, so the tests and the key list read it as it is; `nav.ts` adds the
 * icons.
 */
export const SCREENS = [
  { to: '/', label: 'Factory', key: 'O', nav: true },
  { to: '/yours', label: 'Yours', key: 'Y', nav: true },
  { to: '/library', label: 'Documents', key: 'L', nav: true },
  { to: '/chats', label: 'Chats', key: 'T', nav: true },
  { to: '/work', label: 'Work', key: 'C', nav: true },
  { to: '/pulse', label: 'Pulse', key: 'P', nav: true },
  { to: '/factory', label: 'Figures', key: 'F', nav: true },
  { to: '/subscriptions', label: 'Subscriptions', key: 'S', nav: false },
  { to: '/machines', label: 'Machines', key: 'M', nav: false },
  { to: '/impact', label: 'Impact', key: 'I', nav: false },
] as const satisfies ReadonlyArray<{
  to: string
  label: string
  key: string
  nav: boolean
}>

export type Screen = (typeof SCREENS)[number]
export type ScreenTarget = Screen['to']
