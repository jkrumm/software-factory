/**
 * The screens in the order of the owner's day: the places of the rail (Factory, Documents, Yours, a gap, Work) and under
 * "Before" the two pages the Overview and its rooms replace (Pulse, Figures). `key` is the second key of the `g` chord. A place's address changes when its own row rebuilds it; the old one
 * redirects. Plain data with no React or icon import, so the tests and the key list read it as it is; `nav.ts` adds the
 * icons.
 */
export const SCREENS = [
  { to: '/', label: 'Factory', key: 'O', nav: true },
  { to: '/library', label: 'Documents', key: 'L', nav: true },
  { to: '/yours', label: 'Yours', key: 'Y', nav: true },
  { to: '/work', label: 'Work', key: 'C', nav: true },
  { to: '/pulse', label: 'Pulse', key: 'P', nav: true },
  { to: '/factory', label: 'Figures', key: 'F', nav: true },
  { to: '/subscriptions', label: 'Subscriptions', key: 'S', nav: false },
  // no place of the rail yet: the rail lists the chats themselves once it is rebuilt
  { to: '/chats', label: 'Chats', key: 'T', nav: false },
] as const satisfies ReadonlyArray<{
  to: string
  label: string
  key: string
  nav: boolean
}>

export type Screen = (typeof SCREENS)[number]
export type ScreenTarget = Screen['to']
