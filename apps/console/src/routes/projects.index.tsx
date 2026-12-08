import { createFileRoute } from '@tanstack/react-router'
import { ProjectTable } from '@/components/project/table'
import { EmptyState, Page, PageHeader } from '@/components/page'
import { ProjectIndexSkeleton } from '@/components/skeletons'
import { useNow } from '@/lib/now'
import { projectIndexQuery, useProjectIndex } from '@/queries/projects'
import { queryClient } from '@/queries/client'
import { useScreen, useScreenNote } from '@/lib/screen'

export const Route = createFileRoute('/projects/')({
  loader: () => void queryClient.query(projectIndexQuery).catch(() => undefined),
  component: Projects,
})

/** Every project in one table: one request (`GET /v1/projects`) carries every figure, the digest previews included. */
function Projects() {
  const index = useProjectIndex()
  const screen = useScreen(index)
  const note = useScreenNote(screen, index.error)
  const now = useNow(30_000)

  if (!index.data)
    return (
      <Page fluid>
        <PageHeader title="Projects" compact loading={screen === 'loading'} note={note} />
        {screen === 'loading' ? <ProjectIndexSkeleton /> : null}
      </Page>
    )

  const { projects } = index.data
  if (projects.length === 0)
    return (
      <Page>
        <PageHeader title="Projects" />
        <EmptyState title="No project yet" cause="A repo shows here once the factory has read its project.yaml." />
      </Page>
    )
  const moving = projects.filter((p) => p.shipped.hours.some((n) => n > 0)).length
  const running = projects.reduce((sum, p) => sum + p.leads.running, 0)
  return (
    <Page fluid>
      <PageHeader
        title="Projects"
        compact
        note={`${projects.length} projects, ${moving} of them shipped in 7 days, ${running} leads running`}
      />
      <div className="grid gap-3">
        <ProjectTable model={index.data} now={now} />
        <p className="text-xs text-muted-foreground">
          Set from a terminal: <code className="font-mono">factory queue prio 5 --project &lt;name&gt;</code> (a higher
          project starts first among Issues of one plan rank and priority) and{' '}
          <code className="font-mono">factory queue set drain --project &lt;name&gt; --reason "&lt;why&gt;"</code> (
          <code className="font-mono">run</code> starts it again).
        </p>
      </div>
    </Page>
  )
}
