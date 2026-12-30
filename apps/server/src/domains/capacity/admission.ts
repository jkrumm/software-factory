import { pauseWords, queueSwitchWords } from '@software-factory/contract'
import { REFUSALS, type RefusalKind } from '../../kernel/refusals.ts'
import { type AccountReading, pickAccount } from './accounts.ts'
import { AWAY_EXTRA_LEADS } from './runs-away.ts'
import { type BootInputs, bootRefusal } from './boot.ts'
import { type Claimant, claimRoom } from './claims.ts'
import {
  describeLoad,
  describeMemory,
  describeTrip,
  type LoadTrip,
  type MemoryCeilings,
  type MemoryReading,
  overLoad,
  overMemory,
} from './host.ts'
import { type DiskFit, diskRefusal } from './disk.ts'
import { type LaneInput, laneRoom } from './lanes.ts'
import type { QueueState, QueueSwitch } from './queue-state.ts'

export type { RefusalKind }

/** The refusals in the order `checkAdmission` looks at them: `docs/pictures/limits.svg` is held to it (`scripts/pictures.ts`). */
export const ADMISSION_ORDER: readonly RefusalKind[] = REFUSALS

export interface Refusal {
  kind: RefusalKind
  /** names the reason and its numbers: "memory: swapouts 3100 MiB/300s (ceiling 2048), …" */
  message: string
  /** when a reading says the reason may end (a window's reset); null when nothing names a time */
  opensAt: Date | null
}

export interface AdmissionInputs {
  now: Date
  /** the effective queue state of the candidate's project */
  state: QueueState
  /** the project whose own state is `state` (more restrictive than the queue's); null or absent: the queue's state */
  stateProject?: string | null
  /** who set that state, when and why; null or absent: nothing is recorded */
  stateSwitch?: QueueSwitch | null
  /** the candidate's finding names an advisory: the one thing a paused project starts */
  securityFix?: boolean
  /** why a quiet window keeps the candidate out (`quietLeadRefusal`); null or absent: none does */
  quiet?: string | null
  /** why the project's own doctor says this host cannot run it (`doctor:` of its `project.yaml`); null or absent: it says nothing, or says it can */
  doctor?: string | null
  /** `leads: N` of the project, or its places count where that is lower (`places.ts`) */
  leads: number
  /** `leads` is the places count: the claim refusal names it */
  counted?: boolean
  override?: string
  holders: readonly Claimant[]
  owed: readonly Claimant[]
  candidate: Claimant
  /** the candidate's lead runs no test step (`DRILL_PROJECT`): it passes the test line, and the lead aim as a fix does */
  runsNoTests?: boolean
  /** the step host the candidate's tests run on, for a repo whose work runs away (`runs-away.ts`); null or absent: it waits as any other */
  beside?: string | null
  /** the candidate's lane with the repo's cap on it and who runs in it; null: no lane, or one the repo does not cap */
  lane: LaneInput | null
  /** the host's boot grace; null: the uptime could not be read, or the grace does not apply */
  boot?: BootInputs | null
  /** null: the reading could not be taken, and the lead is admitted without it */
  load: number | null
  loadCeiling: number
  /**
   * the load tripwire over the minute samples (`loadTrip`): a lead waits only while it is tripped, never for one peak.
   * Absent or null (too few fresh samples): the reading of the instant decides, as before.
   */
  loadTrip?: LoadTrip
  /** the host's test line as it stands (`testLine`); null or absent: unread, and the line keeps nobody out */
  tests?: TestLine | null
  memory: MemoryReading | null
  memoryCeilings: MemoryCeilings
  /** the learned worktree footprint of the candidate's repo against the free disk (`disk.ts`); null or absent: nothing learned or no reading, and disk keeps nobody out */
  diskFit?: DiskFit | null
  /**
   * The lead aim: the count of leads the host takes by its test line, load and memory, and the leads running. Null or absent (an
   * unread host): no aim.
   */
  leadAim?: LeadAimGate | null
  accounts: readonly AccountReading[]
  /** `accounts` of the candidate's project: only these take its lead; null or absent: any account */
  allowed?: readonly string[] | null
  /** accounts that took a lead after their latest sample */
  loaded: ReadonlySet<string>
  /** leads that hold a claim on each account */
  leadsByAccount: ReadonlyMap<string, number>
}

