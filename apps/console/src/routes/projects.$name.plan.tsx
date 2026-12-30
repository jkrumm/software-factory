import { createFileRoute, Navigate } from '@tanstack/react-router'
import { Loading } from '@/components/loading'
import { PlanTable } from '@/components/project/activity'
import { productOfRepo, slugOfProduct } from '@/lib/product'
import { warm } from '@/queries/client'
import { productsLiveQuery, useProductsLive } from '@/queries/products'
import { useProjectPlan } from '@/queries/projects'

/** A repo's old plan table: its product's Plans tab holds it; a repo of no product (a work repo) keeps its rows here. */
export const Route = createFileRoute('/projects/$name/plan')({
  loader: () => warm(productsLiveQuery),
  component: ProjectPlan,
})

function ProjectPlan() {
  const { name } = Route.useParams()
  const live = useProductsLive()
  if (!live.data && !live.isError) return <Loading what="this tab" rows={8} />
  const product = live.data ? productOfRepo(live.data, name) : null
  if (product !== null) return <Navigate to="/products/$name/plans" params={{ name: slugOfProduct(product) }} replace />
  return <PlanRows name={name} />
}

function PlanRows({ name }: { name: string }) {
  const plan = useProjectPlan(name)
  if (!plan.data) return <Loading what="this tab" rows={8} />
  return <PlanTable project={name} rows={plan.data.rows} pruned={plan.data.pruned} error={plan.data.error} />
}
