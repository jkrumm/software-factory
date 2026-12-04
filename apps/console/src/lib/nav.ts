import {
  CpuIcon,
  FileTextIcon,
  FolderSimpleIcon,
  GraphIcon,
  IdentificationBadgeIcon,
  LightningIcon,
  SquaresFourIcon,
  TrendUpIcon,
  type Icon,
} from '@phosphor-icons/react'
import { linkOptions } from '@tanstack/react-router'
import { defineNav } from 'basalt-ui/router'
import { SCREENS, type ScreenTarget } from './screens.ts'

const ICON = {
  '/': SquaresFourIcon,
  '/needs-you': LightningIcon,
  '/chain': GraphIcon,
  '/projects': FolderSimpleIcon,
  '/artifacts': FileTextIcon,
  '/throughput': CpuIcon,
  '/improve': TrendUpIcon,
  '/accounts': IdentificationBadgeIcon,
} as const satisfies Record<ScreenTarget, Icon>

/** The screens of `screens.ts` with their icons, in their order. */
export const SCREEN_LIST = SCREENS.map((screen) => ({ ...screen, icon: ICON[screen.to] }))

const label = (to: ScreenTarget): string => SCREENS.find((screen) => screen.to === to)?.label ?? to

/**
 * The seven places, one section ("Console", the root of the breadcrumb) so the phone's section bar takes the first four (Pulse,
 * Needs you, Work, Reading) with Projects, Capacity and Targets under More, which stays lit on them. Reading stands
 * before Projects for that: an item kept off the bar with `mobile: false` lights no tab. The ids are the keys of the
 * shell's badges.
 */
export const NAV = defineNav({
  sections: [
    {
      id: 'places',
      label: 'Console',
      items: [
        { id: 'pulse', label: label('/'), icon: ICON['/'], link: linkOptions({ to: '/' }) },
        { id: 'needs', label: label('/needs-you'), icon: ICON['/needs-you'], link: linkOptions({ to: '/needs-you' }) },
        { id: 'work', label: label('/chain'), icon: ICON['/chain'], link: linkOptions({ to: '/chain' }) },
        {
          id: 'reading',
          label: label('/artifacts'),
          icon: ICON['/artifacts'],
          link: linkOptions({ to: '/artifacts' }),
        },
        {
          id: 'projects',
          label: label('/projects'),
          icon: ICON['/projects'],
          link: linkOptions({ to: '/projects' }),
        },
        {
          id: 'capacity',
          label: label('/throughput'),
          icon: ICON['/throughput'],
          link: linkOptions({ to: '/throughput' }),
          activeWhen: ({ pathname }: { pathname: string }) =>
            pathname.startsWith('/throughput') || pathname.startsWith('/accounts'),
        },
        { id: 'targets', label: label('/improve'), icon: ICON['/improve'], link: linkOptions({ to: '/improve' }) },
      ],
    },
  ],
})
