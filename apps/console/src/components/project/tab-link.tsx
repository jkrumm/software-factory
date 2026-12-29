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

/** The address of one tab of a repo's page, for a prop that takes a link. */
export function screenTarget(name: string, screen: ProjectScreen) {
  const params = { name }
  switch (screen) {
    case 'plan':
      return navTarget(linkOptions({ to: '/projects/$name/plan', params }))
    case 'health':
      return navTarget(linkOptions({ to: '/projects/$name/health', params }))
    case 'marks':
      return navTarget(linkOptions({ to: '/projects/$name/marks', params }))
    case 'setup':
      return navTarget(linkOptions({ to: '/projects/$name/setup', params }))
  }
}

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
  const shared = {
    params: { name },
    className,
    onClick,
    onMouseEnter: warm,
    onFocus: warm,
    activeOptions: { exact: true },
  }
  switch (screen) {
    case 'plan':
      return (
        <Link to="/projects/$name/plan" {...shared}>
          {children}
        </Link>
      )
    case 'health':
      return (
        <Link to="/projects/$name/health" {...shared}>
          {children}
        </Link>
      )
    case 'marks':
      return (
        <Link to="/projects/$name/marks" {...shared}>
          {children}
        </Link>
      )
    case 'setup':
      return (
        <Link to="/projects/$name/setup" {...shared}>
          {children}
        </Link>
      )
  }
}
