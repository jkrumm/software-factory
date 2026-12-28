import { createFileRoute, Navigate } from '@tanstack/react-router'
import { EmptyState } from '@/components/page'
import { ProjectTabSkeleton } from '@/components/skeletons'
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
      <Navigate to="/projects/$name/health" params={{ name: page.data.name }} replace />
    ) : (
      <Navigate to="/products/$name" params={{ name: slugOfProduct(product) }} replace />
    )
  }
  if (!live.isError) return <ProjectTabSkeleton />
  return (
    <EmptyState
      title="The products did not load"
      cause={failureNote(live.error)}
      action={{ label: 'Try again', onClick: () => void live.refetch() }}
    />
  )
}
