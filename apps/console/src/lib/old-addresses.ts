import { listStateOf } from './flow.ts'
import { MOVED_SAID_UNTIL } from './moved.ts'
import { CAUSES } from './work-list.ts'
import { workSearchOf } from './work.ts'
import { AT_STATIONS } from './work-url.ts'

type Search = Record<string, unknown>

interface Lead {
  to: string
  search: Search
  hash?: string
  /** one line saying what moved, while the move is new (`MOVED_SAID_UNTIL`) */
  moved?: string
}

/** The tabs Chain and Figures went on 31 December 2026: for a week their addresses say where the parts are. */

const FIGURES_MOVED = 'Figures is gone: machines are now under Limits, the team on Flow, upkeep on a product’s Setup.'
const PROJECTS_MOVED = 'Figures is gone: projects are now under Products.'
const CHAIN_MOVED = 'Chain is gone: a change’s page says what it waits on, and Work lists changes that wait for a date.'

/** The addresses of the two tabs, the older ones that led to them too. The machines' window has no control any more. */
const TABS: Readonly<Record<string, { to: string; moved: string }>> = {
  '/factory': { to: '/limits', moved: FIGURES_MOVED },
  '/capacity': { to: '/limits', moved: FIGURES_MOVED },
  '/throughput': { to: '/limits', moved: FIGURES_MOVED },
  '/work/chain': { to: '/work', moved: CHAIN_MOVED },
  '/chain': { to: '/work', moved: CHAIN_MOVED },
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
export function leadsTo(pathname: string, search: Search, hash = '', now = Date.now()): Lead | null {
  const path = pathname.replace(/\/+$/, '')
  // the projects that stood on Figures are the products
  if (path === '/factory' && hash === 'projects')
    return { to: '/products', search: {}, ...(now < MOVED_SAID_UNTIL ? { moved: PROJECTS_MOVED } : {}) }
  const tab = Object.hasOwn(TABS, path) ? TABS[path] : undefined
  if (tab) {
    const { hours: _hours, series: _series, ...rest } = search
    return { to: tab.to, search: rest, ...(now < MOVED_SAID_UNTIL ? { moved: tab.moved } : {}) }
  }
  // the drawing was a shape of the list once: its filters stay
  if (path === '/work' && search.as === 'chain') {
    const { as: _as, ...rest } = search
    return { to: '/work', search: rest, ...(now < MOVED_SAID_UNTIL ? { moved: CHAIN_MOVED } : {}) }
  }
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