export type Admission = { admit: true; account: AccountReading } | { admit: false; refusal: Refusal }

/**
 * The pace of lead starts: at most this many, new leads and woken ones alike, in any `LEAD_PACE_WINDOW_MS` (one a minute on
 * average). A lead's first minutes (install, first build, first check of 1.3 to 1.7 GiB) are its memory peak, and the
 * first heavy step of 515 attempts (`factory.step_costs`, 2 to 5 December 2026) began 2 minutes after the start for a
 * quarter of them and 5 for half, while the host's minute samples showed the trouble of a batch of eight 3 to 4 minutes
 * after it (`factory.slot_shadow`, 5 December 09:55Z to 09:59Z).
 */
export const LEAD_PACE_STARTS = 2
export const LEAD_PACE_WINDOW_MS = 2 * 60_000

/** The lead aim as the admission sees it: its count, and the leads running (this pass's admissions included). */
export interface LeadAimGate {
  target: number
  running: number
  /** woken leads waiting for their place ahead of the candidate: they count as running and as starting; absent: none */
  woken?: number
  /** of `woken`, the handed-over landings: they count as running, never as starting; absent: none */
  wokenLandings?: number
  /** queued landings that count as running until their claim, not in `running`; absent: none */
  waiting?: number
  /** leads of `running` whose tests run elsewhere now, their step host free: a candidate that has none counts up to `AWAY_EXTRA_LEADS` of them out; absent: none */
  away?: number
  /** of `away`, the leads counted out for this candidate; absent: none */
  aside?: number
  /** how far past `target` this candidate may start (`AWAY_EXTRA_LEADS`); absent: not at all */
  extra?: number
  /** when each lead that started or was woken lately did, one per Issue; absent: the pace is not judged */
  started?: readonly Date[]
  /** the starts the window takes; 0: unpaced; absent: `LEAD_PACE_STARTS` */
  pace?: number | undefined
}

/**
 * Why a drain holds an Issue, since when, who set it and why, and how it ends: a project's drain names the project, the
 * queue's names the whole queue.
 */
const drainMessage = (project: string | null, set: QueueSwitch | null): string => {
  if (project && set?.paused)
    return `${pauseWords({ project, since: set.setAt.toISOString(), by: set.setBy })} factory queue set run --project ${project} ends it`
  const since = set
    ? ` ${queueSwitchWords({ ...set, setAt: set.setAt.toISOString(), until: set.until?.toISOString() ?? null })}`
    : ''
  return project
    ? `${project} is draining${since}; nothing new of it starts until factory queue set run --project ${project}`
    : `the whole queue is draining${since}; nothing new starts until factory queue set run`
}

/**
 * Whether a drain lets a candidate start anyway: never the queue's drain, which passes nothing. A project's drain passes an
 * incident; a paused project passes only a security fix. Shared by `judge` and the cure read (`app/next-cure.ts`).
 */
export function drainPasses(input: {
  project: string | null
  paused: boolean
  urgent: boolean
  securityFix: boolean
}): boolean {
  if (input.project === null) return false
  return input.paused ? input.securityFix : input.urgent
}

/**
 * Every rule that says no to a new lead now, in the order of the rules: the queue state (`drain` starts nothing, but an incident passes its project's drain; a paused project starts only a security fix), the host's
 * boot grace, its load (the tripwire: sustained minutes over the ceiling), its memory (the reading), its disk (the learned worktree footprint of the candidate's repo against the free disk), the host's test line (`lineRefusal`), the candidate's lane (the repo's
 * cap on a resource), the repo's claims (`leads: N` plus one for a fix), an account with an open window, and last
 * the lead aim (`aimRefusal`). A kind appears once. Pure: the readings are passed in.
 */
