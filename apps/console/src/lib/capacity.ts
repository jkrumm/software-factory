import type { AccountRow, AccountsView, MachineEntry, PulseModel, ThroughputModel } from '@software-factory/contract'
import { loginAlerts, loginMark, reasonWords } from './accounts.ts'
import { resetWords } from './strip.ts'
import { hoursWords, queueWords } from './throughput.ts'

// The Capacity screen's words and the choice of the series it draws. Every verdict is the server's or the accounts
// package's (a machine's state, a lane's place, a forecast): this file only words them.

export type ResourceState = MachineEntry['state']

export const STATE_WORDS: Record<ResourceState, string> = {
  available: 'Available',
  constrained: 'Constrained',
  off: 'Off',
}

/** The tone of each state, decided here and nowhere else. A machine that is off is quiet: nothing waits for it. */
export const STATE_TONES: Record<ResourceState, 'good' | 'warn' | 'neutral'> = {
  available: 'good',
  constrained: 'warn',
  off: 'neutral',
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** What a machine's state means for the work, short enough to stand whole on a phone's row. */
export function machineMeaning(machine: MachineEntry): string {
  const waiting = machine.steps.waiting.length
  if (machine.role === 'factory') return machine.state === 'available' ? 'Takes new work.' : 'New work waits.'
  if (machine.state === 'off') {
    return waiting === 0 ? 'No step goes there.' : `${plural(waiting, 'step waits', 'steps wait')} for it.`
  }
  return machine.state === 'available' ? 'Takes test steps.' : 'Takes fewer steps.'
}

/** CPU busy as drawn: the sampler reads a hair over a whole host now and then, and busy is never more than all of it. */
export const busyPct = (value: number | null): number | null => (value === null ? null : Math.min(value, 100))

export const pctWords = (value: number | null): string => (value === null ? '–' : `${Math.round(value)} %`)

/**
 * The two lines at a machine's row end, kept short so the row's words stand whole on a phone: the mini's load against
 * its ceiling (its running steps only where no ceiling is read), a step host's CPU and memory, the MacBook's (and an off host's) last contact.
 */
export function machineFigure(machine: MachineEntry, contact: string): { value: string; detail: string } {
  if (machine.role === 'factory') {
    const load = machine.load === null ? null : Math.round(machine.load * 10) / 10
    return {
      value: load === null ? '–' : `load ${load}`,
      detail:
        machine.loadCeiling === null
          ? plural(machine.steps.running.length, 'step', 'steps')
          : `of ${machine.loadCeiling}`,
    }
  }
  if (machine.role === 'runner-mode' || machine.state === 'off') return { value: contact, detail: 'last contact' }
  return {
    value: `CPU ${pctWords(busyPct(machine.usage.cpuBusyPct))}`,
    detail: `mem ${pctWords(machine.usage.memoryUsedPct)}`,
  }
}

/** The accounts in service and, of them, those that take work in the lane. */
export function accountsOpen(view: Pick<AccountsView, 'accounts'>, lane: string): { open: number; total: number } {
  const inService = view.accounts.filter((a) => a.enabled)
  return { open: inService.filter((a) => a.lanes[lane]?.open === true).length, total: inService.length }
}

/** The subscriptions as one resource: all take work, some do, or none. */
export function subscriptionState(view: Pick<AccountsView, 'accounts'>, lane: string): ResourceState {
  const { open, total } = accountsOpen(view, lane)
  if (open === 0) return 'off'
  return open === total ? 'available' : 'constrained'
}

export function subscriptionMeaning(view: Pick<AccountsView, 'accounts'>, lane: string): string {
  const { open, total } = accountsOpen(view, lane)
  if (total === 0) return 'No account in service.'
  if (open === 0) return 'No new lead starts.'
  return open === total ? 'Takes new leads.' : 'Fewer take new leads.'
}

/** Why a resource is not simply available, whole: each constrained or off machine's reason and the closed accounts. */
export function resourceReasons(
  machines: readonly MachineEntry[],
  view: Pick<AccountsView, 'accounts'> | undefined,
  lane: string,
): { label: string; value: string }[] {
  const held = machines.flatMap((m) =>
    m.state === 'available' || m.reason === null ? [] : [{ label: m.name, value: m.reason }],
  )
  const closed = view?.accounts.filter((a) => a.enabled && a.lanes[lane]?.open !== true) ?? []
  if (closed.length === 0) return held
  const names = closed.map((a) => `${a.id} (${a.lanes[lane]?.why ?? a.closed?.why ?? 'no reason given'})`)
  return [...held, { label: 'Closed accounts', value: names.join(', ') }]
}

/** What a limit reason is, as a name: the queue reasons read as the Capacity detail names them, the test line is its own. */
export const limitName = (reason: string): string =>
  reason === 'tests' ? 'The test line' : reason === 'aim' ? 'The lead aim' : queueWords(reason)

/** The limit's figure over time: what is drawn for the reasons that hold the ready Issues. */
export type LimitSeries = 'tests' | 'load' | 'memory' | 'running'

export function limitSeries(limit: PulseModel['limit']): LimitSeries {
  const reasons = limit?.reasons ?? []
  if (reasons.includes('tests')) return 'tests'
  if (reasons.includes('load')) return 'load'
  if (reasons.includes('memory')) return 'memory'
  return 'running'
}

export const LIMIT_SERIES_TITLE: Record<LimitSeries, string> = {
  tests: 'Test slot wait, median per day',
  load: 'Load against its ceiling',
  memory: 'Memory used on the mini',
  running: 'Issues running, the peak',
}

/** The figure of the limit card: the reason's name, or that nothing holds a ready Issue. */
export const limitHeadline = (limit: PulseModel['limit']): string =>
  limit === null ? 'No limit' : limit.reasons.map(limitName).join(' and ')

/** What the limit holds, as one sentence: "3 of 3 ready Issues wait on it". */
export function limitHolds(limit: PulseModel['limit']): string {
  if (limit === null) return 'No ready Issue waits on a resource.'
  return `${limit.issues} of ${plural(limit.ready, 'ready Issue waits', 'ready Issues wait')} on it.`
}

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

/** Where the lane sends this account: its place and the rule's word for it, or why it takes none. */
export function routingWords(row: Pick<AccountRow, 'lanes' | 'enabled'>, lane: string): { text: string; sub: string } {
  const state = row.lanes[lane]
  if (!row.enabled) return { text: 'Not in service', sub: '' }
  if (!state) return { text: '–', sub: '' }
  if (!state.open) return { text: 'Closed', sub: state.why ?? 'no reason given' }
  return { text: `Place ${state.position}`, sub: reasonWords(state.reason) ?? '' }
}

/** A failing login or quota of one account in two words, for its row (the detail says the rest); null when all are ok. */
export function loginWarning(view: Pick<AccountsView, 'health' | 'machine'>, id: string, now: Date): string | null {
  const mark = loginMark(loginAlerts(view, id, now))
  return mark === null ? null : `${mark.label.toLowerCase()} warning`
}

/** The work a lead could start, as hours at the last day's pace with the count; no pace is said, never a zero. */
export function runwayWords(runway: PulseModel['runway']): string {
  const left = `${plural(runway.ready, 'Issue', 'Issues')} can start`
  if (runway.hours === null) return `${left}, no pace: nothing shipped in 24 h`
  return `${left}, ${hoursWords(runway.hours)} of work`
}

/** What is stuck now: the Issues in work that stand on a wait, and those that cannot start whatever is free. */
export const stuckWords = (states: PulseModel['states']): string =>
  `${states.waiting.count} in work on a wait, ${states.held.count} cannot start`

/** The week used of an account as its tone: quiet below 75 %, warn from there, bad from 90 %. */
export const weekTone = (percent: number): 'neutral' | 'warn' | 'bad' =>
  percent >= 90 ? 'bad' : percent >= 75 ? 'warn' : 'neutral'
