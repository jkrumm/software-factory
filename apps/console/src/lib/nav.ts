import {
  ChartBarIcon,
  ChatsIcon,
  CpuIcon,
  CreditCardIcon,
  DesktopIcon,
  FactoryIcon,
  FileTextIcon,
  GaugeIcon,
  GraphIcon,
  LightningIcon,
  MagnifyingGlassIcon,
  SquaresFourIcon,
  TargetIcon,
  type Icon,
} from '@phosphor-icons/react'
import { linkOptions } from '@tanstack/react-router'
import { defineNav } from 'basalt-ui/router'
import { SCREENS, type ScreenTarget } from './screens.ts'
import { type Place, placeAt } from './views.ts'

const ICON = {
  '/': FactoryIcon,
  '/yours': LightningIcon,
  '/work': GraphIcon,
  '/results': ChartBarIcon,
  '/limits': GaugeIcon,
  '/documents': FileTextIcon,
  '/pulse': SquaresFourIcon,
  '/factory': CpuIcon,
  '/limits/subscriptions': CreditCardIcon,
  '/results/impact': TargetIcon,
  '/chats': ChatsIcon,
  '/limits/machines': DesktopIcon,
} as const satisfies Record<ScreenTarget, Icon>

/** The screens of `screens.ts` with their icons, in their order. */
export const SCREEN_LIST = SCREENS.map((screen) => ({ ...screen, icon: ICON[screen.to] }))

/** The label of a place of the rail; a screen that `screens.ts` does not flag `nav` is no place, and asking for it fails at load. */
const label = (to: ScreenTarget): string => {
  const screen = SCREENS.find((candidate) => candidate.to === to)
  if (!screen?.nav) throw new Error(`${to} is no place of the rail`)
  return screen.label
}

/** A place's row is lit on each of its views and the pages under them. */
const inPlace =
  (id: Place['id']) =>
  ({ pathname }: { pathname: string }) =>
    placeAt(pathname)?.id === id

/**
 * The places, one group. Chats and Find are places of the phone's bar alone (the wide rail lists the chats and has its own
 * Find), so the shell hides them there. What the bar has no room for, a phone reaches through Find. A place's views are
 * the tabs of its pages (`views.ts`). A project's page is reached from a chat's product, the Figures page's Projects
 * section, the roadmap and the palette. The ids are the keys of the shell's badges.
 */
export const NAV = defineNav({
  sections: [
    {
      id: 'places',
      label: '',
      items: [
        {
          id: 'overview',
          label: label('/'),
          icon: ICON['/'],
          mobile: 'slot',
          link: linkOptions({ to: '/' }),
        },
        {
          id: 'yours',
          label: label('/yours'),
          icon: ICON['/yours'],
          mobile: 'slot',
          link: linkOptions({ to: '/yours' }),
        },
        {
          id: 'work',
          label: label('/work'),
          icon: ICON['/work'],
          link: linkOptions({ to: '/work' }),
          activeWhen: inPlace('work'),
        },
        {
          id: 'results',
          label: label('/results'),
          icon: ICON['/results'],
          link: linkOptions({ to: '/results' }),
          activeWhen: inPlace('results'),
        },
        {
          id: 'limits',
          label: label('/limits'),
          icon: ICON['/limits'],
          link: linkOptions({ to: '/limits' }),
          activeWhen: inPlace('limits'),
        },
        {
          id: 'documents',
          label: label('/documents'),
          icon: ICON['/documents'],
          link: linkOptions({ to: '/documents' }),
          activeWhen: inPlace('documents'),
        },
        {
          id: 'chats',
          label: label('/chats'),
          icon: ICON['/chats'],
          mobile: 'slot',
          link: linkOptions({ to: '/chats' }),
        },
        { id: 'find', label: 'Find', icon: MagnifyingGlassIcon, mobile: 'slot', link: linkOptions({ to: '/find' }) },
      ],
    },
  ],
})

/** What the wide rail leaves out of `NAV`. The phone's bar draws the `slot` items, and its palette lists all of them. */
export const RAIL_HIDDEN = ['chats', 'find'] as const
