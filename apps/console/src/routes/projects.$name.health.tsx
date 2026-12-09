import { createFileRoute } from '@tanstack/react-router'
import { HealthTab } from '@/components/project/health'
import { ProjectTabSkeleton } from '@/components/skeletons'
import { useNow } from '@/lib/now'
import { prefetchProjectTab, useProjectHygiene, useProjectPage } from '@/queries/projects'

/** Health: production and the checks, and what is wrong with either. Reads the page and the hygiene. */
export const Route = createFileRoute('/projects/$name/health')({
  loader: ({ params }) => prefetchProjectTab(params.name, 'health'),
  component: ProjectHealth,
})

function ProjectHealth() {
  const { name } = Route.useParams()
  const page = useProjectPage(name)
  const hygiene = useProjectHygiene(name)
  const now = useNow(30_000)
  if (!page.data || !hygiene.data) return <ProjectTabSkeleton />
  return <HealthTab page={page.data} hygiene={hygiene.data} now={now} />
}
