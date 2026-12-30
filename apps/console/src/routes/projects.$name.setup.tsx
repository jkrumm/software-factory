import { Loading } from '@/components/loading'
import { createFileRoute, Navigate } from '@tanstack/react-router'
import { useProductsLive } from '@/queries/products'
import { SetupBody } from '@/components/product/setup-view'
import { productOfRepo, slugOfProduct } from '@/lib/product'
import { prefetchProjectTab, useProjectPage } from '@/queries/projects'

/**
 * A repo's setup and health. A repo of a product shows them on the product's page; a work repo has no product there
 * (`/v1/products/live` leaves it off), so it keeps them here, read only.
 */
export const Route = createFileRoute('/projects/$name/setup')({
  loader: ({ params }) => prefetchProjectTab(params.name, 'setup'),
  component: ProjectSetup,
})

function ProjectSetup() {
  const { name } = Route.useParams()
  const page = useProjectPage(name)
  const live = useProductsLive()
  if (!page.data || (!live.data && !live.isError)) return <Loading what="this tab" rows={8} />
  const product = live.data && !page.data.work ? productOfRepo(live.data, page.data.name) : null
  if (product !== null) {
    return (
      // oxlint-disable-next-line basalt/router-search -- the one key of the target route, no basalt-ui gap
      <Navigate to="/products/$name/setup" params={{ name: slugOfProduct(product) }} search={{ repo: name }} replace />
    )
  }
  return <SetupBody repo={name} chat={null} />
}
