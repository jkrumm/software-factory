import { Loading } from '@/components/loading'
import { createFileRoute } from '@tanstack/react-router'
import { PlanTable } from '@/components/project/activity'
import { prefetchProjectTab, useProjectPlan } from '@/queries/projects'

/** Plan: every row of the plan with its state and why, and how far it is. Reads only the plan. */
export const Route = createFileRoute('/projects/$name/plan')({
  loader: ({ params }) => prefetchProjectTab(params.name, 'plan'),
  component: ProjectPlan,
})

function ProjectPlan() {
  const { name } = Route.useParams()
  const plan = useProjectPlan(name)
  if (!plan.data) return <Loading what="this tab" rows={8} />
  return <PlanTable project={name} rows={plan.data.rows} pruned={plan.data.pruned} error={plan.data.error} />
}
