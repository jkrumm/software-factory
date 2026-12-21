import { NEED_KINDS } from '@software-factory/contract'
import { z } from 'zod'
import { defineControls, field } from 'basalt-ui/router'
import { ARTIFACT_KINDS } from './artifacts.ts'
import { listStateOf } from './flow.ts'
import { READING_TABS } from './reading-list.ts'
import { CHART_SERIES, CHART_WINDOWS, SERIES_WORD, WINDOW_WORD } from './pulse-page.ts'
import { DEFAULT_WINDOW, WINDOW_DAYS, type WindowDays } from './improve.ts'
import { DEFAULT_THROUGHPUT_WINDOW, THROUGHPUT_WINDOWS, type ThroughputWindow, windowName } from './throughput.ts'

/**
 * The filters of each screen, as URL fields: the page bar draws them and the address keeps them, so a filtered view is
 * linkable (`/needs-you?kind=review`). An empty string is "All". The Pulse has no list of open Issues; its one control is the view of its first card.
 */
export const pulseFilters = defineControls({
  id: 'pulse',
  scope: 'page',
  fields: {},
  // the first card's own choice (`w.building.view`): one line per plan, or the same plans on the time axis; not `as`, which Work's legacy redirect reads
  widgets: {
    building: {
      view: field.enum(['plans', 'timeline'], 'plans').labels({ plans: 'Plans', timeline: 'Timeline' }),
      // the plans a lead still builds, or every open plan: the proving and paused ones are done building and wait on a date or on him
      show: field.enum(['building', 'all'], 'building').labels({ building: 'Building', all: 'All' }),
    },
    activity: { window: field.enum(['24h', '7d', '30d'], '7d').labels({ '24h': '24 h', '7d': '7 d', '30d': '30 d' }) },
  },
})

/**
 * The `/` address: the old list params (`show`, `state`, `project`, `origin`) kept for
 * `workSearchOf` to turn into a Work address; a `state` that names no list is dropped and the valid ones beside it stay.
 */
export const pulseSearch = pulseFilters.extend(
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

export const needsFilters = defineControls({
  id: 'needs',
  scope: 'page',
  fields: {
    kind: field.enum(['', ...NEED_KINDS], ''),
    project: field.string(''),
    item: field.string('', { history: 'push' }),
    /** `desk`: Back at desk, the open Errands grouped by what the hands must do; empty: what is yours */
    mode: field.enum(['', 'desk'], ''),
  },
})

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

/**
 * The Factory page's filters: the lane the accounts show, the account whose detail is open, the machines' window
 * (`hours`), the targets' window (`days`) and the queue-over-time chart's series. The old Capacity and Targets
 * addresses redirect here with theirs.
 */
export const factoryFilters = defineControls({
  id: 'factory',
  scope: 'page',
  fields: {
    /** the lane whose order the accounts show; leads start in `bulk` */
    lane: field.string('bulk'),
    /** the account whose detail is open; empty: none */
    account: field.string(''),
    hours: field
      .enum(HOURS_WORDS, hoursWord(DEFAULT_THROUGHPUT_WINDOW), {
        aliases: Object.fromEntries(THROUGHPUT_WINDOWS.map((hours) => [String(hours), hoursWord(hours)])),
      })
      .labels(Object.fromEntries(THROUGHPUT_WINDOWS.map((hours) => [hoursWord(hours), windowName(hours)]))),
    days: field
      .enum(DAYS_WORDS, daysWord(DEFAULT_WINDOW), {
        aliases: Object.fromEntries(WINDOW_DAYS.map((days) => [String(days), daysWord(days)])),
      })
      .labels(Object.fromEntries(WINDOW_DAYS.map((days) => [daysWord(days), `${days} days`]))),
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
