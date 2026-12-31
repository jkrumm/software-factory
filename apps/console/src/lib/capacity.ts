import { type AccountRow, type AccountsView, type ThroughputModel } from '@software-factory/contract'
import { loginAlerts, loginMark } from './accounts.ts'
import { resetWords } from './strip.ts'

// The machines' words and the choice of the series it draws. Every verdict is the server's or the accounts
// package's (a machine's state, a lane's place, a forecast): this file only words them.

/** CPU busy as drawn: the sampler reads a hair over a whole host now and then, and busy is never more than all of it. */
const busyPct = (value: number | null): number | null => (value === null ? null : Math.min(value, 100))

export const pctWords = (value: number | null): string => (value === null ? '–' : `${Math.round(value)} %`)

/** One point of the mini's CPU and memory together, percent. */
export interface MiniPoint {
  at: number
  cpu: number | null
  memory: number | null
}

export function miniSeries(model: ThroughputModel): MiniPoint[] {
  const ram = model.host.now?.ramBytes ?? null
  return model.host.timeline.points.map((p) => ({
    at: Date.parse(p.at),
    cpu: busyPct(p.cpuBusyPct),
    memory: p.memoryUsedBytes === null || ram === null || ram <= 0 ? null : (p.memoryUsedBytes / ram) * 100,
  }))
}

/** When an account will be full: the range the two paces of the package give, or that it will not be before its reset. */
export function fullRange(row: Pick<AccountRow, 'forecast'>, now: Date): { text: string; sub: string | null } {
  const f = row.forecast
  if (!f) return { text: 'No forecast', sub: null }
  const ends = [f.full_at, f.full_at_week].filter((at): at is string => at !== null).toSorted()
  const first = ends[0]
  const last = ends.at(-1)
  if (first === undefined || last === undefined) {
    return { text: 'Not before reset', sub: `ends at ${Math.round(f.weekly_at_reset)} %` }
  }
  if (new Date(first) <= now) return { text: 'At its limit', sub: null }
  const word = (at: string) => resetWords(at, now, 'short', true)
  if (ends.length === 1) return { text: word(first), sub: 'at the faster pace only' }
  return { text: word(first) === word(last) ? word(first) : `${word(first)} to ${word(last)}`, sub: null }
}

/** A failing login or quota of one account in two words, for its row (the detail says the rest); null when all are ok. */
export function loginWarning(view: Pick<AccountsView, 'health' | 'machine'>, id: string, now: Date): string | null {
  const mark = loginMark(loginAlerts(view, id, now))
  return mark === null ? null : `${mark.label.toLowerCase()} warning`
}

/** The mini's host over a window, as its own page draws it: the two charts' points and what it reads now. */
export function miniHost(model: ThroughputModel) {
  const now = model.host.now
  return {
    points: miniSeries(model),
    pressure: model.host.timeline.points,
    cpuNow: busyPct(now?.cpuBusyPct ?? null),
    memoryNow:
      now?.memoryUsedBytes != null && now.ramBytes != null && now.ramBytes > 0
        ? (now.memoryUsedBytes / now.ramBytes) * 100
        : null,
  }
}
