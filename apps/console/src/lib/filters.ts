import { CHANGE_WORDS, SHIPPED_FILTERS, STATE_LABELS } from '@software-factory/contract'
import { ONLY, ORDERS } from './products-table.ts'
import { RESULT_WINDOWS } from './shipped.ts'
import { z } from 'zod'
import { defineControls, field } from 'basalt-ui/router'
import { TAB_ADDRESSES } from './talk.ts'
import { CHATS_TABS } from './chats-page.ts'
import { WENT_BY, WENT_BY_LABELS } from './impact.ts'
import { listStateOf } from './flow.ts'
import { DOCUMENT_KINDS } from './library.ts'
import { PERIOD_LABELS, SPEND_PERIODS } from './week-spend.ts'
import { DEFAULT_WINDOW, WINDOW_DAYS, type WindowDays } from './improve.ts'

/** What stands beside the talk of a chat: the tab, the plan of the Plan tab (empty: the default) and the tabs whose talk is folded. */
export const talkControls = defineControls({
  id: 'talk',
  scope: 'page',
  fields: {
    tab: field.enum(TAB_ADDRESSES, 'talk', { history: 'push' }),
    /** the Work side as a list or in the order of the plan's steps */
    order: field.enum(['list', 'order'], 'list', { history: 'push' }),
    plan: field.string('', { history: 'push' }),
    /** the message to go to, set by a link (a search hit) and dropped once the chat stands there */
    at: field.string(''),
    // the Result tab: the Issue it shows, and whether that stands over the whole window
    issue: field.string('', { history: 'push' }),
    /** the message whose points the Result tab shows */
    points: field.string('', { history: 'push' }),
    full: field.enum(['no', 'yes'], 'no', { history: 'push' }),
    /** the document open in the Documents tab (empty: the list), and the revision he chose of it */
    doc: field.string('', { history: 'push' }),
    rev: field.string('', { history: 'push' }),
    fold: field.openMulti([], { history: 'push' }),
    /** a room is beside the chat and one of the chat's own tabs stands over it */
    behind: field.enum(['no', 'yes'], 'no', { history: 'push' }),
  },
})

/** The delivery page's windows; the read takes a longer one. */
const PAGE_WAY_WINDOWS = ['24h', '7d'] as const

/** The windows the Overview's tool row offers; 30 days is in Results. */
export const OVERVIEW_WINDOWS = ['24h', '7d', '14d'] as const

/** The Ended page's: `?outcome=dropped&product=argo&q=cache`. */
export const endedFilters = defineControls({
  id: 'ended',
  scope: 'page',
  fields: {
    outcome: field.enum(['', 'shipped', 'dropped'], '').labels({ '': 'All', shipped: 'Shipped', dropped: 'Dropped' }),
    product: field.string(''),
    q: field.string(''),
    /** the days that stand open, `YYYY-MM-DD` */
    open: field.openMulti([], { history: 'push' }),
  },
})

/** The filters of each screen, as URL fields: the page bar draws them and the address keeps them, so a filtered view is
 * linkable (`/?window=7d`). An empty string is "All". */
/** The Overview's window, and the bucket of the clock that is kept open (its start, `2026-12-26T09:00Z`; empty: none). */
export const overviewFilters = defineControls({
  id: 'overview',
  scope: 'page',
  fields: {
    window: field.enum(OVERVIEW_WINDOWS, '24h').labels({ '24h': 'Day', '7d': '7 days', '14d': '14 days' }),
    at: field.string('', { history: 'push' }),
    /** the stretch of hours dragged over the clock, two instants; empty: none (`components/overview/hours.ts`) */
    from: field.string('', { history: 'push' }),
    to: field.string('', { history: 'push' }),
    /** the change to the machine whose panel is open, `act-<n>` or `loop-<n>` */
    change: field.string('', { history: 'push' }),
    /** the undertaking of "The week" whose panel is open; not `plan`, which is the chat's own beside this room */
    week: field.string('', { history: 'push' }),
  },
})

/** The table of all products: what is typed, which rows and in what order. */
export const productsFilters = defineControls({
  id: 'products',
  scope: 'page',
  fields: {
    q: field.string(''),
    only: field.enum(ONLY, '').labels({ '': 'All', atWork: STATE_LABELS.atWork, yours: 'Yours' }),
    order: field.enum(ORDERS, 'moves').labels({ moves: 'What moves', name: 'A to Z' }),
  },
})

/**
 * Limits: the hour whose panel is open (its start, `2026-12-26T09:00Z`; `now`: this minute; empty: none). The page of one
 * place keeps the hour in the same field.
 */
export const machinesFilters = defineControls({
  id: 'machines',
  scope: 'page',
  fields: {
    at: field.string('', { history: 'push' }),
    /** Limits' CI panel: `*` the table of products, a repo that product's jobs, `''` closed */
    ci: field.string('', { history: 'push' }),
    /** the Overview's stretch, carried through the room and back */
    from: field.string(''),
    to: field.string(''),
  },
})

/**
 * "What came out": a window, or a stretch of the Overview's clock (`from`, `to`, which then stand over the window), one
 * product, one group of who sees it (or the dropped changes) and words of a title. An empty string is "All".
 */
