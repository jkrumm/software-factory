// The Pulse screen's figures and words, as pure functions over the reads (`GET /v1/pulse`, `/v1/flow`, `/v1/machines`,
// `/v1/accounts`, `/v1/endeavours`, `/v1/flow/trend`). Nothing here fetches or draws.
import {
  type AccountHealthRow,
  type AccountsView,
  type EndeavoursModel,
  type FlowModel,
  type FlowTrendSeries,
  type MachineEntry,
  type MachinesModel,
  OPEN_ISSUE_STATES,
  PULSE_STATES,
  type PulseEvidence,
  type PulseModel,
  type PulseState,
  QUEUE_REASONS,
  reasonOf,
} from '@software-factory/contract'
import { createFormat } from 'basalt-ui'
import { busyPct, fullRange, limitName } from './capacity.ts'
import { paceWord } from './pulse.ts'
import { numberOf } from './flow.ts'
import { accountMeter, resetWords } from './strip.ts'

const format = createFormat({ locale: 'en-GB' })
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0)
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

export const STATE_MEANS = {
  running: 'a lead works on it',
  waiting: 'started, on a timer, another Issue or someone outside',
  ready: 'only capacity keeps it',
  held: 'not started on purpose',
} as const satisfies Record<PulseState, string>

/** A stored reason of a state in the words a screen shows. */
function reasonWord(state: PulseState, key: string): string {
  if (key === 'settling') return limitName(key).toLowerCase()
  if (key === 'none') return 'next in line'
  const row =
    state === 'waiting'
      ? reasonOf({ state: 'waiting', waitReason: key, queueKind: null })
      : reasonOf({
          state: 'queued',
          waitReason: null,
          queueKind: (QUEUE_REASONS as readonly string[]).includes(key) ? key : null,
        })
  return row?.word ?? key
}

/** "on a timer 7, on another Issue 3": the reasons of a state, the largest first. */
export function stateReasons(pulse: Pick<PulseModel, 'states'>, state: PulseState, limit = 3): string {
  const words = new Map<string, number>()
  for (const [key, count] of Object.entries(pulse.states[state].reasons)) {
    const word = reasonWord(state, key)
    words.set(word, (words.get(word) ?? 0) + count)
  }
  return [...words]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([word, count]) => `${word} ${count}`)
    .join(', ')
}

export const openTotal = (pulse: Pick<PulseModel, 'states'>): number =>
  sum(PULSE_STATES.map((state) => pulse.states[state].count))

/** "6 running · 13 waiting · 3 ready · 25 held" */
export const statesLine = (pulse: Pick<PulseModel, 'states'>): string =>
  PULSE_STATES.map((state) => `${pulse.states[state].count} ${state}`).join(' · ')

// -- the three oldest waits ------------------------------------------------------------------------------------------------

export interface OldestRow {
  key: string
  /** the Issue's number; null for a drain, which holds many */
  number: number | null
  title: string
  /** the project; null for the whole queue */
  repo: string | null
  detail: string
  since: string
  /** a drain nobody is recorded as having set */
  noSetter: boolean
  /** the command that ends a drain */
  release: string | null
}

/**
 * The oldest things that wait or are held, one row each: a drain is one row for all the Issues it holds, since one switch
 * ends them all, then single holds and waits.
 */
