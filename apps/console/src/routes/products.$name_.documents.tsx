import { createFileRoute } from '@tanstack/react-router'
import { LibraryPage } from '@/components/library/page'
import { AtProduct } from '@/components/product/at-product'
import { libraryFilters } from '@/lib/filters'

/** A product's documents: the Library of its documents alone; `q` searches them. */
export const Route = createFileRoute('/products/$name_/documents')({
  validateSearch: libraryFilters.validateSearch,
  search: { middlewares: libraryFilters.middlewares },
  component: ProductDocumentsView,
})

function ProductDocumentsView() {
  const { name } = Route.useParams()
  return (
    <AtProduct name={name} view="documents" to="/products/$name/documents">
      {(product) => <LibraryPage key={product.key} product={product} />}
    </AtProduct>
  )
}
