import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { ProductPage } from '@/components/product/product-page'
import { EmptyState, Page, PageHeader } from '@/components/page'
import { ProjectSkeleton } from '@/components/skeletons'
import { failureNote } from '@/lib/api'
import { warm } from '@/queries/client'
import { productsLiveQuery, useProductsLive } from '@/queries/products'

/**
 * A product's page: how it stands, what its users have, what moves and came out, its chats and documents. A product is
 * several repos (`config/products.json`); a work repo has no page here (`/v1/products/live` leaves it off).
 */
export const Route = createFileRoute('/products/$name')({
  loader: () => warm(productsLiveQuery),
  component: Product,
})

function Product() {
  const { name } = Route.useParams()
  const live = useProductsLive()
  const navigate = useNavigate()
  const found = live.data?.products.find((one) => one.product === name)
  // every part is held for one product: another name starts them afresh
  if (found) return <ProductPage key={name} product={name} live={found} />
  return (
    <Page fluid>
      <PageHeader title={name} loading={!live.data && !live.isError} />
      {live.data ? (
        <EmptyState
          title="No product of that name"
          cause={`The factory has no product called ${name}.`}
          action={{ label: 'All projects', onClick: () => void navigate({ to: '/factory', hash: 'projects' }) }}
        />
      ) : live.isError ? (
        <EmptyState
          title="The products did not load"
          cause={failureNote(live.error)}
          action={{ label: 'Try again', onClick: () => void live.refetch() }}
        />
      ) : (
        <ProjectSkeleton />
      )}
    </Page>
  )
}
