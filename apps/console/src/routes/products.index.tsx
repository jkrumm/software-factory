import { createFileRoute } from '@tanstack/react-router'
import { ProductsPage } from '@/components/products/page'
import { productsFilters } from '@/lib/filters'
import { prefetchProductHeads } from '@/queries/products'

/** All products in one table; what is typed, which rows and in what order stand in the address. */
export const Route = createFileRoute('/products/')({
  validateSearch: productsFilters.validateSearch,
  search: { middlewares: productsFilters.middlewares },
  loader: () => prefetchProductHeads(),
  component: ProductsPage,
})
