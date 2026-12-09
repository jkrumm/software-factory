import { CpuIcon, FileTextIcon, GraphIcon, LightningIcon, SquaresFourIcon, type Icon } from '@phosphor-icons/react'
import { linkOptions } from '@tanstack/react-router'
import { defineNav } from 'basalt-ui/router'
import { SCREENS, type ScreenTarget } from './screens.ts'

const ICON = {
  '/': SquaresFourIcon,
  '/needs-you': LightningIcon,
  '/work': GraphIcon,
  '/reading': FileTextIcon,
  '/factory': CpuIcon,
} as const satisfies Record<ScreenTarget, Icon>

/** The screens of `screens.ts` with their icons, in their order. */
export const SCREEN_LIST = SCREENS.map((screen) => ({ ...screen, icon: ICON[screen.to] }))

const label = (to: ScreenTarget): string => SCREENS.find((screen) => screen.to === to)?.label ?? to

/**
 * The five places, one section ("Console", the root of the breadcrumb) so the phone's section bar takes the first four (Pulse,
 * Needs you, Work, Reading) with Factory under More, which stays lit on it. A project's page is reached from the
 * Factory page's Projects section, the roadmap and the palette. The ids are the keys of the shell's badges.
 */
export const NAV = defineNav({
  sections: [
    {
      id: 'places',
      label: 'Console',
      items: [
        { id: 'pulse', label: label('/'), icon: ICON['/'], link: linkOptions({ to: '/' }) },
        { id: 'needs', label: label('/needs-you'), icon: ICON['/needs-you'], link: linkOptions({ to: '/needs-you' }) },
        { id: 'work', label: label('/work'), icon: ICON['/work'], link: linkOptions({ to: '/work' }) },
        {
          id: 'reading',
          label: label('/reading'),
          icon: ICON['/reading'],
          link: linkOptions({ to: '/reading' }),
          // a document and a collection open inside Reading, at their own addresses
          activeWhen: ({ pathname }: { pathname: string }) =>
            pathname.startsWith('/reading') || pathname.startsWith('/artifacts'),
        },
        {
          id: 'factory',
          label: label('/factory'),
          icon: ICON['/factory'],
          link: linkOptions({ to: '/factory' }),
        },
      ],
    },
  ],
})