export function oldestRows(
  pulse: Pick<PulseModel, 'holds' | 'states'>,
  flow: Pick<FlowModel, 'states'>,
  limit = 3,
): OldestRow[] {
  const issues = new Map(OPEN_ISSUE_STATES.flatMap((state) => flow.states[state].issues.map((i) => [i.id, i] as const)))
  const rows: OldestRow[] = []
  const drains = new Map<string, PulseModel['holds']>()
  for (const hold of pulse.holds) {
    if (hold.kind !== 'drain') continue
    const key = hold.project ?? ''
    drains.set(key, [...(drains.get(key) ?? []), hold])
  }
  for (const [project, holds] of drains) {
    const first = holds[0]
    if (!first) continue
    rows.push({
      key: `drain:${project}`,
      number: null,
      title: `${plural(holds.length, 'Issue')} held by a drain`,
      repo: project === '' ? null : project,
      detail:
        first.setBy === null
          ? 'No setter recorded'
          : `Set by the ${first.setBy}${first.reason ? `: ${first.reason}` : ''}`,
      since: holds.reduce((oldest, hold) => (hold.since < oldest ? hold.since : oldest), first.since),
      noSetter: first.setBy === null,
      release: first.release,
    })
  }
  for (const hold of pulse.holds) {
    if (hold.kind === 'drain') continue
    const issue = issues.get(hold.issue)
    const detail =
      hold.kind === 'chain'
        ? hold.after
          ? `Held until Issue ${numberOf(hold.after)} closes`
          : 'Held by a chain'
        : hold.kind === 'date'
          ? 'Filed with a date'
          : hold.kind === 'gate'
            ? 'Waits for a gate'
            : hold.kind === 'plan_paused'
              ? 'Its plan is paused'
              : hold.kind === 'plan_shelved'
                ? 'Its plan is shelved'
                : 'Held by a Spec'
    rows.push({
      key: hold.issue,
      number: numberOf(hold.issue),
      title: issue?.title ?? `Issue ${numberOf(hold.issue)}`,
      repo: issue?.repo ?? null,
      detail,
      since: hold.since,
      noSetter: false,
      release: null,
    })
  }
  for (const id of pulse.states.waiting.issues) {
    const issue = issues.get(id)
    if (!issue) continue
    rows.push({
      key: id,
      number: numberOf(id),
      title: issue.title,
      repo: issue.repo,
      detail: capital(reasonWord('waiting', issue.waitReason ?? 'unknown')),
      since: issue.since,
      noSetter: false,
      release: null,
    })
  }
  return rows.sort((a, b) => a.since.localeCompare(b.since) || a.key.localeCompare(b.key)).slice(0, limit)
}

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

/** What would take the pressure off a limit. */
const HELP: Record<string, string> = {
  tests: 'More test slots: another step host with free cores.',
  load: 'Fewer leads at once, or more cores.',
  memory: 'Fewer leads at once frees memory.',
  disk: 'Free disk on the mini.',
  aim: 'Nothing to do while the host stays clear: the aim rises by itself.',
  claim: "More places in that repo's leads setting.",
  lane: 'More capacity on that lane.',
  window: "A subscription's reset, or another account.",
  doctor: "Fix that project's red doctor.",
  line: "Solve the incident that stops that repo's line.",
  unknown_project: "Add the project's project.yaml.",
}

/** Capacity's name of a reason, as it reads inside a sentence. */
const named = (reason: string): string => {
  const name = limitName(reason)
  return name.charAt(0).toLowerCase() + name.slice(1)
}

export interface LimitFigure {
  key: string
  label: string
  /** the reading as text */
  text: string
  /** the bar: value of max; null: no scale */
  meter: { value: number; max: number } | null
}

const mins = (ms: number): string => `${round1(ms / 60_000)} min`

