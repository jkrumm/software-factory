import { CHANGE_WORDS, SHIPPED_FILTERS, STATE_LABELS } from '@software-factory/contract'
import { ONLY, ORDERS } from './products-table.ts'
import { RESULT_WINDOWS } from './shipped.ts'
import { z } from 'zod'
import { defineControls, field } from 'basalt-ui/router'
import { ARTIFACT_KINDS } from './artifacts.ts'
import { TAB_ADDRESSES } from './talk.ts'
import { CHATS_TABS } from './chats-page.ts'
import { WENT_BY, WENT_BY_LABELS } from './impact.ts'
import { listStateOf } from './flow.ts'
import { READING_TABS } from './reading-list.ts'
import { PERIOD_LABELS, SPEND_PERIODS } from './week-spend.ts'
import { CHART_SERIES, CHART_WINDOWS, SERIES_WORD, WINDOW_WORD } from './pulse-page.ts'
import { DEFAULT_WINDOW, WINDOW_DAYS, type WindowDays } from './improve.ts'
import { DEFAULT_THROUGHPUT_WINDOW, THROUGHPUT_WINDOWS, type ThroughputWindow, windowName } from './throughput.ts'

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
const OVERVIEW_WINDOWS = ['24h', '7d', '14d'] as const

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
    /** the first bucket of the band's stretch whose proof is open */
    stretch: field.string('', { history: 'push' }),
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
    order: field
      .enum(ORDERS, 'moves')
      .labels({ moves: 'What moves', shipped: 'Shipped', queued: STATE_LABELS.queued, name: 'Name' }),
  },
})

/** The Machines room: the hour that is kept (its start, `2026-12-26T09:00Z`; empty: none), carried to the other rooms. */
export const machinesFilters = defineControls({
  id: 'machines',
  scope: 'page',
  fields: {
    at: field.string('', { history: 'push' }),
    /** the Overview's stretch, carried through the room and back */
    from: field.string(''),
    to: field.string(''),
  },
})

/** The hour the room behind the limit is about, UTC (`2026-12-25T13`); empty: this minute. */
export const bottleneckFilters = defineControls({
  id: 'bottleneck',
  scope: 'page',
  fields: { at: field.string('', { history: 'push' }) },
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

export const readingFilters = defineControls({
  id: 'reading',
  scope: 'page',
  fields: {
    kind: field.enum(['', ...ARTIFACT_KINDS], ''),
    project: field.string(''),
    all: field.boolean(false),
    /** the tab: `for-you` is what is addressed to the owner, `agent` what the agents filed besides */
    // not `tab`: the Issue page's own `?tab=` would ride along onto an artifact opened from it
    who: field.enum(READING_TABS, 'for-you').labels({ 'for-you': 'For you', agent: 'Agent output' }),
    /** the words the title holds */
    q: field.string(''),
  },
  // the filters stay while the reader steps from one document to the next
  retain: ['kind', 'project', 'all', 'who', 'q'],
})

/** The window tabs are words (`30d`) so the address stays readable; the old numbers (`?days=30`, `?hours=168`) still open. */
const daysWord = (days: WindowDays) => `${days}d` as const
const hoursWord = (hours: ThroughputWindow) => (hours === 24 ? ('24h' as const) : (`${hours / 24}d` as const))

type DaysWord = ReturnType<typeof daysWord>
const DAYS_WORDS = WINDOW_DAYS.map(daysWord)
const HOURS_WORDS = THROUGHPUT_WINDOWS.map(hoursWord)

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

/** The Subscriptions page's one address field: the account whose detail is open; empty: none. */
export const subscriptionFilters = defineControls({
  id: 'subscriptions',
  scope: 'page',
  fields: {
    account: field.string(''),
    /** the Overview's stretch, carried through the room and back */
    from: field.string(''),
    to: field.string(''),
    weeks: field.enum(SPEND_PERIODS, 'week').labels(PERIOD_LABELS),
  },
})

/**
 * The Figures page's filters: the machines' window
 * (`hours`) and the queue-over-time chart's series. The old Capacity and Targets
 * addresses redirect here with theirs.
 */
export const factoryFilters = defineControls({
  id: 'factory',
  scope: 'page',
  fields: {
    hours: field
      .enum(HOURS_WORDS, hoursWord(DEFAULT_THROUGHPUT_WINDOW), {
        aliases: Object.fromEntries(THROUGHPUT_WINDOWS.map((hours) => [String(hours), hoursWord(hours)])),
      })
      .labels(Object.fromEntries(THROUGHPUT_WINDOWS.map((hours) => [hoursWord(hours), windowName(hours)]))),
    /** what the queue-over-time chart draws */
    series: field.enum(CHART_SERIES, 'shipped').labels(SERIES_WORD),
  },
  // over how long: the chart card's own choice (`w.trend.window`)
  widgets: { trend: { window: field.enum(CHART_WINDOWS, '7d').labels(WINDOW_WORD) } },
})

export const daysOf = (word: string): WindowDays =>
  WINDOW_DAYS.find((days) => daysWord(days) === word) ?? DEFAULT_WINDOW
export const windowOfDays = (days: WindowDays): DaysWord => daysWord(days)
export const hoursOf = (word: string): ThroughputWindow =>
  THROUGHPUT_WINDOWS.find((hours) => hoursWord(hours) === word) ?? DEFAULT_THROUGHPUT_WINDOW
export const windowOfHours = (hours: ThroughputWindow) => hoursWord(hours)
