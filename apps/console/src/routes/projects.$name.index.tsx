import { Missing } from '@/components/page'
import { Loading } from '@/components/loading'
import { createFileRoute, Navigate } from '@tanstack/react-router'
import { failureNote } from '@/lib/api'
import { productOfRepo, slugOfProduct } from '@/lib/product'
import { warm } from '@/queries/client'
import { productsLiveQuery, useProductsLive } from '@/queries/products'
import { useProjectPage } from '@/queries/projects'

/** A repo's own address leads to its product's page; a repo with none (a work repo) shows its Checks. */
export const Route = createFileRoute('/projects/$name/')({
  loader: () => warm(productsLiveQuery),
  component: ToProduct,
})

function ToProduct() {
  const { name } = Route.useParams()
  const page = useProjectPage(name)
  const live = useProductsLive()
  if (live.data && page.data) {
    const product = productOfRepo(live.data, page.data.name)
    return product === null ? (
      <Navigate to="/projects/$name/setup" params={{ name: page.data.name }} replace />
    ) : (
      <Navigate to="/products/$name" params={{ name: slugOfProduct(product) }} replace />
    )
  }
  if (!live.isError) return <Loading what="this tab" rows={8} />
  return (
    <Missing
      says="The products did not load"
      why={failureNote(live.error)}
      action={{ label: 'Try again', onClick: () => void live.refetch() }}
    />
  )
}
