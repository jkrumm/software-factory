import type { ProductModel } from '@software-factory/contract'
import { Navigate } from '@tanstack/react-router'
import type { ComponentProps, ReactNode } from 'react'
import { Loading } from '@/components/loading'
import { Answer, Missing, Page, PageHead } from '@/components/page'
import { ApiError, failureNote } from '@/lib/api'
import { PRODUCTS } from '@/lib/path'
import { slugOfProduct } from '@/lib/product'
import { useProduct } from '@/queries/products'
import { productTabs, type ProductView } from './product-tabs'

/**
 * A view of one product: the product read, its address written as its key, the views in the tool row while it loads. An
 * address of no product goes to the product's own page, which says so and offers the nearest.
 */
export function AtProduct({
  name,
  view,
  to,
  children,
}: {
  /** what the address holds */
  name: string
  view: Exclude<ProductView, 'overview' | 'setup'>
  to: '/products/$name/plans' | '/products/$name/work' | '/products/$name/documents'
  children: (product: ProductModel) => ReactNode
}) {
  const product = useProduct(slugOfProduct(name))
  if (product.data) {
    const { key } = product.data
    if (key !== name) return <Navigate to={to} params={{ name: key }} search={true} replace />
    return children(product.data)
  }
  if (product.error instanceof ApiError && product.error.status === 404)
    return <Navigate to="/products/$name" params={{ name }} replace />
  return <ProductUnread name={name} query={product} tools={{ tabs: productTabs(name, view) }} />
}

/** A product that is not read yet, or could not be: its name, the views where they are known, and the retry. */
export function ProductUnread({
  name,
  query,
  tools,
}: {
  name: string
  query: ReturnType<typeof useProduct>
  tools?: ComponentProps<typeof PageHead>['tools']
}) {
  return (
    <Page>
      <PageHead title={name} parent={PRODUCTS} {...(tools ? { tools } : {})}>
        {query.isError ? null : <Answer loading />}
      </PageHead>
      {query.isError ? (
        <Missing
          says="The product did not load"
          why={failureNote(query.error)}
          action={{ label: 'Try again', onClick: () => void query.refetch() }}
        />
      ) : (
        <Loading what="the project" rows={12} />
      )}
    </Page>
  )
}
