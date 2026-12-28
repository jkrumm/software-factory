import { createFileRoute, Link, Navigate, useNavigate } from '@tanstack/react-router'
import { ProductPage } from '@/components/product/product-page'
import { EmptyState, Page, PageHeader } from '@/components/page'
import { LINK } from '@/components/project/parts'
import { ProjectSkeleton } from '@/components/skeletons'
import { failureNote } from '@/lib/api'
import { nearestProducts, productAt, slugOfProduct } from '@/lib/product'
import { warm } from '@/queries/client'
import { productsLiveQuery, useProductsLive } from '@/queries/products'

/**
 * A product's page: how it stands, what its users have, what moves and came out, its chats and documents. A product is
 * several repos (`config/products.json`); a work repo has no page here (`/v1/products/live` leaves it off). Its one address
 * is its key (`planning-poker`), which the chats and the agents write; its name in any case finds it too and is replaced by the key.
 */
export const Route = createFileRoute('/products/$name')({
  loader: () => warm(productsLiveQuery),
  component: Product,
})

function Product() {
  const { name } = Route.useParams()
  const live = useProductsLive()
  const navigate = useNavigate()
  const found = live.data ? productAt(live.data.products, name) : undefined
  if (found) {
    const key = slugOfProduct(found.product)
    if (key !== name) return <Navigate to="/products/$name" params={{ name: key }} replace />
    // every part is held for one product: another name starts them afresh
    return <ProductPage key={found.product} product={found.product} live={found} />
  }
  const near = live.data ? nearestProducts(live.data.products, name) : []
  return (
    <Page fluid>
      <PageHeader title={name} loading={!live.data && !live.isError} />
      {live.data ? (
        <>
          <EmptyState
            title="No product of that name"
            cause={
              near.length > 0
                ? `The factory has no product called ${name}. The nearest are listed below.`
                : `The factory has no product called ${name}.`
            }
            action={{ label: 'All projects', onClick: () => void navigate({ to: '/factory', hash: 'projects' }) }}
          />
          <nav aria-label="The nearest products" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {near.map((one) => (
              <Link
                key={one.product}
                to="/products/$name"
                params={{ name: slugOfProduct(one.product) }}
                className={LINK}
              >
                {one.product}
              </Link>
            ))}
          </nav>
        </>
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
