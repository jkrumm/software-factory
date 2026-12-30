import type {
  HostHistoryModel,
  MacbookMode,
  MacbookModeModel,
  MachineUseModel,
  Place,
  PlacesModel,
} from '@software-factory/contract'
import { checkName, MACBOOK } from '@software-factory/contract'
import { format } from './format.ts'
import { CAUSE_WORDS } from './machines.ts'
import { ageWords, type PlaceBlock, placeBlock, whole } from './places.ts'
import { hhmm, timeWords } from './sealed.ts'

// One place's page as pure functions over `/v1/places`, `/v1/machine-use`, `/v1/host` and the MacBook's runner mode.

const hoursOf = (n: number): string => format.number(n, { maximumFractionDigits: 1 })

/** The address of a place: the MacBook is `macbook` whatever its step host is called in the settings. */
export const placeAddress = (place: { key: string; name: string }): string =>
  place.name === MACBOOK ? 'macbook' : place.key

const placeAt = (model: PlacesModel, address: string): Place | undefined =>
  model.places.find((place) => placeAddress(place) === address || place.key === address)

/** "full for 5 hours of the last 24"; `unread` hours were not read, so they are named: a gap is not an idle hour. */
export function fullWords(minutes: number | null, unread = 0): string {
  if (minutes === null) return 'hours at the limit not read'
  const gap = unread === 0 ? '' : `, ${whole(unread)} h not read`
  if (minutes === 0) return `not full in the last 24 hours${gap}`
  const amount =
    minutes < 60
      ? `${whole(minutes)} ${minutes === 1 ? 'minute' : 'minutes'}`
      : `${whole(Math.round(minutes / 60))} ${Math.round(minutes / 60) === 1 ? 'hour' : 'hours'}`
  return `full for ${amount} of the last 24${gap}`
}

export interface ProductRuns {
  product: string
  steps: { key: string; step: string; since: string }[]
}

/** Runs grouped by product, the one with the most first. */
function byProduct(runs: Place['running'], now: number): ProductRuns[] {
  const groups = new Map<string, ProductRuns>()
  for (const [i, run] of runs.entries()) {
    const group = groups.get(run.product) ?? { product: run.product, steps: [] }
    group.steps.push({
      key: `${i} ${run.step}`,
      step: checkName(run.step),
      since: run.since === null ? '' : ageWords(now - Date.parse(run.since)),
    })
    groups.set(run.product, group)
  }
  return [...groups.values()].toSorted((a, b) => b.steps.length - a.steps.length || a.product.localeCompare(b.product))
}

export interface PlaceView {
  block: PlaceBlock
  full: string
  running: ProductRuns[]
  waiting: ProductRuns[]
  workRunning: number
  workWaiting: number
  /** why the waiting work stands there; null with none */
  waitingWhy: string | null
  isMacbook: boolean
}

/** null: no place of that address. */
export function placeView(model: PlacesModel, address: string, now: number): PlaceView | null {
  const place = placeAt(model, address)
  if (!place) return null
  return {
    block: placeBlock(place, now),
    full: fullWords(place.minutesAtLimit, place.hours.filter((hour) => hour.share === null).length),
    running: byProduct(place.running, now),
    waiting: byProduct(place.waiting, now),
    workRunning: place.workRunning,
    workWaiting: place.workWaiting,
    waitingWhy: place.waitingWhy,
    isMacbook: place.name === MACBOOK,
  }
}

export interface MiniCheck {
  key: string
  name: string
  reason: string
  figure: string
  repair: { issue: string; title: string } | null
}

/** The five checks that took the most CPU time on the mini, each with why it stayed. */
export function miniChecks(use: MachineUseModel): MiniCheck[] {
  return use.miniCauses
    .flatMap((cause) => cause.topSteps.map((step) => ({ cause: cause.cause, step })))
    .toSorted((a, b) => b.step.cpuHours - a.step.cpuHours || a.step.name.localeCompare(b.step.name))
    .slice(0, 5)
    .map(({ cause, step }) => ({
      key: `${cause} ${step.name}`,
      name: checkName(step.name),
      reason: CAUSE_WORDS[cause],
      figure: `${hoursOf(step.cpuHours)} CPU h, ${whole(step.runs)} ${step.runs === 1 ? 'run' : 'runs'}`,
      repair: step.repair ?? null,
    }))
}

export interface ReadsView {
  /** "The next hour starts in 22 min, at 16:03." The head already says how much of this one is used. */
  next: string
  callers: { key: string; caller: string; counted: string; free: string; refused: string }[]
}

/** GitHub's reads of the open window (else the newest), by caller, the heaviest first. null: nothing was read. */
export function readsView(host: HostHistoryModel, now: number): ReadsView | null {
  const window = host.github.findLast((hour) => Date.parse(hour.resetAt) > now) ?? host.github.at(-1)
  if (!window) return null
  const open = Date.parse(window.resetAt) > now
  return {
    next: open
      ? `The next hour starts in ${ageWords(Date.parse(window.resetAt) - now)}, at ${hhmm(new Date(window.resetAt))}.`
      : `The last hour read ended at ${hhmm(new Date(window.resetAt))}.`,
    callers: window.calls
      .toSorted((a, b) => b.counted - a.counted || a.caller.localeCompare(b.caller))
      .map((call) => ({
        key: call.caller,
        caller: call.caller,
        counted: whole(call.counted),
        free: whole(call.free),
        refused: whole(call.refused),
      })),
  }
}

export const MODE_WORDS: Record<MacbookMode, string> = { on: 'On', auto: 'Automatic', off: 'Off' }

/** The status's words for why the MacBook serves nothing, or less. */
const REASON_WORDS: Partial<Record<string, string>> = {
  'mode-off': 'it is switched off',
  away: 'it is not at home',
  'home-unset': 'no home network is set',
  battery: 'it runs on battery',
  'weak-charger': 'the charger is too weak',
  'power-settling': 'the power has just come back',
  'lid-closed': 'the lid is closed',
  'vm-down': 'the test VM is down',
  'vm-starting': 'the test VM is starting',
  'vm-resizing': 'the test VM is changing size',
  'vm-no-dns': 'the test VM resolves no names',
  'memory-shared': 'another VM holds its memory',
}

export interface MacbookView {
  /** null: the mode is not known */
  selected: MacbookMode | null
  line: string
  /** the switch cannot work: the MacBook does not answer */
  disabled: boolean
}

export function macbookView(model: MacbookModeModel, now: number): MacbookView {
  if (!model.reachable)
    return {
      selected: null,
      line:
        model.since === null
          ? 'Not reachable, and no answer is on record.'
          : `Not reachable since ${timeWords(model.since, now)}.`,
      disabled: true,
    }
  const reasons = model.reasons.flatMap((word) => REASON_WORDS[word] ?? [])
  const why = reasons.length === 0 ? '' : `: ${reasons.join(', ')}`
  const decides =
    model.state === 'serving'
      ? `offers ${whole(model.offered ?? 0)} ${model.offered === 1 ? 'place' : 'places'}${why}`
      : `takes no work${why}`
  const head = { on: 'Switched on. It', auto: 'Automatic decides for now: it', off: 'Switched off until 06:00. It' }
  return {
    selected: model.mode,
    line: model.mode === null ? `It ${decides}.` : `${head[model.mode]} ${decides}.`,
    disabled: false,
  }
}
