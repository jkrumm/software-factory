import { createFileRoute } from '@tanstack/react-router'
import { PlanPage } from '@/components/plan/plan-page'
import { warm } from '@/queries/client'
import { productsLiveQuery } from '@/queries/products'
import { planRoadmapQuery } from '@/queries/roadmap'

/** A plan's own page: its end, its order and every step (`lib/plan-page.ts` for its address). */
export const Route = createFileRoute('/products/$name_/plans/$plan')({
  loader: () => {
    warm(productsLiveQuery)
    warm(planRoadmapQuery)
  },
  component: Plan,
})

function Plan() {
  const { name, plan } = Route.useParams()
  return <PlanPage key={`${name}/${plan}`} name={name} folder={plan} />
}
