import type { ProductModel } from '@software-factory/contract'
import { usePhone } from 'basalt-ui/page'
import { PRODUCTS, productPath } from '@/lib/path'

/**
 * The header of a product's view: the path "Products / Argo / Plans". A phone draws the title alone, so there it is the
 * product's name, as on Setup, and the marked tab says which view.
 */
export function useViewHead(product: ProductModel | undefined, view: string) {
  const phone = usePhone()
  if (!product) return { title: view }
  return phone
    ? { title: product.name, parent: PRODUCTS }
    : { title: view, parent: productPath(product.key, product.name) }
}
