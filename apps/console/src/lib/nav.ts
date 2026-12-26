import {
  ChatsIcon,
  CpuIcon,
  FactoryIcon,
  FileTextIcon,
  GaugeIcon,
  GraphIcon,
  LightningIcon,
  SquaresFourIcon,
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
  '/chats': ChatsIcon,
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
 * The places in two sections with no heading of their own, so the rail sets Work off from the three the owner reads and
 * answers (Factory, Documents, Yours) by the gap between sections; the two pages the Overview replaces stand last under
 * "Before". The phone's section bar takes the four places (`mobile: 'slot'`) with Pulse and Figures under More.
 * A project's page is reached from the Figures page's Projects section, the roadmap and the palette. The ids are the keys
 * of the shell's badges.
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
          id: 'library',
          label: label('/library'),
          icon: ICON['/library'],
          mobile: 'slot',
          link: linkOptions({ to: '/library' }),
          // a document, a collection and the list of them all are documents too, at their own addresses
          activeWhen: ({ pathname }: { pathname: string }) =>
            pathname.startsWith('/library') || pathname.startsWith('/reading') || pathname.startsWith('/artifacts'),
        },
        {
          id: 'yours',
          label: label('/yours'),
          icon: ICON['/yours'],
          mobile: 'slot',
          link: linkOptions({ to: '/yours' }),
        },
      ],
    },
    {
      id: 'machinery',
      label: '',
      items: [
        { id: 'work', label: label('/work'), icon: ICON['/work'], mobile: 'slot', link: linkOptions({ to: '/work' }) },
      ],
    },
    {
      id: 'before',
      label: 'Before',
      items: [
        { id: 'pulse', label: label('/pulse'), icon: ICON['/pulse'], link: linkOptions({ to: '/pulse' }) },
        { id: 'figures', label: label('/factory'), icon: ICON['/factory'], link: linkOptions({ to: '/factory' }) },
      ],
    },
  ],
})
