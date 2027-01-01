/** A thing a link or an address names, for its menu. */
export type ThingRef =
  | { kind: 'change'; number: number }
  | { kind: 'chat'; thread: number }
  /** the page of "Just talk", `/chats/talk` */
  | { kind: 'talk' }
  | { kind: 'product'; slug: string }
  | { kind: 'document'; id: string }
  /** a plan by its id, or by the address of its page (`name/folder`) */
  | { kind: 'plan'; plan: string }
  | { kind: 'matter'; id: string }

// a change here is an Issue; `/results/changes/` holds the machine's own changes, which have no acts
const CHANGE = /^\/issues\/(\d+)$/
const CHAT = /^\/chats\/(\d+)$/
const PRODUCT = /^\/products\/([^/]+)$/
// `/artifacts/collections/` holds two segments, so it is none
const DOCUMENT = /^\/artifacts\/([^/]+)$/
const PLAN = /^\/products\/([^/]+)\/plans\/([^/]+)$/

/** The matter a link opens: `?item=` on Yours, `?yours=` over another page. */
function matterOf(url: URL): ThingRef | null {
  const id = url.searchParams.get(url.pathname === '/yours' ? 'item' : 'yours')
  return id ? { kind: 'matter', id } : null
}

/** The change, chat, product or document whose own page this path is; a part of its page, a list or another kind is none. */
export function thingAt(pathname: string): ThingRef | null {
  const change = CHANGE.exec(pathname)
  if (change) return { kind: 'change', number: Number(change[1]) }
  const chat = CHAT.exec(pathname)
  if (chat) return { kind: 'chat', thread: Number(chat[1]) }
  if (pathname === '/chats/talk') return { kind: 'talk' }
  const plan = PLAN.exec(pathname)
  if (plan)
    return { kind: 'plan', plan: `${decodeURIComponent(plan[1] as string)}/${decodeURIComponent(plan[2] as string)}` }
  const product = PRODUCT.exec(pathname)
  if (product) return { kind: 'product', slug: decodeURIComponent(product[1] as string) }
  const document = DOCUMENT.exec(pathname)
  if (document) return { kind: 'document', id: decodeURIComponent(document[1] as string) }
  return null
}

const linked = (link: Element | null): ThingRef | null => {
  if (!(link instanceof HTMLAnchorElement) || link.origin !== window.location.origin) return null
  return matterOf(new URL(link.href)) ?? thingAt(link.pathname)
}

/** A row of a list or a table: what is pressed beside its link is the row's thing. */
const ROW = '[data-slot="row-list-row"], tbody tr, [data-thing-row]'
const BELOW = '[data-slot="row-list-below"]'

/**
 * The thing of the link a press landed on, else of the row it landed in; null: there is none, and the browser's own menu
 * stays.
 */
export function thingOfElement(target: EventTarget | null): ThingRef | null {
  // a part with a menu of its own (a bar's count) is not the row's thing
  if (!(target instanceof Element) || target.closest('[data-own-menu]')) return null
  const link = target.closest('a[href]')
  if (link) return linked(link)
  const row = target.closest(ROW)
  if (!row) return null
  // a link that stands below a row's line names itself, not the row
  const links = Array.from(row.querySelectorAll('a[href]')).filter((one) => !one.closest(BELOW))
  return links.map(linked).find((ref) => ref !== null) ?? null
}
