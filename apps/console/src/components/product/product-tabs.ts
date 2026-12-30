import { linkOptions } from '@tanstack/react-router'
import { navTarget } from 'basalt-ui/router'
import type { Tools } from '@/components/page'

/** The views of one product, each an address. */
export type ProductView = 'overview' | 'plans' | 'work' | 'documents' | 'setup'

const VIEWS = [
  ['overview', 'Overview', '/products/$name'],
  ['plans', 'Plans', '/products/$name/plans'],
  ['work', 'Work', '/products/$name/work'],
  ['documents', 'Documents', '/products/$name/documents'],
  ['setup', 'Setup', '/products/$name/setup'],
] as const

export const productTabs = (key: string, current: ProductView): Tools['tabs'] => ({
  label: 'Product sections',
  links: VIEWS.map(([view, label, to]) => ({
    label,
    href: navTarget(linkOptions({ to, params: { name: key } })),
    current: view === current,
  })),
})
