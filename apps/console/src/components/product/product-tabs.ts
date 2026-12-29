import { linkOptions } from '@tanstack/react-router'
import { navTarget } from 'basalt-ui/router'
import type { Tools } from '@/components/page'

/** The views of one product, each an address. */
export const productTabs = (key: string, current: 'overview' | 'setup'): Tools['tabs'] => ({
  label: 'Product sections',
  links: [
    {
      label: 'Overview',
      href: navTarget(linkOptions({ to: '/products/$name', params: { name: key } })),
      current: current === 'overview',
    },
    {
      label: 'Setup',
      href: navTarget(linkOptions({ to: '/products/$name/setup', params: { name: key } })),
      current: current === 'setup',
    },
  ],
})
