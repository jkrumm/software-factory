/** A thing a link or an address names, for its menu. */
export type ThingRef =
  | { kind: 'change'; number: number }
  | { kind: 'chat'; thread: number }
  | { kind: 'product'; slug: string }

// a change here is an Issue; `/results/changes/` holds the machine's own changes, which have no acts
const CHANGE = /^\/issues\/(\d+)$/
const CHAT = /^\/chats\/(\d+)$/
const PRODUCT = /^\/products\/([^/]+)$/

/** The change, chat or product whose own page this path is; a part of its page, a list or another kind is none. */
export function thingAt(pathname: string): ThingRef | null {
  const change = CHANGE.exec(pathname)
  if (change) return { kind: 'change', number: Number(change[1]) }
  const chat = CHAT.exec(pathname)
  if (chat) return { kind: 'chat', thread: Number(chat[1]) }
  const product = PRODUCT.exec(pathname)
  if (product) return { kind: 'product', slug: decodeURIComponent(product[1] as string) }
  return null
}

/** The thing of the link a press landed on; null: there is none, and the browser's own menu stays. */
export function thingOfElement(target: EventTarget | null): ThingRef | null {
  if (!(target instanceof Element)) return null
  const link = target.closest('a[href]')
  if (!(link instanceof HTMLAnchorElement) || link.origin !== window.location.origin) return null
  return thingAt(link.pathname)
}
