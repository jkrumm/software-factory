import { createFileRoute } from '@tanstack/react-router'
import { MonitorsSection } from '@/components/project/activity'
import { PlanKeys, RepoFacts, SetupForm } from '@/components/project/setup'
import { ProjectTabSkeleton } from '@/components/skeletons'
import { useNow } from 'basalt-ui'
import { prefetchProjectTab, useProjectPage, useProjectSetup } from '@/queries/projects'

/**
 * Setup: where the project is read from and its merge windows, the monitors that file alerts here, the plan's keys
 * (closed) and the project.yaml as a described form with the file behind a toggle.
 */
export const Route = createFileRoute('/projects/$name/setup')({
  loader: ({ params }) => prefetchProjectTab(params.name, 'setup'),
  component: ProjectSetup,
})

function ProjectSetup() {
  const { name } = Route.useParams()
  const setup = useProjectSetup(name)
  const page = useProjectPage(name)
  const now = useNow(30_000)
  if (!setup.data || !page.data) return <ProjectTabSkeleton />
  return (
    // oxlint-disable-next-line basalt/page-root -- a project tab inside its page's own Page; rebuilt by its own row; no basalt-ui gap
    <div className="@container grid gap-10" data-shot="setup">
      <RepoFacts page={page.data} now={now} />
      <MonitorsSection page={page.data} />
      <PlanKeys name={name} />
      <SetupForm model={setup.data} work={page.data.work} />
    </div>
  )
}
