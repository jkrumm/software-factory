/**
 * The screens in the order of the owner's day: the five places of the rail (Pulse, Reading, Needs you, a gap, Work,
 * Factory). `key` is the second key of the `g` chord. A place's address changes when its own row rebuilds it; the old one
 * redirects. Plain data with no React or icon import, so the tests and the key list read it as it is; `nav.ts` adds the
 * icons.
 */
export const SCREENS = [
  { to: '/', label: 'Pulse', key: 'O', nav: true },
  { to: '/reading', label: 'Reading', key: 'A', nav: true },
  { to: '/needs-you', label: 'Needs you', key: 'N', nav: true },
  { to: '/work', label: 'Work', key: 'C', nav: true },
  { to: '/factory', label: 'Factory', key: 'F', nav: true },
  { to: '/subscriptions', label: 'Subscriptions', key: 'S', nav: false },
] as const satisfies ReadonlyArray<{
  to: string
  label: string
  key: string
  nav: boolean
}>

export type Screen = (typeof SCREENS)[number]
export type ScreenTarget = Screen['to']