function judge(input: AdmissionInputs): { refusals: Refusal[]; pick: ReturnType<typeof pickAccount> } {
  const refusals: Refusal[] = []
  const no = (kind: RefusalKind, message: string, opensAt: Date | null = null): void => {
    refusals.push({ kind, message, opensAt })
  }
  // An incident passes its project's drain: the fix of a red line must not wait behind the drain it is in. A paused
  // project is the other way round: its incidents wait and only a security fix passes. The queue's drain still starts
  // nothing, and the other rules below still apply to what passes.
  const project = input.stateProject ?? null
  const passesDrain = drainPasses({
    project,
    paused: input.stateSwitch?.paused === true,
    urgent: input.candidate.urgent,
    securityFix: input.securityFix === true,
  })
  if (input.quiet) no('drain', input.quiet)
  else if (input.state === 'drain' && !passesDrain) no('drain', drainMessage(project, input.stateSwitch ?? null))
  if (input.doctor) no('doctor', input.doctor)
  const booting = input.boot ? bootRefusal(input.boot, input.now) : null
  if (booting) no('boot', booting.message, booting.opensAt)
  const trip = input.loadTrip
  if (trip?.tripped) no('load', `the machine is busy: ${describeTrip(trip, input.loadCeiling)}`)
  else if (!trip && input.load !== null && overLoad(input.load, input.loadCeiling)) {
    no('load', `the machine is busy: ${describeLoad(input.load, input.loadCeiling)}`)
  }
  if (input.memory !== null && overMemory(input.memory, input.memoryCeilings)) {
    no('memory', `the host is short of memory: ${describeMemory(input.memory, input.memoryCeilings)}`)
  }
  const diskFull = input.diskFit ? diskRefusal(input.diskFit) : null
  if (diskFull) no('disk', diskFull)
  const line =
    input.tests && !input.candidate.urgent && !input.runsNoTests && !input.beside ? lineRefusal(input.tests) : null
  if (line) no('tests', line)
  const laneFree = laneRoom({ lane: input.lane, urgent: input.candidate.urgent })
  if (!laneFree.granted) no('lane', laneFree.message)
  const room = claimRoom({
    leads: input.leads,
    holders: input.holders,
    owed: input.owed,
    candidate: input.candidate,
    counted: input.counted,
    override: input.override,
  })
  if (!room.granted) no('claim', `the repo is full: ${room.message}`)
  const pick = pickAccount({
    readings: input.accounts,
    loaded: input.loaded,
    leads: input.leadsByAccount,
    now: input.now,
    allowed: input.allowed,
  })
  if (!pick.picked) no('window', pick.why, pick.opensAt)
  // Last: the aim holds back only a lead every other rule lets in when it is the first reason, so what it holds back is
  // what the aim's count binds (`leadWaiters`).
  const signalRead = (input.tests ?? null) !== null || (input.loadTrip ?? null) !== null
  // Who passes the line passes the count that steps down on it, a fix or a lead that runs no test (a tripped load holds
  // both by its own rule above); with neither signal read they wait like any other.
  const passes = input.candidate.urgent || input.runsNoTests === true
  const stored = passes && signalRead ? null : (input.leadAim ?? null)
  // Above the aim only for a lead whose tests run elsewhere; a lead that tests here does not count those above the aim, or
  // every place freed there would go to the next of them. Never past a woken lead that waits: the leads above the aim
  // would keep its place for as long as more of them are started.
  const free = stored && !stored.woken
  const extra = free && input.beside ? AWAY_EXTRA_LEADS : 0
  const aside = free && !input.beside ? Math.min(AWAY_EXTRA_LEADS, stored.away ?? 0) : 0
  const aim = stored && { ...stored, extra, aside }
  const aimed = aim ? aimRefusal(aim, signalRead) : null
  const paced = aim && !aimed ? paceRefusal(aim, input.now) : null
  if (aimed) no('aim', aimed)
  if (paced) no('aim', paced.message, paced.opensAt)
  return { refusals, pick }
}

/** Every rule that keeps the candidate out, the first one first (`judge`); empty when `checkAdmission` admits it. */
export const admissionRefusals = (input: AdmissionInputs): Refusal[] => judge(input).refusals

/**
 * Whether a new lead may start now: the first rule of `judge` that says no, else the account it runs on.
 * Never spills: with every account closed the answer is to wait for the first opening. The caller decides again at every
 * claim, inside one transaction.
 */
export function checkAdmission(input: AdmissionInputs): Admission {
  const { refusals, pick } = judge(input)
  const [refusal] = refusals
  if (refusal) return { admit: false, refusal }
  if (!pick.picked) throw new Error('a closed pick is the window refusal')
  return { admit: true, account: pick.picked }
}