/** The figures behind one reason's evidence, as labelled readings with a bar where there is a ceiling. */
function limitFigures(evidence: PulseEvidence): LimitFigure[] {
  const figure = (key: string): number | null => evidence.figures[key] ?? null
  const out: LimitFigure[] = []
  if (evidence.reason === 'tests') {
    const busy = figure('slotsBusy')
    const total = figure('slotsTotal')
    const waiting = figure('stepsWaiting')
    const wait = figure('medianWaitMs')
    const step = figure('medianStepMs')
    if (busy !== null && total !== null)
      out.push({
        key: 'slots',
        label: 'Test slots busy',
        text: `${busy} of ${total}`,
        meter: { value: busy, max: total },
      })
    if (waiting !== null) out.push({ key: 'waiting', label: 'Steps waiting', text: String(waiting), meter: null })
    // a zero wait with no step behind it was never measured
    if (wait !== null && (wait > 0 || step !== null))
      out.push({
        key: 'wait',
        label: 'Median wait',
        text: step === null ? mins(wait) : `${mins(wait)} against a ${mins(step)} step`,
        meter: null,
      })
  }
  if (evidence.reason === 'load') {
    const load = figure('load')
    const ceiling = figure('loadCeiling')
    if (load !== null && ceiling !== null)
      out.push({ key: 'load', label: 'Load', text: `${load} of ${ceiling}`, meter: { value: load, max: ceiling } })
  }
  if (evidence.reason === 'aim') {
    const running = figure('leadsRunning')
    const aim = figure('leadsAim')
    if (running !== null && aim !== null)
      out.push({
        key: 'leads',
        label: 'Leads running',
        text: `${running} of ${aim}`,
        meter: { value: running, max: aim },
      })
  }
  if (evidence.reason === 'memory') {
    // either ceiling refuses a lead, so both are read
    const swapout = figure('swapoutMbPer300s')
    const outCeiling = figure('swapoutCeiling')
    if (swapout !== null && outCeiling !== null)
      out.push({
        key: 'swapout',
        label: 'Swapped out in 5 min',
        text: `${Math.round(swapout)} of ${outCeiling} MiB`,
        meter: { value: swapout, max: outCeiling },
      })
    const swap = figure('swapUsedPct')
    const ceiling = figure('swapUsedCeiling')
    if (swap !== null && ceiling !== null)
      out.push({
        key: 'swap',
        label: 'Swap in use',
        text: `${round1(swap)} % of ${ceiling} %`,
        meter: { value: swap, max: ceiling },
      })
  }
  return out
}

export interface LimitWords {
  /** "Likely limit: the test line" or "No limit" */
  title: string
  /** the ready Issues it holds; null with no limit */
  holds: string | null
  evidence: readonly { reason: string; words: string; figures: LimitFigure[] }[]
  /** "load, memory": the resources read that are not it */
  not: string | null
  /** the same resources as readings against their ceilings, the evidence that they are not it */
  clear: readonly LimitFigure[]
  help: string | null
  /** one sentence for a phone */
  sentence: string
}

export function limitWords(pulse: Pick<PulseModel, 'limit' | 'notLimits' | 'states'>): LimitWords {
  const { limit } = pulse
  const not = pulse.notLimits.length ? pulse.notLimits.map((e) => named(e.reason)).join(', ') : null
  const clear = pulse.notLimits
    .flatMap(limitFigures)
    .filter((figure) => figure.meter !== null)
    // every slot busy is no limit by itself: the line is long only when more steps wait than run, longer than a step takes
    .map((figure) =>
      figure.key === 'slots' && figure.meter && figure.meter.value >= figure.meter.max
        ? { ...figure, text: `${figure.text}, no long line` }
        : figure,
    )
  if (!limit) {
    const ready = pulse.states.ready.count
    const sentence =
      ready === 0 ? 'No ready work waits on a resource.' : `${plural(ready, 'ready Issue')}, none held by a resource.`
    return { title: 'No limit', holds: null, evidence: [], not, clear, help: null, sentence }
  }
  const names = limit.reasons.map(named).join(' and ')
  const holds = `${limit.issues} of ${limit.ready} ready Issues wait on it`
  // the title names the limit, so a sentence that starts with that name drops it
  const said = (words: string): string => `${capital(words.replace(/^the lead aim: /, '')).replace(/\.$/, '')}.`
  const evidence = limit.evidence.map((e) => ({ reason: e.reason, words: said(e.words), figures: limitFigures(e) }))
  return {
    title: `Likely limit: ${names}`,
    holds,
    evidence,
    not,
    clear,
    help: HELP[limit.reasons[0] ?? ''] ?? null,
    sentence: `${capital(holds)}.`,
  }
}

// -- the runway ------------------------------------------------------------------------------------------------------------

export interface RunwayWords {
  /** the figure and its unit; null with nothing shipped in a day */
  value: string | null
  unit: string
  /** "164 filed, 150 shipped a day" */
  flow: string
  /** under a day of ready work while fewer arrive than ship */
  plan: boolean
  /** whether the owner should plan; null with no figure */
  verdict: { tone: 'good' | 'warn' | 'neutral'; label: string } | null
  sentence: string
}

