import { createFileRoute } from '@tanstack/react-router'
import { AtProduct } from '@/components/product/at-product'
import { WorkList } from '@/components/work/list'
import { workListControls } from '@/lib/work-list-table'

/** A product's work: the Work list of its changes alone, with the same filters. */
export const Route = createFileRoute('/products/$name_/work')({
  validateSearch: workListControls.validateSearch,
  search: { middlewares: workListControls.middlewares },
  component: ProductWork,
})

function ProductWork() {
  const { name } = Route.useParams()
  return (
    <AtProduct name={name} view="work" to="/products/$name/work">
      {(product) => <WorkList key={product.key} product={product} />}
    </AtProduct>
  )
}