/**
 * The host's test line as the admission sees it. A lead costs little while it thinks and much while it tests, so the
 * steps waiting for a test slot are what more leads would lengthen.
 */
export interface TestLine {
  /** steps waiting for a slot */
  waiters: number
  /** steps running in a slot */
  holders: number
  /** the median of how long the waiters have waited so far */
  medianWaitMs: number
  /** how long a step takes: the median run of the last day's steps; null: none ran */
  stepMs: number | null
}

const minutes = (ms: number): string => `${Math.round(ms / 6000) / 10} min`

/**
 * No new lead while the test line is long: more steps wait than run, and half of them have already waited longer than a
 * step takes. Then the slots, not the count of leads, are the bottleneck, and another lead only adds to the line. It opens again
 * as soon as the line drains (fewer waiting than running, or the waits shorter than a step). Not a constant: both sides
 * are measured, the line now and the steps of the last day. A fix (`urgent`) and a lead that runs no test pass it.
 */
export function lineRefusal(line: TestLine): string | null {
  if (line.stepMs === null || line.waiters <= line.holders || line.medianWaitMs <= line.stepMs) return null
  return (
    `the test line is long: ${line.waiters} steps wait for a slot beside ${line.holders} running, half of them for over ` +
    `${minutes(line.medianWaitMs)}, longer than the ${minutes(line.stepMs)} a step takes (median of the last day)`
  )
}

/**
 * The lead aim's refusal: no lead more while as many run as the host takes (the woken leads ahead counted as running), and
 * none while neither of its signals (the test line, the load tripwire) is read (a missing reading admits nothing beyond what
 * runs). New leads and woken ones are refused by it alike. Null: the aim has room.
 */
export function aimRefusal(aim: LeadAimGate, signalRead: boolean): string | null {
  if (!signalRead)
    return `the lead aim: neither the test line nor the load is read, so no lead beyond the ${aim.running} running`
  const woken = aim.woken ?? 0
  const waiting = aim.waiting ?? 0
  const aside = aim.aside ?? 0
  if (aim.running - aside + woken + waiting < aim.target + (aim.extra ?? 0)) return null
  const ahead = woken > 0 ? `${woken} woken lead(s) wait for a place ahead, ` : ''
  const landed = waiting > 0 ? `${waiting} queued landing(s) count until their claim, ` : ''
  return (
    `the lead aim${aim.extra ? ` (and ${aim.extra} more for a repo whose tests run elsewhere)` : ''}: the host takes ${aim.target} leads by its test line, load and memory (one more after two minutes with all clear, none while the test slots are still short, and after memory trouble none up to the count it began at until 30 quiet minutes, 10 after a blip or a single swapout jump), ` +
    `${ahead}${landed}${aim.running} run${aside > 0 ? `, ${aside} of them not counted as their tests run elsewhere` : ''}`
  )
}

/**
 * The pace's refusal: no lead more while the pace's count (`LEAD_PACE_STARTS` unless set) started within the window (the woken leads ahead counted as
 * starting). Reported under the kind `aim`: the pace is the aim's. `opensAt` is when the starts that hold it have aged out;
 * null when the woken leads ahead hold it by themselves.
 */
export function paceRefusal(aim: LeadAimGate, now: Date): { message: string; opensAt: Date | null } | null {
  const pace = aim.pace ?? LEAD_PACE_STARTS
  if (!aim.started || pace === 0) return null
  const recent = aim.started
    .map((at) => at.getTime())
    .filter((at) => now.getTime() - at < LEAD_PACE_WINDOW_MS)
    .sort((a, b) => b - a)
  const woken = (aim.woken ?? 0) - (aim.wokenLandings ?? 0)
  if (recent.length + woken < pace) return null
  const oldest = recent[pace - woken - 1]
  const ahead = woken > 0 ? ` and ${woken} woken lead(s) wait ahead` : ''
  return {
    message: `the lead aim's pace: ${pace} leads start in ${LEAD_PACE_WINDOW_MS / 60_000} minutes, ${recent.length} did${ahead}`,
    opensAt: oldest === undefined ? null : new Date(oldest + LEAD_PACE_WINDOW_MS),
  }
}