export function runwayWords(pulse: Pick<PulseModel, 'runway'>): RunwayWords {
  const { hours, ready, filedPerDay, shippedPerDay } = pulse.runway
  const filed = Math.round(sum(filedPerDay) / filedPerDay.length)
  const shipped = Math.round(sum(shippedPerDay) / shippedPerDay.length)
  const flow = `${filed} filed, ${shipped} shipped a day over 7 d`
  const plan = hours !== null && hours < 24 && sum(filedPerDay) < sum(shippedPerDay)
  const value = hours === null ? null : hours >= 72 ? String(Math.round(hours / 24)) : String(round1(hours))
  const unit = hours !== null && hours >= 72 ? 'days' : 'h'
  const verdict =
    hours === null
      ? null
      : plan
        ? ({ tone: 'warn', label: 'Time to plan' } as const)
        : hours < 24
          ? ({ tone: 'neutral', label: 'Arrivals keep up' } as const)
          : ({ tone: 'good', label: 'A day or more of work' } as const)
  const sentence =
    value === null
      ? `${plural(ready, 'ready Issue')} and nothing shipped in 24 h. ${capital(flow)}.`
      : `${verdict?.label}. ${capital(flow)}.`
  return { value, unit, flow, plan, verdict, sentence }
}

// -- shipped ----------------------------------------------------------------------------------------------------------------

export interface ShippedWords {
  /** closed done or healed in the last 24 hours */
  day: number
  week: number
  /** this week against the 7 days before: "+166" */
  delta: string
  /** the 7 days before the week */
  before: number
  /** the newest 7 days, oldest first */
  days: number[]
  /** the most shipped projects of the last 24 hours */
  projects: { project: string; count: number }[]
  more: number
}

export function shippedWords(
  pulse: Pick<PulseModel, 'flow'>,
  flow: Pick<FlowModel, 'trend' | 'closedRecently'>,
): ShippedWords {
  const week = sum(flow.trend.shipped)
  const change = week - flow.trend.shippedBefore
  const counts = new Map<string, number>()
  for (const issue of flow.closedRecently) {
    if (issue.outcome !== 'done' && issue.outcome !== 'healed') continue
    counts.set(issue.repo, (counts.get(issue.repo) ?? 0) + 1)
  }
  const all = [...counts]
    .map(([project, count]) => ({ project, count }))
    .sort((a, b) => b.count - a.count || a.project.localeCompare(b.project))
  return {
    day: pulse.flow.shippedLast24h,
    week,
    delta: `${change > 0 ? '+' : ''}${change}`,
    before: flow.trend.shippedBefore,
    days: [...flow.trend.shipped],
    projects: all.slice(0, 3),
    more: Math.max(0, all.length - 3),
  }
}

// -- subscriptions ----------------------------------------------------------------------------------------------------------

export interface SubscriptionRow {
  id: string
  /** the week's share used; null: no reading */
  percent: number | null
  tone: 'good' | 'warn' | 'bad' | 'accent' | 'neutral'
  /** "resets Sun 19:00" */
  reset: string
  /** "Full Fri 14:00" or "Ends at 38 %" */
  forecast: string
  takes: boolean
  /** why it takes no work */
  closed: string | null
  stale: boolean
}

export interface Subscriptions {
  title: string
  /** "all three take work" */
  state: string
  rows: SubscriptionRow[]
}

/** Capacity's forecast in one phrase: "Ends at 38 %", "Full Fri 14:00" or why there is none. */
function forecastOf(row: Parameters<typeof fullRange>[0], now: Date): string {
  const { text, sub } = fullRange(row, now)
  if (text === 'No forecast' || text === 'At its limit') return text
  if (text === 'Not before reset') return capital(sub ?? text)
  // Capacity's qualifier of a time goes with it
  return sub ? `Full ${text}, ${sub}` : `Full ${text}`
}

export function subscriptions(view: Pick<AccountsView, 'accounts'>, now: Date): Subscriptions {
  const rows = view.accounts
    .filter((a) => a.enabled)
    .map((a): SubscriptionRow => {
      const meter = accountMeter(a, now)
      return {
        id: a.id,
        percent: meter.weeklyPct,
        tone: meter.tone,
        reset: a.weeklyResetsAt ? `resets ${resetWords(a.weeklyResetsAt, now, 'short')}` : 'no reset known',
        forecast: forecastOf(a, now),
        takes: a.closed === null,
        closed: a.closed?.why ?? null,
        stale: !a.fresh,
      }
    })
  const open = rows.filter((r) => r.takes).length
  const state =
    rows.length === 0
      ? 'no account'
      : open === rows.length
        ? rows.length === 1
          ? 'takes work'
          : `all ${rows.length} take work`
        : `${open} of ${rows.length} take work`
  return { title: `Subscriptions: ${state}`, state, rows }
}

