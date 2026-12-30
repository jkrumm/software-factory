import {
  fastFilters,
  flowFilters,
  machinesFilters,
  overviewFilters,
  shippedFilters,
  subscriptionFilters,
  talkControls,
} from './filters.ts'
import { chatOfPath } from './iris.ts'
import { workListControls } from './work-list-table.ts'
import { type Room, ROOMS } from './rooms.ts'

/**
 * A room beside a chat is a child route of the chat (`/chats/<id>/<room>`), so the room's own URL fields, and the panels
 * and filters that write them, work there as on its page. A room joins with a row here and its route file.
 */
export const BESIDE = {
  overview: { to: '/chats/$id/overview', fields: overviewFilters },
  subscriptions: { to: '/chats/$id/subscriptions', fields: subscriptionFilters },
  queue: { to: '/chats/$id/queue', fields: workListControls },
  flow: { to: '/chats/$id/flow', fields: flowFilters },
  machines: { to: '/chats/$id/machines', fields: machinesFilters },
  delivery: { to: '/chats/$id/delivery', fields: fastFilters },
  impact: { to: '/chats/$id/impact', fields: shippedFilters },
} as const satisfies Record<Room['id'], { to: `/chats/$id/${Room['id']}`; fields: { keys: readonly string[] } }>

/** A page of a room: the room, and under Machines the place it is at. */
export type RoomPage = { room: Room; place?: string | undefined }

/**
 * The page of a room an address is at, alone (`/limits/machines/<place>`) or beside a chat (`/chats/<id>/machines/<place>`):
 * with `besideAddress` and `aloneAddress` the one mapping between the two.
 */
export function pageAt(pathname: string): RoomPage | null {
  const beside = /^\/chats\/[^/]+(\/.+)$/.exec(pathname)?.[1]
  const path = (beside ?? pathname).replace(/\/+$/, '') || '/'
  for (const room of ROOMS) {
    const base = beside === undefined ? room.to : `/${room.id}`
    if (path === base) return { room, place: undefined }
    // a place stands under `machines`, though the room of the machines is at its place's own address
    const under = beside === undefined ? '/limits/machines' : base
    const place = room.id === 'machines' && path.startsWith(`${under}/`) ? path.slice(under.length + 1) : ''
    if (place !== '' && !place.includes('/')) return { room, place: decodeURIComponent(place) }
  }
  return null
}

export const besideAddress = (chat: string, { room, place }: RoomPage) =>
  place === undefined
    ? { to: BESIDE[room.id].to, params: { id: chat } }
    : { to: '/chats/$id/machines/$place' as const, params: { id: chat, place } }

export const aloneAddress = ({ room, place }: RoomPage) =>
  place === undefined ? { to: room.to } : { to: '/limits/machines/$place' as const, params: { place } }

/** The room an address has beside its chat. */
export const besideRoom = (pathname: string): Room | null =>
  pathname.startsWith('/chats/') ? (pageAt(pathname)?.room ?? null) : null

type Search = Record<string, unknown>

const only = (search: Search, keys: readonly string[]): Search =>
  Object.fromEntries(Object.entries(search).filter(([key]) => keys.includes(key)))

/** What of an address is the room's: its hour and its filters. */
export const roomSearch = (search: Search, room: Room): Search => only(search, BESIDE[room.id].fields.keys)

/**
 * What of an address is the chat's, carried as a room comes or goes: not `at`, the one key a room reads too, where it
 * is its hour and no message of the chat.
 */
export const chatSearch = (search: Search): Search =>
  only(
    search,
    talkControls.keys.filter((key) => key !== 'at' && key !== 'behind'),
  )

/**
 * The page a chip leads back to instead of the address it was made at: the room alone, when it was made beside a chat
 * and goes into another box. Null: the address is kept. `standing` is the number of the chat at `/chats/talk`.
 */
export function chipPage(pathname: string, box: number | 'new', standing: number | null): RoomPage | null {
  return besideRoom(pathname) && chatOfPath(pathname, standing) !== box ? pageAt(pathname) : null
}
