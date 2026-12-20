import { createFileRoute } from '@tanstack/react-router'
import { MarksList } from '@/components/marks/marks-list'
import { EmptyState } from '@/components/page'
import { ProjectTabSkeleton } from '@/components/skeletons'
import { failureNote } from '@/lib/api'
import { prefetchProjectTab } from '@/queries/projects'
import { useProjectMarks } from '@/queries/marks'

/** Marks: what the owner marked on this project's running pages, and what became of each. */
export const Route = createFileRoute('/projects/$name/marks')({
  loader: ({ params }) => prefetchProjectTab(params.name, 'marks'),
  component: ProjectMarks,
})

function ProjectMarks() {
  const { name } = Route.useParams()
  const marks = useProjectMarks(name)
  if (marks.data) return <MarksList project={name} marks={marks.data.marks} />
  if (!marks.isError) return <ProjectTabSkeleton />
  return (
    <EmptyState
      title="The marks did not load"
      cause={failureNote(marks.error)}
      action={{ label: 'Try again', onClick: () => void marks.refetch() }}
    />
  )
}