// -- machines ----------------------------------------------------------------------------------------------------------------

export const MACHINE_ROLE = {
  factory: 'factory host',
  'step-host': 'step host',
  'runner-mode': 'runner',
} as const satisfies Record<MachineEntry['role'], string>

/** "mini constrained · vps available · laptop off" */
export const machinesLine = (view: Pick<MachinesModel, 'machines'>): string =>
  view.machines.map((m) => `${m.name} ${m.state}`).join(' · ')

export function machinesTitle(view: Pick<MachinesModel, 'machines'>): string {
  const off = view.machines.filter((m) => m.state !== 'available')
  const first = off[0]
  if (!first) return 'Machines: all available'
  const more = off.length > 1 ? `, ${off.length - 1} more not available` : ''
  return `Machines: ${first.name} is ${first.state}${more}`
}

/** What a machine does with test steps now. */
export function stepWords(machine: Pick<MachineEntry, 'steps'>): string {
  const { running, waiting, slots } = machine.steps
  const busy = slots === null ? `${plural(running.length, 'step')} running` : `${running.length} of ${slots} slots busy`
  return waiting.length ? `${busy}, ${waiting.length} waiting` : busy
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
  pulse: Pick<PulseModel, 'flow' | 'limit' | 'notLimits' | 'states'>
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
  const limits = limitWords(pulse)
  const limit = {
    word: pulse.limit ? pulse.limit.reasons.map(named).join(' and ') : 'no limit',
    holds: limits.sentence,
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

// -- the night -------------------------------------------------------------------------------------------------------------

/** A night ends at 05:00 local: a visit from then until noon, the first after it, is the morning's. */
const NIGHT_ENDS = 5
const MORNING_ENDS = 12
/** The morning's visit lasts this long, as the server's visit marker does. */
const VISIT_MS = 30 * 60_000

/** `shownAt`: when this device last began a morning visit with the digest, null never. */
export function nightVisit(now: Date, shownAt: number | null): { show: boolean; shownAt: number | null } {
  if (now.getHours() >= MORNING_ENDS || now.getHours() < NIGHT_ENDS) return { show: false, shownAt }
  const boundary = new Date(now.getFullYear(), now.getMonth(), now.getDate(), NIGHT_ENDS).getTime()
  if (shownAt === null || shownAt < boundary) return { show: true, shownAt: now.getTime() }
  return { show: now.getTime() - shownAt < VISIT_MS, shownAt }
}

/** "12 shipped, 2 regressed, 1 dropped, 5 filed, 0 incidents" */
export function nightFigures(figures: EndeavoursModel['night']['figures']): string {
  return [
    `${figures.shipped} shipped`,
    `${figures.failed} regressed`,
    `${figures.dropped} dropped`,
    `${figures.filed} filed`,
    plural(figures.incidents, 'incident'),
  ].join(' · ')
}

/** One endeavour as one line: its figures. */
export function endeavourLine(endeavour: EndeavoursModel['endeavours'][number]): string {
  const { shipped, open, waiting, nextRelease } = endeavour.figures
  const parts = [
    shipped ? `${shipped} shipped` : null,
    open ? `${open} open` : null,
    waiting ? `${waiting} waiting` : null,
    nextRelease ? `next release ${format.date(new Date(nextRelease), 'day')}` : null,
  ].filter((part) => part !== null)
  return parts.length ? parts.join(' · ') : 'quiet'
}

/** The endeavours with something going on: work shipped, open or waiting. */
export const runningEndeavours = (view: Pick<EndeavoursModel, 'endeavours'>): EndeavoursModel['endeavours'] =>
  view.endeavours.filter((e) => e.figures.shipped + e.figures.open + e.figures.waiting > 0)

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
