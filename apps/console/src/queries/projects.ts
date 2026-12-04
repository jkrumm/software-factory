import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import {
  fetchProjectHygiene,
  fetchProjectIndex,
  fetchProjectPage,
  fetchProjectPlan,
  fetchProjectSetup,
} from '@/lib/api'
import { retryUnlessMissing, streamFed, warm } from './client.ts'
import { flowQuery } from './work.ts'

/** Every project with its counts and its newest hygiene pass. */
export const projectIndexQuery = liveQuery(
  queryOptions({ queryKey: ['project-index'], queryFn: ({ signal }) => fetchProjectIndex(signal) }),
  streamFed,
)

export function useProjectIndex() {
  return useQuery(projectIndexQuery)
}

/** One project's page, its plan rows and its hygiene: the route's loader warms them, the hooks keep them current. */
const projectPageQuery = (name: string) =>
  liveQuery(
    queryOptions({
      queryKey: ['project-page', name],
      queryFn: ({ signal }) => fetchProjectPage(name, signal),
      retry: retryUnlessMissing,
    }),
    streamFed,
  )
const projectPlanQuery = (name: string) =>
  liveQuery(
    queryOptions({
      queryKey: ['project-plan', name],
      queryFn: ({ signal }) => fetchProjectPlan(name, signal),
      retry: retryUnlessMissing,
    }),
    streamFed,
  )
const projectHygieneQuery = (name: string) =>
  liveQuery(
    queryOptions({
      queryKey: ['project-hygiene', name],
      queryFn: ({ signal }) => fetchProjectHygiene(name, signal),
      retry: retryUnlessMissing,
    }),
    streamFed,
  )
/** A project's setup changes only when the factory reads its project.yaml: it loads when its tab opens, and on focus. */
const projectSetupQuery = (name: string) =>
  liveQuery(
    queryOptions({
      queryKey: ['project-setup', name],
      queryFn: ({ signal }) => fetchProjectSetup(name, signal),
      retry: retryUnlessMissing,
    }),
    'standard',
  )

export function useProjectSetup(name: string) {
  return useQuery(projectSetupQuery(name))
}

export function useProjectPage(name: string) {
  return useQuery(projectPageQuery(name))
}

export function useProjectPlan(name: string) {
  return useQuery(projectPlanQuery(name))
}

export function useProjectHygiene(name: string) {
  return useQuery(projectHygieneQuery(name))
}

/** The tabs of a project's page; each has its own address (`/projects/<name>/<tab>`, the first screen is the project's own address) and reads only its own data. */
export const PROJECT_TABS = ['work', 'plan', 'shipped', 'hygiene', 'setup'] as const
export type ProjectTab = (typeof PROJECT_TABS)[number]

/** Warms the page of a project, which every tab reads, on a hover or a focus of a link to it. */
export function prefetchProject(name: string): void {
  warm(projectPageQuery(name))
}

/** Warms what the first screen of a project reads beside its page: the plan's next rows and the hygiene's red probes. */
export function prefetchProjectOverview(name: string): void {
  prefetchProject(name)
  warm(projectPlanQuery(name))
  warm(projectHygieneQuery(name))
}

/** Warms the data of one tab. */
export function prefetchProjectTab(name: string, tab: ProjectTab): void {
  prefetchProject(name)
  if (tab === 'plan') warm(projectPlanQuery(name))
  if (tab === 'hygiene') warm(projectHygieneQuery(name))
  if (tab === 'setup') warm(projectSetupQuery(name))
  if (tab === 'work') warm(flowQuery)
}
