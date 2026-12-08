// The Pulse screen's figures and words, as pure functions over the reads (`GET /v1/pulse`, `/v1/flow`, `/v1/machines`,
// `/v1/accounts`, `/v1/flow/trend`). Nothing here fetches or draws.
import {
  type AccountHealthRow,
  type AccountsView,
  type FlowModel,
  type FlowTrendSeries,
  type MachinesModel,
  type PulseModel,
  type PulseState,
  limitInSentence,
} from '@software-factory/contract'
import { createFormat } from 'basalt-ui'
import { busyPct } from './capacity.ts'
import { paceWord } from './pulse.ts'

const format = createFormat({ locale: 'en-GB' })
const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`
const round1 = (value: number): number => Math.round(value * 10) / 10
const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1)

// -- the four states ------------------------------------------------------------------------------------------------------

export const STATE_WORD = {
  running: 'Running',
  waiting: 'Waiting',
  ready: 'Ready',
  held: 'Held',
} as const satisfies Record<PulseState, string>

// -- ages ------------------------------------------------------------------------------------------------------------------

/** How long since, short: "12 d", "5 h", "20 min". */
export function ageShort(since: string, now: number): string {
  const ms = Math.max(0, now - Date.parse(since))
  if (ms >= 2 * 86_400_000) return `${Math.floor(ms / 86_400_000)} d`
  if (ms >= 3_600_000) return `${Math.floor(ms / 3_600_000)} h`
  return `${Math.floor(ms / 60_000)} min`
}

// -- the exceptions -------------------------------------------------------------------------------------------------------

export interface ExceptionCounts {
  stalled: number
  /** projects red in production */
  incidents: number
  holds: number
}

export function exceptionCounts(pulse: Pick<PulseModel, 'exceptions'>): ExceptionCounts {
  const by = { stalled: 0, red: 0, hold: 0 } satisfies Record<PulseModel['exceptions'][number]['kind'], number>
  for (const exception of pulse.exceptions) by[exception.kind] += 1
  return { stalled: by.stalled, incidents: by.red, holds: by.hold }
}

export const EXCEPTION_KINDS = ['stalled', 'incidents', 'holds'] as const satisfies readonly (keyof ExceptionCounts)[]

/** "1 stalled lead", "2 projects red", "1 old hold" */
export const exceptionWords = {
  stalled: (n: number) => plural(n, 'stalled lead'),
  incidents: (n: number) => `${plural(n, 'project')} red`,
  holds: (n: number) => plural(n, 'old hold'),
} as const satisfies Record<keyof ExceptionCounts, (n: number) => string>

// -- the likely limit ------------------------------------------------------------------------------------------------------

/** The ready work the limit holds, as one sentence; with no limit, that none is held. */
function limitSentence(pulse: Pick<PulseModel, 'limit' | 'states'>): string {
  const { limit } = pulse
  if (limit) return `${limit.issues} of ${limit.ready} ready Issues wait on it.`
  const ready = pulse.states.ready.count
  return ready === 0
    ? 'No ready work waits on a resource.'
    : `${plural(ready, 'ready Issue')}, none held by a resource.`
}

// -- the engine card ---------------------------------------------------------------------------------------------------------

/** A login that ends within this many days is marked: the owner has to log it in again by hand. */
const LOGIN_WARN_DAYS = 14

export interface EngineLogin {
  id: string
  /** days left, one decimal; 0 once ended; null where the package gave no date (logged out, expiry unreadable) */
  days: number | null
  ended: boolean
  /** the package grades it warn or fail, or it ends within the warning days */
  soon: boolean
  /** the middle of its row: "ends Sun 29 Nov", "ended Sat 5 Dec" or the package's own words */
  text: string
  /** the end of its row: "6.5 d", "ended" or "login" */
  status: string
  tone: 'neutral' | 'warn' | 'bad'
}

export interface EngineHost {
  name: string
  cpu: number | null
  memory: number | null
  pressure: 'normal' | 'warning' | 'critical' | null
}

export interface EngineWords {
  pace: {
    word: string
    tone: 'good' | 'warn' | 'neutral'
    /** shipped in the last hour */
    hour: number
    /** the median hour of the last 7 days */
    median: number
    /** "3 shipped in the last hour, median hour 7" */
    line: string
  }
  limit: {
    /** "the test line", or "no limit" */
    word: string
    /** the ready Issues it holds; the same sentence with no limit */
    holds: string
  }
  /** the machine that runs the work; null before the machines are read */
  host: EngineHost | null
  /** each login's end, the soonest first; empty before the accounts are read */
  logins: EngineLogin[]
  /** "All logins valid 14 d or more", or the soonest that is not */
  loginNote: string
}

const loginDate = (at: string): string => format.date(new Date(at), 'day', { weekday: 'short' })

/**
 * Each enabled account's login as one line: the one the package grades warn or fail with no date (logged out, expiry
 * unreadable) before any date, else the earliest end over the machines that hold it. Soonest first.
 */
function engineLogins(view: Pick<AccountsView, 'accounts' | 'health'>, now: Date): EngineLogin[] {
  const enabled = new Set(view.accounts.filter((a) => a.enabled).map((a) => a.id))
  const chosen = new Map<string, AccountHealthRow>()
  const needsHim = (row: AccountHealthRow): boolean => row.ends_at === undefined && row.state !== 'ok'
  for (const row of view.health?.rows ?? []) {
    if (row.check !== 'login' || row.id === '-' || !enabled.has(row.id)) continue
    const known = chosen.get(row.id)
    if (known === undefined) chosen.set(row.id, row)
    else if (needsHim(known)) continue
    else if (
      needsHim(row) ||
      (row.ends_at !== undefined && (known.ends_at === undefined || row.ends_at < known.ends_at))
    )
      chosen.set(row.id, row)
  }
  return [...chosen.values()]
    .map((row): EngineLogin => {
      const tone = row.state === 'fail' ? 'bad' : 'warn'
      if (row.ends_at === undefined)
        return {
          id: row.id,
          days: null,
          ended: false,
          soon: row.state !== 'ok',
          text: capital(row.detail || 'no end date read'),
          status: 'login',
          tone: row.state === 'ok' ? 'neutral' : tone,
        }
      const left = (new Date(row.ends_at).getTime() - now.getTime()) / 86_400_000
      const ended = left <= 0
      const days = ended ? 0 : round1(left)
      const soon = ended || left < LOGIN_WARN_DAYS || row.state !== 'ok'
      return {
        id: row.id,
        days,
        ended,
        soon,
        text: `${ended ? 'ended' : 'ends'} ${loginDate(row.ends_at)}`,
        status: ended ? 'ended' : `${days} d`,
        tone: ended || row.state === 'fail' ? 'bad' : soon ? 'warn' : 'neutral',
      }
    })
    .sort((a, b) => (a.days ?? -1) - (b.days ?? -1) || a.id.localeCompare(b.id))
}

/** The machine that runs the work: the factory host, else the first one read. */
function engineHost(view: Pick<MachinesModel, 'machines'>): EngineHost | null {
  const machine = view.machines.find((m) => m.role === 'factory') ?? view.machines[0]
  if (!machine) return null
  return {
    name: machine.name,
    cpu: busyPct(machine.usage.cpuBusyPct),
    memory: machine.usage.memoryUsedPct,
    pressure: machine.usage.memoryPressure,
  }
}

/** What the engine card says: the pace against the median hour, the limit, the host's CPU and memory, the logins' ends. */
export function engineLine(input: {
  pulse: Pick<PulseModel, 'flow' | 'limit' | 'states'>
  machines?: Pick<MachinesModel, 'machines'> | undefined
  accounts?: Pick<AccountsView, 'accounts' | 'health'> | undefined
  now: Date
}): EngineWords {
  const { pulse, now } = input
  const { flow } = pulse
  const word = paceWord(flow)
  const tone = flow.pace === 'idle' ? 'warn' : flow.pace === 'under' ? 'neutral' : 'good'
  const median = round1(flow.medianHour)
  const pace = {
    word,
    tone,
    hour: flow.shippedLastHour,
    median,
    line: `${flow.shippedLastHour} shipped in the last hour, median ${median} an hour`,
  } as const
  const limit = {
    word: pulse.limit ? pulse.limit.reasons.map(limitInSentence).join(' and ') : 'no limit',
    holds: limitSentence(pulse),
  }
  const logins = input.accounts ? engineLogins(input.accounts, now) : []
  const soonest = logins[0]
  const loginNote = !input.accounts
    ? 'Logins not read'
    : !soonest
      ? 'No login reading'
      : soonest.days === null
        ? `Login of ${soonest.id}: ${soonest.text.toLowerCase()}`
        : soonest.ended
          ? `Login of ${soonest.id} ended`
          : soonest.soon
            ? `Login of ${soonest.id} ends in ${soonest.days} d`
            : `All logins valid ${LOGIN_WARN_DAYS} d or more`
  return {
    pace,
    limit,
    host: input.machines ? engineHost(input.machines) : null,
    logins,
    loginNote,
  }
}

// -- the time chart ---------------------------------------------------------------------------------------------------------

export const CHART_SERIES = ['shipped', 'running', 'waiting', 'notStarted'] as const
export type ChartSeries = (typeof CHART_SERIES)[number]
export const CHART_WINDOWS = ['24h', '7d', '30d'] as const
export type ChartWindow = (typeof CHART_WINDOWS)[number]

export const SERIES_WORD = {
  shipped: 'Shipped',
  running: 'Running',
  waiting: 'Waiting',
  notStarted: 'Not started',
} as const satisfies Record<ChartSeries, string>

export const WINDOW_WORD = { '24h': '24 h', '7d': '7 d', '30d': '30 d' } as const satisfies Record<ChartWindow, string>

export interface CountPoint {
  at: number
  peak: number
  avg: number
}

/** The peak and the average per bucket of one count. */
export const countPoints = (series: FlowTrendSeries, key: Exclude<ChartSeries, 'shipped'>): CountPoint[] =>
  series.buckets.map((b) => {
    // the Pulse's Running holds the watch too: the trend's `running` is the leads in a turn alone
    const point = b[key === 'running' ? 'withLead' : key]
    return { at: Date.parse(b.at), peak: point.peak, avg: point.avg }
  })

export interface ShippedPoint {
  at: number
  shipped: number
}

const HOUR_MS = 3_600_000

/** Closed done or healed per hour (24 h, 7 d) or per day (30 d), from the flow read's rolling windows ending at its `at`. */
export function shippedPoints(flow: Pick<FlowModel, 'trend' | 'at'>, window: ChartWindow): ShippedPoint[] {
  const size = window === '30d' ? 24 * HOUR_MS : HOUR_MS
  const values =
    window === '30d'
      ? flow.trend.shippedDaily30
      : window === '24h'
        ? flow.trend.shippedHourly.slice(-24)
        : flow.trend.shippedHourly
  const end = Date.parse(flow.at)
  return values.map((shipped, i) => ({ at: end - (values.length - i) * size, shipped }))
}
