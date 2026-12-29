import { listStateOf } from './flow.ts'
import { workSearchOf } from './work.ts'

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
  '/queue': '/work/queued',
  '/at-work': '/work/at-work',
  '/flow': '/work/flow',
  '/shipped': '/results',
  '/look': '/results/look',
  '/delivery': '/results/delivery',
  '/impact': '/results/impact',
  '/changes': '/results/changes',
  '/bottleneck': '/limits',
  '/machines': '/limits/machines',
  '/subscriptions': '/limits/subscriptions',
  '/accounts': '/limits/subscriptions',
  '/library': '/documents',
  '/reading': '/documents/reading',
  '/artifacts': '/documents/reading',
  '/capacity': '/factory',
  '/throughput': '/factory',
  '/targets': '/factory',
  '/improve': '/factory',
  '/kit': '/',
}

/** The pages of one thing that moved with their place: the id stays as the address wrote it. */
const MOVED_THINGS = [
  [/^\/changes\/([^/]+)$/, '/results/changes/'],
  [/^\/machines\/([^/]+)$/, '/limits/machines/'],
] as const

/** The filters of the list that stood at `/flow` once: a bookmark with one of them still finds that list. */
const OLD_FLOW = ['project', 'origin', 'state', 'class', 'q']

/** The new address of an old one; null for an address that is not old. */
export function leadsTo(pathname: string, search: Search): Lead | null {
  const path = pathname.replace(/\/+$/, '')
  if (path === '/chain') return { to: '/work', search: { ...search, as: 'chain' } }
  if (path === '/projects') return { to: '/factory', search: {}, hash: 'projects' }
  if (path === '/flow' && OLD_FLOW.some((key) => key in search)) {
    const work = workSearchOf({ ...search, state: listStateOf(search.state) })
    return { to: work ? '/work' : '/', search: work ?? {} }
  }
  if (Object.hasOwn(MOVED, path)) return { to: MOVED[path] as string, search }
  for (const [old, base] of MOVED_THINGS) {
    const id = old.exec(path)?.[1]
    if (id !== undefined) return { to: base + id, search }
  }
  return null
}
