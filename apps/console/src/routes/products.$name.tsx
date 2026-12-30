import { Loading } from '@/components/loading'
import { createFileRoute, Link, Navigate, useNavigate } from '@tanstack/react-router'
import { Answer, Page, PageHead, Missing } from '@/components/page'
import { ProductPage } from '@/components/product/product-page'
import { LINK } from '@/components/project/parts'
import { PRODUCTS } from '@/lib/path'
import { ApiError, failureNote } from '@/lib/api'
import { keyOfProduct, nearestProducts, productAt, slugOfProduct } from '@/lib/product'
import { prefetchProduct, useProduct, useProductsLive } from '@/queries/products'

/**
 * A product's page (`components/product/product-page.tsx`). A product is several repos (`config/products.json`); a work
 * repo has no page. Its one address is its key (`planning-poker`), which the chats and the agents write; its name in any
 * case finds it too and is replaced by the key.
 */
export const Route = createFileRoute('/products/$name')({
  loader: ({ params }) => prefetchProduct(slugOfProduct(params.name)),
  component: Product,
})

function Product() {
  const { name } = Route.useParams()
  const product = useProduct(slugOfProduct(name))
  if (product.data) {
    if (product.data.key !== name) return <Navigate to="/products/$name" params={{ name: product.data.key }} replace />
    // every part is held for one product: another name starts them afresh
    return <ProductPage key={product.data.key} product={product.data} />
  }
  if (product.error instanceof ApiError && product.error.status === 404) return <Unknown name={name} />
  return (
    <Page>
      <PageHead title={name} parent={PRODUCTS}>
        {product.isError ? null : <Answer loading />}
      </PageHead>
      {product.isError ? (
        <Missing
          says="The product did not load"
          why={failureNote(product.error)}
          action={{ label: 'Try again', onClick: () => void product.refetch() }}
        />
      ) : (
        <Loading what="the project" rows={12} />
      )}
    </Page>
  )
}

/** No product is at the slug of this address: a key that is not its name's slug is found in the list, else the nearest. */
function Unknown({ name }: { name: string }) {
  const live = useProductsLive()
  const navigate = useNavigate()
  const found = live.data ? productAt(live.data.products, name) : undefined
  if (found && keyOfProduct(found) !== name)
    return <Navigate to="/products/$name" params={{ name: keyOfProduct(found) }} replace />
  const near = live.data ? nearestProducts(live.data.products, name) : []
  return (
    <Page>
      <PageHead title={name} parent={PRODUCTS}>
        {live.data || live.isError ? null : <Answer loading />}
      </PageHead>
      {live.data ? (
        <>
          <Missing
            says="No product of that name"
            why={
              near.length > 0
                ? `The factory has no product called ${name}. The nearest are listed below.`
                : `The factory has no product called ${name}.`
            }
            action={{ label: 'All projects', onClick: () => void navigate({ to: '/factory', hash: 'projects' }) }}
          />
          <nav aria-label="The nearest products" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {near.map((one) => (
              <Link key={one.product} to="/products/$name" params={{ name: keyOfProduct(one) }} className={LINK}>
                {one.product}
              </Link>
            ))}
          </nav>
        </>
      ) : live.isError ? (
        <Missing
          says="The products did not load"
          why={failureNote(live.error)}
          action={{ label: 'Try again', onClick: () => void live.refetch() }}
        />
      ) : (
        <Loading what="the project" rows={12} />
      )}
    </Page>
  )
}
