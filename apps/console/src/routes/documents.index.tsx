import { createFileRoute } from '@tanstack/react-router'
import { LibraryPage } from '@/components/library/page'
import { libraryFilters } from '@/lib/filters'

export const Route = createFileRoute('/documents/')({
  /** `product` narrows to one product, `q` searches the text: `/documents?product=Argo` is a linkable view. */
  validateSearch: libraryFilters.validateSearch,
  search: { middlewares: libraryFilters.middlewares },
  component: LibraryPage,
})
