import {
  CpuIcon,
  FileTextIcon,
  GaugeIcon,
  GraphIcon,
  LightningIcon,
  SquaresFourIcon,
  type Icon,
} from '@phosphor-icons/react'
import { linkOptions } from '@tanstack/react-router'
import { defineNav } from 'basalt-ui/router'
import { SCREENS, type ScreenTarget } from './screens.ts'

const ICON = {
  '/': SquaresFourIcon,
  '/reading': FileTextIcon,
  '/needs-you': LightningIcon,
  '/work': GraphIcon,
  '/factory': CpuIcon,
  '/subscriptions': GaugeIcon,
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
 * The five places in two sections with no heading of their own, so the rail sets Work and Factory off from the three the
 * owner reads and answers (Pulse, Reading, Needs you) by the gap between sections, and the breadcrumb starts at the page.
 * The phone's section bar takes the first four (Pulse, Reading, Needs you, Work: `mobile: 'slot'`) with Factory under More.
 * A project's page is reached from the Factory page's Projects section, the roadmap and the palette. The ids are the keys
 * of the shell's badges.
 */
export const NAV = defineNav({
  sections: [
    {
      id: 'places',
      label: '',
      items: [
        { id: 'pulse', label: label('/'), icon: ICON['/'], mobile: 'slot', link: linkOptions({ to: '/' }) },
        {
          id: 'reading',
          label: label('/reading'),
          icon: ICON['/reading'],
          mobile: 'slot',
          link: linkOptions({ to: '/reading' }),
          // a document and a collection open inside Reading, at their own addresses
          activeWhen: ({ pathname }: { pathname: string }) =>
            pathname.startsWith('/reading') || pathname.startsWith('/artifacts'),
        },
        {
          id: 'needs',
          label: label('/needs-you'),
          icon: ICON['/needs-you'],
          mobile: 'slot',
          link: linkOptions({ to: '/needs-you' }),
        },
      ],
    },
    {
      id: 'machinery',
      label: '',
      items: [
        { id: 'work', label: label('/work'), icon: ICON['/work'], mobile: 'slot', link: linkOptions({ to: '/work' }) },
        { id: 'factory', label: label('/factory'), icon: ICON['/factory'], link: linkOptions({ to: '/factory' }) },
      ],
    },
  ],
})
