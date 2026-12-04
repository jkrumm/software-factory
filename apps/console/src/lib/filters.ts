import { NEED_KINDS, PULSE_STATES } from '@software-factory/contract'
import { z } from 'zod'
import { defineControls, field } from 'basalt-ui/router'
import { ARTIFACT_KINDS } from './artifacts.ts'
import { CHART_SERIES, CHART_WINDOWS, SERIES_WORD, WINDOW_WORD } from './pulse-page.ts'
import { DEFAULT_WINDOW, WINDOW_DAYS, type WindowDays } from './improve.ts'
import { DEFAULT_THROUGHPUT_WINDOW, THROUGHPUT_WINDOWS, type ThroughputWindow, windowName } from './throughput.ts'
import { listStateOf } from './flow.ts'

/**
 * The filters of each screen, as URL fields: the page bar draws them and the address keeps them, so a filtered view is
 * linkable (`/?project=argo`, `/needs-you?kind=review`). An empty string is "All".
 */
export const pulseFilters = defineControls({
  id: 'pulse',
  scope: 'page',
  fields: {
    project: field.string(''),
    origin: field.string(''),
    /** what the Pulse's time chart draws */
    series: field.enum(CHART_SERIES, 'shipped').labels(SERIES_WORD),
    /** the Pulse state whose Issues are listed; empty: none */
    show: field.enum(['', ...PULSE_STATES], ''),
  },
  // over how long: the chart card's own choice (`w.trend.window`)
  widgets: { trend: { window: field.enum(CHART_WINDOWS, '7d').labels(WINDOW_WORD) } },
})

/**
 * The `/` address: its filters, and a `state` read through `listStateOf`, so a `state` that names no list is dropped and
 * the valid filters beside it stay.
 */
export const pulseSearch = pulseFilters.extend(
  z.object({
    state: z
      .unknown()
      .transform((value) => listStateOf(value))
      .optional(),
  }),
)

export const needsFilters = defineControls({
  id: 'needs',
  scope: 'page',
  fields: {
    kind: field.enum(['', ...NEED_KINDS], ''),
    project: field.string(''),
    item: field.string('', { history: 'push' }),
  },
})

export const chainFilters = defineControls({ id: 'chain', scope: 'page', fields: { project: field.string('') } })

export const readingFilters = defineControls({
  id: 'reading',
  scope: 'page',
  fields: { kind: field.enum(['', ...ARTIFACT_KINDS], ''), project: field.string(''), all: field.boolean(false) },
  // the filters stay while the reader steps from one document to the next
  retain: ['kind', 'project', 'all'],
})

/** The window tabs are words (`30d`) so the address stays readable; the old numbers (`?days=30`, `?hours=168`) still open. */
const daysWord = (days: WindowDays) => `${days}d` as const
const hoursWord = (hours: ThroughputWindow) => (hours === 24 ? ('24h' as const) : (`${hours / 24}d` as const))

type DaysWord = ReturnType<typeof daysWord>
const DAYS_WORDS = WINDOW_DAYS.map(daysWord)
const HOURS_WORDS = THROUGHPUT_WINDOWS.map(hoursWord)

export const targetsFilters = defineControls({
  id: 'targets',
  scope: 'page',
  fields: {
    days: field
      .enum(DAYS_WORDS, daysWord(DEFAULT_WINDOW), {
        aliases: Object.fromEntries(WINDOW_DAYS.map((days) => [String(days), daysWord(days)])),
      })
      .labels(Object.fromEntries(WINDOW_DAYS.map((days) => [daysWord(days), `${days} days`]))),
  },
})

export const capacityFilters = defineControls({
  id: 'capacity',
  scope: 'page',
  fields: {
    /** the lane whose order the subscriptions show; leads start in `bulk` */
    lane: field.string('bulk'),
    /** the account whose detail is open; empty: none */
    account: field.string(''),
    hours: field
      .enum(HOURS_WORDS, hoursWord(DEFAULT_THROUGHPUT_WINDOW), {
        aliases: Object.fromEntries(THROUGHPUT_WINDOWS.map((hours) => [String(hours), hoursWord(hours)])),
      })
      .labels(Object.fromEntries(THROUGHPUT_WINDOWS.map((hours) => [hoursWord(hours), windowName(hours)]))),
  },
})

export const daysOf = (word: string): WindowDays =>
  WINDOW_DAYS.find((days) => daysWord(days) === word) ?? DEFAULT_WINDOW
export const windowOfDays = (days: WindowDays): DaysWord => daysWord(days)
export const hoursOf = (word: string): ThroughputWindow =>
  THROUGHPUT_WINDOWS.find((hours) => hoursWord(hours) === word) ?? DEFAULT_THROUGHPUT_WINDOW
export const windowOfHours = (hours: ThroughputWindow) => hoursWord(hours)
