/**
 * The screens in the order of the owner's day. `nav` ones are the seven places of the sidebar and the phone's section bar
 * (the first four in the bar, the rest under More); the others are reached from their place, the palette and their key.
 * `key` is the second key of the `g` chord; `purpose` is the one question the screen answers, shown under its title
 * (DESIGN.md "The screens" holds the same words). A place's address changes when its own row rebuilds it; the old one redirects. Plain data with no React or icon import, so the tests and the key list read it as it is; `nav.ts` adds the
 * icons.
 */
export const SCREENS = [
  {
    to: '/',
    label: 'Pulse',
    key: 'O',
    nav: true,
    purpose: 'Where does the factory stand right now, and what needs me first?',
  },
  {
    to: '/needs-you',
    label: 'Needs you',
    key: 'N',
    nav: true,
    purpose: 'What wants my answer, my review or my hands?',
  },
  {
    to: '/chain',
    label: 'Work',
    key: 'C',
    nav: true,
    purpose: 'What depends on what, and what holds the next step back?',
  },
  {
    to: '/artifacts',
    label: 'Reading',
    key: 'A',
    nav: true,
    purpose: 'Which Concepts, Specs and Reports are there to read or to judge?',
  },
  {
    to: '/projects',
    label: 'Projects',
    key: 'P',
    nav: true,
    purpose: 'How is each project doing, and what runs, ships and comes next in it?',
  },
  {
    to: '/capacity',
    label: 'Capacity',
    key: 'T',
    nav: true,
    purpose: 'What holds the factory back, and what is left?',
  },
  {
    to: '/targets',
    label: 'Targets',
    key: 'I',
    nav: true,
    purpose: 'Is the factory getting better against its targets, and where does it fall short?',
  },
] as const satisfies ReadonlyArray<{
  to: string
  label: string
  key: string
  nav: boolean
  purpose: string
}>

export type Screen = (typeof SCREENS)[number]
export type ScreenTarget = Screen['to']

/** The question a screen answers, shown under its title; undefined for a title that is no screen of the navigation. */
export const purposeOfLabel = (label: string): string | undefined =>
  SCREENS.find((screen) => screen.label === label)?.purpose
