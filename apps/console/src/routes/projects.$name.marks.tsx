import { Missing } from '@/components/page'
import { Loading } from '@/components/loading'
import { createFileRoute } from '@tanstack/react-router'
import { MarksList } from '@/components/marks/marks-list'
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
  if (!marks.isError) return <Loading what="this tab" rows={8} />
  return (
    <Missing
      says="The marks did not load"
      why={failureNote(marks.error)}
      action={{ label: 'Try again', onClick: () => void marks.refetch() }}
    />
  )
}
