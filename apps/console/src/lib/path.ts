import { linkOptions } from '@tanstack/react-router'
import type { LinkHref } from 'basalt-ui'
import { navTarget } from 'basalt-ui/router'
import { useEffect, useSyncExternalStore } from 'react'

/**
 * The part of the path above a page (`docs/design/clear.md`, "The path"): a place, a product or the chat it came from. The
 * header draws it before the page's own name, and a click on it goes there. The places and their views need none: their
 * addresses say them. More than one part is a list, the nearest last.
 */
export interface PathPart {
  label: string
  href: LinkHref
}

/** Until the table of all products is live, the products are the projects' list on Figures. */
export const ALL_PRODUCTS_LINK = linkOptions({ to: '/factory', hash: 'projects' })
export const ALL_PRODUCTS = navTarget(ALL_PRODUCTS_LINK)

export const PRODUCTS: PathPart = { label: 'Products', href: ALL_PRODUCTS }

/** What stands above a thing of one product: all products, then its own. */
export const productPath = (key: string, name: string): readonly PathPart[] => [
  PRODUCTS,
  { label: name, href: navTarget(linkOptions({ to: '/products/$name', params: { name: key } })) },
]

export const YOURS: PathPart = { label: 'Yours', href: navTarget(linkOptions({ to: '/yours' })) }
export const WORK: PathPart = { label: 'Work', href: navTarget(linkOptions({ to: '/work' })) }
export const RESULTS: PathPart = { label: 'Results', href: navTarget(linkOptions({ to: '/results' })) }
export const DOCUMENTS: PathPart = { label: 'Documents', href: navTarget(linkOptions({ to: '/documents' })) }

// the window's title is the path too, and the shell writes it: the page on screen says what stands above it
let above: string | undefined
const listeners = new Set<() => void>()
const say = (next: string | undefined) => {
  above = next
  for (const listener of listeners) listener()
}

export function usePathAbove(above: PathPart | readonly PathPart[] | undefined): void {
  const label =
    above === undefined
      ? undefined
      : [above]
          .flat()
          .map((part) => part.label)
          .join(' / ')
  useEffect(() => {
    if (label === undefined) return
    say(label)
    return () => say(undefined)
  }, [label])
}

export const useSaidAbove = (): string | undefined =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => above,
  )
