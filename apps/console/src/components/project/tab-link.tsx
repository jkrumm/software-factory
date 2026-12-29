import { Link, linkOptions } from '@tanstack/react-router'
import { navTarget } from 'basalt-ui/router'
import type { ReactNode } from 'react'
import { type ProjectTab, prefetchProjectTab } from '@/queries/projects'

export type ProjectScreen = ProjectTab

export const SCREEN_WORDS: Record<ProjectScreen, string> = {
  plan: 'Plan',
  health: 'Checks',
  marks: 'Marks',
  setup: 'Setup',
}

const SCREEN_ROUTES = {
  plan: '/projects/$name/plan',
  health: '/projects/$name/health',
  marks: '/projects/$name/marks',
  setup: '/projects/$name/setup',
} as const satisfies Record<ProjectScreen, string>

/** The address of one tab of a repo's page, for a prop that takes a link. */
export const screenTarget = (name: string, screen: ProjectScreen) =>
  navTarget(linkOptions({ to: SCREEN_ROUTES[screen], params: { name } }))

/** A link to one tab of a repo's page (`/projects/<name>/<tab>`); hover and focus warm its data. */
export function ScreenLink({
  name,
  screen,
  className,
  children,
  onClick,
}: {
  name: string
  screen: ProjectScreen
  className?: string
  children: ReactNode
  onClick?: () => void
}) {
  const warm = () => prefetchProjectTab(name, screen)
  return (
    <Link
      to={SCREEN_ROUTES[screen]}
      params={{ name }}
      className={className}
      onClick={onClick}
      onMouseEnter={warm}
      onFocus={warm}
      activeOptions={{ exact: true }}
    >
      {children}
    </Link>
  )
}
