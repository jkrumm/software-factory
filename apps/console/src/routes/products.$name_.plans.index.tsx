import { createFileRoute } from '@tanstack/react-router'
import { AtProduct } from '@/components/product/at-product'
import { PlansPage } from '@/components/product/plans'
import { warm } from '@/queries/client'
import { planRoadmapQuery } from '@/queries/roadmap'

/** A product's plans: one row a plan (`components/product/plans.tsx`). */
export const Route = createFileRoute('/products/$name_/plans/')({
  loader: () => warm(planRoadmapQuery),
  component: ProductPlans,
})

function ProductPlans() {
  const { name } = Route.useParams()
  return (
    <AtProduct name={name} view="plans" to="/products/$name/plans">
      {(product) => <PlansPage key={product.key} product={product} />}
    </AtProduct>
  )
}
