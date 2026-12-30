import { listStateOf } from './flow.ts'
import { CAUSES } from './work-list.ts'
import { workSearchOf } from './work.ts'
import { AT_STATIONS } from './work-url.ts'

type Search = Record<string, unknown>

interface Lead {
  to: string
  search: Search
  hash?: string
}

/**
 * Where an address that is gone leads, for good: messages in the database, letters and bookmarks hold them. The filters
 * stay. A page with a successor is one row here and no route file; `routes/__root.tsx` asks this table before any page
 * opens. An address whose successor needs a read (`/projects/<name>`) keeps its route file.
 */
const MOVED: Readonly<Record<string, string>> = {
  '/needs-you': '/yours',
  '/flow': '/work/flow',
  '/shipped': '/results',
  '/look': '/results',
  '/results/look': '/results',
  '/delivery': '/results/fast',
  '/results/delivery': '/results/fast',
  '/impact': '/results',
  '/results/impact': '/results',
  '/pulse': '/results/fast',
  '/bottleneck': '/limits',
  '/machines': '/limits',
  '/limits/machines': '/limits',
  '/subscriptions': '/limits/subscriptions',
  '/accounts': '/limits/subscriptions',
  '/library': '/documents',
  '/capacity': '/factory',
  '/throughput': '/factory',
  '/kit': '/',
}

/** The pages of one thing that moved with their place: the id stays as the address wrote it. */
/** The table that stood beside Documents: its words stay, and whose documents it showed is a tab now. */
const TABLE = ['/documents/reading', '/reading', '/artifacts']

const MOVED_THINGS = [
  [/^\/changes\/([^/]+)$/, '/results/changes/'],
  [/^\/machines\/([^/]+)$/, '/limits/machines/'],
] as const

/** The filters of the list that stood at `/flow` once: a bookmark with one of them still finds that list. */
/** Pages that are a fold of "How fast" now: the address opens it, with its filters. */
const FOLDED: Readonly<Record<string, string>> = {
  '/changes': 'changes',
  '/results/changes': 'changes',
  '/targets': 'targets',
  '/improve': 'targets',
}

const OLD_FLOW = ['project', 'origin', 'state', 'class', 'q']

/** The new address of an old one; null for an address that is not old. */
export function leadsTo(pathname: string, search: Search): Lead | null {
  const path = pathname.replace(/\/+$/, '')
  if (path === '/chain') return { to: '/work/chain', search }
  if (TABLE.includes(path)) {
    const { who, kind: _kind, project: _project, all: _all, ...rest } = search
    return { to: '/documents', search: { ...rest, ...(who === 'agent' ? { kind: 'agents' } : {}) } }
  }
  if (path === '/queue' || path === '/work/queued') {
    // the Queued room narrowed by `reason`, its own address
    const { reason, all: _all, ...rest } = search
    const cause = (CAUSES as readonly unknown[]).includes(reason) ? { cause: reason } : {}
    return { to: '/work', search: { station: 'can_start,cannot', ...rest, ...cause } }
  }
  if (path === '/at-work' || path === '/work/at-work')
    return { to: '/work', search: { station: AT_STATIONS, ...search } }
  // what closed is no filter of the list any more: it has its tab
  if (path === '/work' && search.station === 'closed') return { to: '/work/ended', search: {} }
  if (path === '/projects') return { to: '/products', search: {} }
  if (path === '/flow' && OLD_FLOW.some((key) => key in search)) {
    const work = workSearchOf({ ...search, state: listStateOf(search.state) })
    return { to: work ? '/work' : '/', search: work ?? {} }
  }
  if (Object.hasOwn(FOLDED, path)) return { to: '/results/fast', search: { ...search, open: FOLDED[path] } }
  if (Object.hasOwn(MOVED, path)) return { to: MOVED[path] as string, search }
  // the view beside a chat of the room that is gone
  const beside = /^(\/chats\/[^/]+)\/bottleneck$/.exec(path)?.[1]
  if (beside !== undefined) return { to: `${beside}/machines`, search }
  for (const [old, base] of MOVED_THINGS) {
    const id = old.exec(path)?.[1]
    if (id !== undefined) return { to: base + id, search }
  }
  return null
}
