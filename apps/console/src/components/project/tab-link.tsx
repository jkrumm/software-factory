import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { type ProjectTab, prefetchProjectTab } from '@/queries/projects'

export type ProjectScreen = ProjectTab

export const SCREEN_WORDS: Record<ProjectScreen, string> = {
  plan: 'Plan',
  health: 'Checks',
  marks: 'Marks',
  setup: 'Setup',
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
