import {
  ChatsIcon,
  CpuIcon,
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
import { ROOMS } from './rooms.ts'
import { SCREENS, type ScreenTarget } from './screens.ts'

const ICON = {
  '/': FactoryIcon,
  '/library': FileTextIcon,
  '/yours': LightningIcon,
  '/work': GraphIcon,
  '/pulse': SquaresFourIcon,
  '/factory': CpuIcon,
  '/subscriptions': GaugeIcon,
  '/impact': TargetIcon,
  '/chats': ChatsIcon,
  '/machines': DesktopIcon,
} as const satisfies Record<ScreenTarget, Icon>

/** The screens of `screens.ts` with their icons, in their order. */
export const SCREEN_LIST = SCREENS.map((screen) => ({ ...screen, icon: ICON[screen.to] }))

/** The label of a place of the rail; a screen that `screens.ts` does not flag `nav` is no place, and asking for it fails at load. */
const label = (to: ScreenTarget): string => {
  const screen = SCREENS.find((candidate) => candidate.to === to)
  if (!screen?.nav) throw new Error(`${to} is no place of the rail`)
  return screen.label
}

/**
 * The places, then under "Before" (folded) the pages that are replaced or go. Chats and Find are places of the phone's
 * bar alone (the wide rail lists the chats and has its own Find), so the shell hides them there. What the bar has no
 * room for, a phone reaches through Find. A project's page is reached from a chat's product,
 * the Figures page's Projects section, the roadmap and the palette. The ids are the keys of the shell's badges.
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
          // a room opens inside Factory, at its own address
          activeWhen: ({ pathname }: { pathname: string }) =>
            pathname === '/at-work' || ROOMS.some((room) => room.to === pathname),
        },
        {
          id: 'yours',
          label: label('/yours'),
          icon: ICON['/yours'],
          mobile: 'slot',
          link: linkOptions({ to: '/yours' }),
        },
        {
          id: 'library',
          label: label('/library'),
          icon: ICON['/library'],
          link: linkOptions({ to: '/library' }),
          // a document, a collection and the list of them all are documents too, at their own addresses
          activeWhen: ({ pathname }: { pathname: string }) =>
            pathname.startsWith('/library') || pathname.startsWith('/reading') || pathname.startsWith('/artifacts'),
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
    {
      id: 'before',
      label: 'Before',
      collapsible: true,
      defaultCollapsed: true,
      items: [
        { id: 'work', label: label('/work'), icon: ICON['/work'], link: linkOptions({ to: '/work' }) },
        { id: 'pulse', label: label('/pulse'), icon: ICON['/pulse'], link: linkOptions({ to: '/pulse' }) },
        { id: 'figures', label: label('/factory'), icon: ICON['/factory'], link: linkOptions({ to: '/factory' }) },
      ],
    },
  ],
})

/** What the wide rail leaves out of `NAV`. The phone's bar draws the `slot` items, and its palette lists all of them. */
export const RAIL_HIDDEN = ['chats', 'find'] as const