export const shippedFilters = defineControls({
  id: 'shipped',
  scope: 'page',
  fields: {
    window: field
      .enum(RESULT_WINDOWS, '24h')
      .labels({ '24h': 'Day', '7d': '7 days', '14d': '14 days', '30d': '30 days' }),
    from: field.string('', { history: 'push' }),
    to: field.string('', { history: 'push' }),
    product: field.string(''),
    seenBy: field.enum(['', ...SHIPPED_FILTERS, 'dropped'], '', { history: 'push' }),
    q: field.string(''),
    /** how "Where the work went" is stacked */
    by: field.enum(WENT_BY, 'product').labels(WENT_BY_LABELS),
  },
})

/**
 * The `/` address: the old list params (`show`, `state`, `project`, `origin`) kept for
 * `workSearchOf` to turn into a Work address; a `state` that names no list is dropped and the valid ones beside it stay.
 */
export const overviewSearch = overviewFilters.extend(
  z.object({
    show: z.unknown().optional(),
    state: z
      .unknown()
      .transform((value) => listStateOf(value))
      .optional(),
    project: z.unknown().optional(),
    origin: z.unknown().optional(),
  }),
)

/** Yours has no filter: its one field is the open matter, the deep link `/yours?item=<id>`, one step of history. */
export const yoursControls = defineControls({
  id: 'yours',
  scope: 'page',
  fields: { item: field.string('', { history: 'push' }) },
})

export const libraryFilters = defineControls({
  id: 'library',
  scope: 'page',
  fields: {
    product: field.string('', { history: 'push' }),
    kind: field
      .enum(DOCUMENT_KINDS, 'all', { history: 'push' })
      .labels({ all: 'All', plans: 'Plans', pictures: 'Pictures', agents: 'By agents' }),
    q: field.string(''),
  },
})

/** All chats: the tab, the product and the words, so a filtered view is an address (`/chats?show=ended&product=Argo`). */
export const chatsFilters = defineControls({
  id: 'chats',
  scope: 'page',
  fields: {
    show: field.enum(CHATS_TABS, 'all', { history: 'push' }).labels({ all: 'All', open: 'Open', ended: 'Ended' }),
    product: field.string('', { history: 'push' }),
    q: field.string(''),
  },
})

/** Beside the list's fields: `for`, the product he came from, and `new`, he came to write. */
export const chatsSearch = chatsFilters.extend(z.object({ for: z.string().optional(), new: z.boolean().optional() }))

/** The window tabs are words (`30d`) so the address stays readable; the old numbers (`?days=30`, `?hours=168`) still open. */
const daysWord = (days: WindowDays) => `${days}d` as const

type DaysWord = ReturnType<typeof daysWord>
const DAYS_WORDS = WINDOW_DAYS.map(daysWord)

/** The Flow room narrows nothing: its fields are the count whose list is open and the standing agent that is. */
export const flowFilters = defineControls({
  id: 'flow',
  scope: 'page',
  fields: {
    list: field.string('', { history: 'push' }),
    agent: field.string('', { history: 'push' }),
    /** the Overview's stretch, carried through the room and back */
    from: field.string(''),
    to: field.string(''),
  },
})

/** The folds under "How fast", one open at a time; empty: none. */
const FAST_FOLDS = ['', 'targets', 'changes', 'wasted', 'plans'] as const
export type FastFold = (typeof FAST_FOLDS)[number]

/**
 * "How fast": its window, the fold that is open and what the folds are narrowed to (the targets' days, the changes'
 * verdict and limit, the product whose pairs are open).
 */
export const fastFilters = defineControls({
  id: 'fast',
  scope: 'page',
  retain: ['window', 'open', 'days'],
  fields: {
    window: field.enum(PAGE_WAY_WINDOWS, '24h').labels({ '24h': 'Day', '7d': '7 days' }),
    open: field.enum(FAST_FOLDS, '', { history: 'push' }),
    days: field
      .enum(DAYS_WORDS, daysWord(DEFAULT_WINDOW), {
        aliases: Object.fromEntries(WINDOW_DAYS.map((days) => [String(days), daysWord(days)])),
      })
      .labels(Object.fromEntries(WINDOW_DAYS.map((days) => [daysWord(days), `${days} days`]))),
    verdict: field.enum(['', ...CHANGE_WORDS], ''),
    limit: field.string(''),
    pairs: field.string('', { history: 'push' }),
    /** how many of the changes are listed */
    shown: field.number({ fallback: 40, int: true }),
  },
})

/** The Subscriptions page's address fields. */
export const subscriptionFilters = defineControls({
  id: 'subscriptions',
  scope: 'page',
  fields: {
    account: field.string(''),
    /** the chart's lines, by account id and `all`; empty: all together alone */
    lines: field.openMulti([], { remember: true }),
    /** the Overview's stretch, carried through the room and back */
    from: field.string(''),
    to: field.string(''),
    weeks: field.enum(SPEND_PERIODS, 'week').labels(PERIOD_LABELS),
  },
})

export const daysOf = (word: string): WindowDays =>
  WINDOW_DAYS.find((days) => daysWord(days) === word) ?? DEFAULT_WINDOW
export const windowOfDays = (days: WindowDays): DaysWord => daysWord(days)
