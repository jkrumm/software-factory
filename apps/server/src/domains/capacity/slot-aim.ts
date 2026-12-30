import { lineRefusal, type TestLine } from './admission.ts'
import { describeTrip, type LoadTrip, sustainedSwapoutMb } from './host.ts'

/**
 * How long memory shows no trouble before a memory episode is over and the lead aim may climb to the count it began at
 * again. Read from `factory.slot_shadow`, 2 to 5 December 2026: trouble came back 8, 11, 13, 16 and 29 minutes after it
 * ended, then 33 and over an hour (NL70). The slot aim forgets the count it was lowered from after the same stretch
 * without a new lowering (NL77).
 */
export const LEAD_MEMORY_QUIET_MS = 30 * 60_000
/**
 * The stretch after a blip (a level 2 that only took a test slot) and after a single jump (swapouts over the ceiling with
 * swap not growing and no level 4). Read from `factory.slot_shadow`, 8 to 22 December 2026: of 176 blip minutes 36 were
 * followed by real trouble (swap growing, swapouts, level 4) within 30 minutes, 25 of them within 9; past 10 quiet minutes
 * the rest is 7 %, what any half hour has (6 %) (NL79). Read from `factory.slot_shadow`, 15 to 29 December 2026: the five
 * single jumps were followed by trouble after 70, 90, 122, 467 and 1195 minutes, none within 30 (NL102).
 */
const LEAD_SHORT_QUIET_MS = 10 * 60_000
/** How long the host stays at pressure level 1 with swap steady before the aim adds a slot. */
export const AIM_QUIET_MS = 5 * 60_000
/**
 * The same, while the count is below the slots held when its episode began: two minute samples, less their jitter, or a
 * reading taken a few ms early costs a third minute (NL97).
 */
const AIM_BACK_QUIET_MS = 110_000
/** One quiet minute between two climbs once `AIM_QUIET_MS` have passed since the last trouble (NL99): one sample, less its jitter. */
const AIM_FAST_STEP_MS = 50_000
/** How far over the slots held and the callers waiting the count may climb (NL97). */
const AIM_MARGIN = 4
/** Samples (one a minute, newest first) the swap in use is judged over. */
export const SWAP_WINDOW = 5
/** Swap in use must rise by this many percentage points of RAM across the window to count as growing. */
const SWAP_GROWTH_PCT = 0.5

export interface AimState {
  /** the slots the aim allows, never under 1 */
  target: number
  /** since when the host has been quiet (level 1, swap steady); null while it is not */
  quietSince: Date | null
  /** the first quiet minute since the last trouble, which a climb does not restart; absent while the host is not quiet */
  calmSince?: Date
  /**
   * the count the aim bound at before it was lowered (the slots held then, `aimStep`), kept until it is back there or `LEAD_MEMORY_QUIET_MS` pass with no
   * new lowering; absent otherwise
   */
  depressedFrom?: number
  /** the last minute that lowered the count, kept as long as `depressedFrom` is */
  loweredAt?: Date
  /**
   * the last lowering by a level 2 alone (NL98): the count before it, and whether the count has gone back since.
   * Dropped by swap growing, swapouts and level 4; absent with no such lowering
   */
  blip?: { from: number; back: boolean }
}

export interface AimSignals {
  at: Date
  /** `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warning, 4 critical; null when unread */
  pressureLevel: number | null
  swapGrowing: boolean
  /**
   * a minute the aim judged in the five before this one read level 2 or higher: the count already stepped down for this
   * episode, which ends with five minutes without such a reading, the quiet that also earns a slot back
   */
  pressuredBefore: boolean
  load: number | null
  /** the load tripwire over the minute samples (`loadTrip`): no slot is added while it is tripped; null: too few samples */
  loadTrip: LoadTrip
  /** the load ceiling the tripwire is set at, for the reason's words */
  loadCeiling: number
  /** callers in line for a slot */
  waiters: number
  /** the steps holding a slot on the mini; absent: not read, so the count is lowered from itself and climbs without bound */
  holders?: number
  /** the base slots (`FACTORY_SLOTS`): an episode never starts below them, however few steps hold one; absent: 1 */
  base?: number
  /** the swapouts of the last 300 s are over their ceiling (`sustainedSwapoutMb`); absent: not over */
  swapouts?: boolean
  /**
   * the swap growth or swapouts read now are the ones the minute before already read, with nothing new since
   * (`sameMemoryEvent`); absent: new trouble
   */
  sameEvent?: boolean
  /**
   * the lead aim waits for this count to be back after memory trouble and a queued Issue waits for the lead aim
   * (`LeadAim.returnTo`): it counts as a waiter, or the count would never climb with no step in line; absent: not so
   */
  leadsHeld?: boolean
}

export interface AimStep {
  state: AimState
  reason: string
}

/** Whether swap in use grew over the newest samples (newest first): the newest reading is above the lowest of the older ones by the growth threshold. */
export function swapGrowing(samplesNewestFirst: readonly { swapUsedPct: number | null }[]): boolean {
  const window = samplesNewestFirst
    .slice(0, SWAP_WINDOW)
    .map((s) => s.swapUsedPct)
    .filter((pct): pct is number => pct !== null)
  const [newest, ...older] = window
  if (newest === undefined || older.length === 0) return false
  return newest - Math.min(...older) >= SWAP_GROWTH_PCT
}

/**
 * Whether the memory trouble of the newest sample (newest first) is the one the minute before already read: that
 * minute read growing swap or swapouts over the ceiling too, and since then swap in use has not risen and the last
 * minute's own swapout rate is under the ceiling. Both signals look back five samples, so one jump of swap reads as
 * trouble for four more minutes while the steps the first halving cut still hold their memory (NL69).
 */
export function sameMemoryEvent(
  samplesNewestFirst: readonly { at: Date; swapUsedPct: number | null; swapoutMbPer300s: number | null }[],
  swapoutCeilingMb?: number,
): boolean {
  const [newest, previous] = samplesNewestFirst
  if (!newest || !previous) return false
  const older = samplesNewestFirst.slice(1)
  const readBefore =
    swapGrowing(older) || (swapoutCeilingMb !== undefined && sustainedSwapoutMb(older, previous.at) > swapoutCeilingMb)
  const rose = newest.swapUsedPct !== null && previous.swapUsedPct !== null && newest.swapUsedPct > previous.swapUsedPct
  const swapping = swapoutCeilingMb !== undefined && (newest.swapoutMbPer300s ?? 0) > swapoutCeilingMb
  return readBefore && !rose && !swapping
}

/**
 * One minute of the aim: `aimMove`, and the count it bound at before it was first lowered, kept until it is back there or
 * the quiet stretch passes with no new lowering (the lead aim waits for it, `leadAimStep`). A count stored without the
 * time of its lowering starts its stretch now. The first lowering of such an episode starts from the slots in use, not from
 * a count far above them that trouble would have to halve down to what runs (NL97).
 */
export function aimStep(state: AimState, signals: AimSignals): AimStep {
  const { at, holders, pressureLevel } = signals
  const expired = state.loweredAt !== undefined && at.getTime() - state.loweredAt.getTime() >= LEAD_MEMORY_QUIET_MS
  const pending = expired ? undefined : state.depressedFrom
  const used = holders === undefined ? state.target : Math.min(state.target, Math.max(1, holders, signals.base ?? 1))
  const inUse = pending === undefined ? used : state.target
  const memory = pressureLevel === 4 || signals.swapGrowing || signals.swapouts === true
  // a level 2 alone takes one slot off once per episode, and again when the count has gone back since
  const blipCut =
    !memory && pressureLevel !== null && pressureLevel >= 2 && (!signals.pressuredBefore || state.blip?.back === true)
  const step = aimMove(state, signals, {
    pending,
    lowerFrom: Math.max(1, inUse),
    cutTo: blipCut ? Math.max(1, used - 1) : undefined,
  })
  const { target } = step.state
  // a count that has not gone back yet stays the one to go back to
  const before = state.blip?.back === false ? Math.max(state.blip.from, state.target) : state.target
  const blip = memory ? undefined : blipCut ? { from: before, back: false } : (step.state.blip ?? state.blip)
  if (blip) step.state.blip = blip
  const lowered = target < state.target
  const from = pending ?? (lowered ? inUse : undefined)
  if (from === undefined || target >= from) return step
  const loweredAt = lowered ? at : (state.loweredAt ?? at)
  return { ...step, state: { ...step.state, depressedFrom: from, loweredAt } }
}

/**
 * The count's own move, AIMD on the host's pressure: level 4 drops to one slot, growing swap or swapouts over the
 * ceiling halve the count once for each event (again only while swap still rises or the last
 * minute still swaps out over the ceiling, `sameMemoryEvent`), and a level 2 with neither takes one slot off the slots in
 * use, once per episode. After two quiet minutes the count goes back in one step to the count before that level 2, never
 * past the slots held and waiting plus `AIM_MARGIN` (NL98); a level 2 after that takes a slot off again. A level 2 alone
 * is mostly a blip of a minute or three on a host the owner's apps and the tenants fill, and halving on each one held two
 * slots under twelve leads (NL68). One more slot is added after five quiet
 * minutes, two below the count the episode began at, and never past the slots held and waiting plus `AIM_MARGIN` (that
 * count excepted), at level 1 with a waiter in line (or a lead held until the count is back, `leadsHeld`) and the load tripwire clear (a peak over the ceiling adds nothing to the
 * count's caution; minutes on end over it do). From `AIM_QUIET_MS` after the first quiet minute on, the count climbs one slot
 * each minute while a step waits, up to the same margin (NL99); any trouble starts that stretch again. There is no static ceiling: the tripwire and the slots in use are the
 * bounds. An unread pressure level holds the count and counts as not quiet.
 */
function aimMove(
  state: AimState,
  signals: AimSignals,
  episode: { pending: number | undefined; lowerFrom: number; cutTo: number | undefined },
): AimStep {
  const target = Math.max(1, state.target)
  const { pending, lowerFrom, cutTo } = episode
  const { at, pressureLevel } = signals
  if (pressureLevel === 4) return { state: { target: 1, quietSince: null }, reason: 'pressure level 4: down to 1 slot' }
  const pressured = pressureLevel !== null && pressureLevel >= 2
  if ((signals.swapGrowing || signals.swapouts) && signals.sameEvent)
    return {
      state: { target, quietSince: null },
      reason: 'no new swap since the last minute: held until the halving takes effect',
    }
  const halved = Math.max(1, Math.floor(lowerFrom / 2))
  if (signals.swapGrowing) return { state: { target: halved, quietSince: null }, reason: 'swap growing: halved' }
  if (signals.swapouts)
    return { state: { target: halved, quietSince: null }, reason: 'swapouts over the ceiling: halved' }
  if (cutTo !== undefined)
    return {
      state: { target: cutTo, quietSince: null },
      reason: `pressure level ${pressureLevel} with swap steady: one slot fewer`,
    }
  if (pressured)
    return {
      state: { target, quietSince: null },
      reason: `pressure level ${pressureLevel} again within 5 minutes: held at the count the episode stepped down to`,
    }
  if (pressureLevel === null) return { state: { target, quietSince: null }, reason: 'pressure not read: held' }

  const quietSince = state.quietSince ?? at
  const calmSince = state.calmSince ?? quietSince
  const quietMs = at.getTime() - quietSince.getTime()
  const quiet = (to: number, since: Date, reason: string): AimStep => ({
    state: { target: to, quietSince: since, calmSince },
    reason,
  })
  const { blip } = state
  // the load tripwire holds the return as it holds every climb
  if (blip?.back === false && quietMs >= AIM_BACK_QUIET_MS && signals.load !== null && !signals.loadTrip?.tripped) {
    const needed = signals.holders === undefined ? blip.from : signals.holders + signals.waiters + AIM_MARGIN
    const goal = Math.max(target, Math.min(blip.from, needed))
    return {
      state: { target: goal, quietSince: goal > target ? at : quietSince, calmSince, blip: { ...blip, back: true } },
      reason: `quiet 2 minutes after a level 2 alone: back from ${target} to ${goal}`,
    }
  }
  const back = pending !== undefined && target < pending
  const room = signals.holders === undefined || target < signals.holders + signals.waiters + AIM_MARGIN
  // past the margin only the way back climbs, at its own pace
  const fast = at.getTime() - calmSince.getTime() >= AIM_QUIET_MS && signals.waiters > 0 && (room || !back)
  const minutes = fast ? 1 : back ? 2 : 5
  const stepMs = fast ? AIM_FAST_STEP_MS : back ? AIM_BACK_QUIET_MS : AIM_QUIET_MS
  if (quietMs < stepMs)
    return quiet(target, quietSince, `quiet, waiting out ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`)
  if (signals.waiters === 0 && !signals.leadsHeld) return quiet(target, quietSince, 'quiet, nobody waits')
  if (!back && !room)
    return quiet(
      target,
      quietSince,
      `quiet, ${signals.holders} held and ${signals.waiters} waiting: no higher than ${AIM_MARGIN} over them`,
    )
  if (signals.load === null) return quiet(target, quietSince, 'quiet, load unread')
  if (signals.loadTrip?.tripped)
    return quiet(target, quietSince, `quiet, but ${describeTrip(signals.loadTrip, signals.loadCeiling)}`)
  return quiet(
    target + 1,
    at,
    `quiet ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} with ${signals.waiters > 0 ? 'a waiter' : 'a lead waiting for the slots'}: ${target} to ${target + 1}`,
  )
}

/** How long both signals stay clear before the lead aim adds a lead, and again after each one (a lead's burst shows within two samples). */
export const LEAD_AIM_STEP_MS = 2 * 60_000

/** The count of leads the host takes, and since when both signals have been clear (null while an episode is open). */
export interface LeadAim {
  target: number
  since: Date | null
  /** the count before memory trouble lowered it, kept while the slot aim is below its earlier count and still keeps it; absent otherwise */
  returnTo?: number
  /**
   * the memory episode: the leads running when it began, the last minute of trouble that counts for a single jump (a blip
   * counts too), and when its hold ends (`until`: 30 minutes past trouble that goes on, 10 past a single jump or a blip,
   * NL102). Absent: none.
   */
  episode?: { began: number; last: Date; until: Date }
}

export interface LeadAimSignals {
  at: Date
  /** the host's test line, as the admission judges it (`lineRefusal`); null: unread */
  tests: TestLine | null
  /** the load tripwire over the minute samples (`loadTrip`); null: unread (too few fresh samples) */
  loadTrip: LoadTrip
  loadCeiling: number
  /** leads running now: the claims held (a lead resumed from a wait takes its claim back and counts then) */
  running: number
  /** queued Issues that only the aim holds back (every other rule would let them in) */
  waiting: number
  /**
   * What the minute's host samples say of memory (the slot aim's own inputs). Level 4, swap still growing, the swapouts
   * of 300 s over their ceiling and a level 2 on which the slot aim lowered its count (`slotsCut`) count as trouble. A
   * level 2 that lowers nothing does not (NL56: it was a blip on 29 Nov while the kernel had 39 to 49 % free). Absent:
   * not read, which holds nothing back.
   */
  memory?: { pressureLevel: number | null; swapGrowing: boolean; swapouts: boolean; slotsCut?: boolean }
  /** the slot aim of the same minute, and the callers waiting for a test slot; absent: not read, which holds nothing back */
  slots?: { aim: AimState; waiters: number }
}

/** The words for memory trouble in the lead aim's reason; null when the samples show none. */
export function memoryTrouble(memory: LeadAimSignals['memory']): string | null {
  if (!memory) return null
  const signs = [
    ...(memory.pressureLevel === 4 ? ['memory pressure level 4'] : []),
    ...(memory.swapGrowing ? ['swap growing'] : []),
    ...(memory.swapouts ? ['swapouts over the ceiling'] : []),
    ...(memory.pressureLevel === 2 && memory.slotsCut ? ['pressure level 2 took test slots'] : []),
  ]
  return signs.length > 0 ? signs.join(' and ') : null
}

/** The slot aim's count before it was lowered, while it is still below it and keeps it; null once back or forgotten. */
const slotsBelow = (slots: LeadAimSignals['slots']): number | null => {
  const from = slots?.aim.depressedFrom
  return slots && from !== undefined && slots.aim.target < from ? from : null
}

/**
 * Why the lead aim may not add a lead while the slot aim is below its earlier count: the tests give way last. With steps
 * waiting it adds none; after memory trouble it does not get back to the count before even with nobody waiting.
 */
function slotHold(slots: LeadAimSignals['slots'], target: number, returnTo: number | undefined): string | null {
  const from = slotsBelow(slots)
  if (!slots || from === null) return null
  const where = `the slot aim is ${slots.aim.target} of ${from}`
  if (slots.waiters > 0) return `${where} with ${slots.waiters} steps waiting`
  if (returnTo !== undefined && target + 1 >= returnTo)
    return `${where}, and the count goes back to ${returnTo} only after it`
  return null
}

/** The stored memory episode while its hold has not ended: the hold is open only before `until`. */
function openAt(episode: LeadAim['episode'], at: Date): LeadAim['episode'] {
  return episode && at.getTime() < episode.until.getTime() ? episode : undefined
}

/** The stored memory episode while its hold has not ended. */
function pendingEpisode(state: LeadAim | null, at: Date): LeadAim['episode'] {
  return openAt(state?.episode, at)
}

/** The memory episode record as of this minute: opened or renewed by trouble. On a quiet minute it is the stored record, open only before `until` (`openAt`). */
function episodeAt(state: LeadAim | null, signals: LeadAimSignals): LeadAim['episode'] {
  const { at, memory } = signals
  const pending = pendingEpisode(state, at)
  if (memoryTrouble(memory) === null) return state?.episode
  // trouble within the 30 minutes before this minute, ended hold or not, is what a single jump is judged against (NL102)
  const stored = state?.episode
  const recent = stored !== undefined && at.getTime() - stored.last.getTime() < LEAD_MEMORY_QUIET_MS
  const began = (recent ? stored?.began : undefined) ?? signals.running
  const after = (ms: number) => new Date(at.getTime() + ms)
  if (memory?.pressureLevel === 4 || memory?.swapGrowing) return { began, last: at, until: after(LEAD_MEMORY_QUIET_MS) }
  // swapouts over the ceiling alone are a single jump, held 10 minutes; swapouts that follow trouble within 30 minutes go on (NL102)
  if (memory?.swapouts) return { began, last: at, until: after(recent ? LEAD_MEMORY_QUIET_MS : LEAD_SHORT_QUIET_MS) }
  // a blip holds 10 minutes past itself and never shortens the stretch it falls in (NL79)
  const hold = Math.max(pending?.until.getTime() ?? 0, at.getTime() + LEAD_SHORT_QUIET_MS)
  return { began, last: at, until: new Date(hold) }
}

/** Why the lead aim may not add a lead while a memory episode is pending: it stays under the count the episode began at. */
function episodeHold(episode: LeadAim['episode'], target: number, at: Date): string | null {
  if (!episode || target + 1 < episode.began) return null
  const minutes = Math.ceil((episode.until.getTime() - at.getTime()) / 60_000)
  return `memory trouble began at ${episode.began} leads, and the count stays under it for ${minutes} more quiet minutes`
}

/**
 * One minute of the lead aim: `leadAimMove`, held back by a pending memory episode (`episodeHold`) and by the slot aim
 * (`slotHold`), and the count it stood at before memory trouble, kept until the slot aim is back at its
 * earlier count or forgets it.
 */
export function leadAimStep(state: LeadAim | null, signals: LeadAimSignals): { state: LeadAim; reason: string } {
  const episode = episodeAt(state, signals)
  const step = leadAimMove(state, signals, openAt(episode, signals.at))
  const trouble = memoryTrouble(signals.memory) !== null
  const returnTo =
    slotsBelow(signals.slots) === null ? undefined : (state?.returnTo ?? (trouble ? state?.target : undefined))
  return {
    ...step,
    state: { ...step.state, ...(returnTo === undefined ? {} : { returnTo }), ...(episode ? { episode } : {}) },
  }
}

/**
 * The count's own move, over what binds a host that runs leads: its test line, its load and its memory
 * (`memoryTrouble`; the admission has its own memory guard on top). When the line turns long, the tripwire trips or
 * memory shows trouble, the count is one less than the leads running, never under one, once per episode; the episode ends
 * when the line and the load are read and clear and memory shows no trouble. Memory trouble steps down from the leads
 * running, never from the count's own value and never up: one less than runs when it opens a memory episode or a step-down
 * episode, and on every further minute of it no more than runs, so a count above the leads that hold the memory binds at
 * once, also in an episode the line or the load had opened. One lead is added after two clear minutes when the count binds (as many leads run as the aim allows) with a lead
 * the aim itself holds back in the queue. A minute with a signal unread holds the count and is not clear. The first
 * minute seeds the count at the leads running: the aim never starts above what the host was already taking. Leads already
 * running are never touched; the count gates new ones and woken ones (`checkAdmission`, `wakeHold`).
 */
function leadAimMove(
  state: LeadAim | null,
  signals: LeadAimSignals,
  episode: LeadAim['episode'],
): { state: LeadAim; reason: string } {
  const target = Math.max(1, state?.target ?? signals.running)
  const { at, tests, loadTrip: trip, running } = signals
  // a stored null is an open episode: the count already stepped down, and nothing since read both signals clear
  const open = state?.since === null
  const memory = memoryTrouble(signals.memory)
  const trouble = [
    ...(tests !== null && lineRefusal(tests) !== null ? ['the test line is long'] : []),
    ...(trip?.tripped ? [describeTrip(trip, signals.loadCeiling)] : []),
    ...(memory ? [memory] : []),
  ].join(' and ')
  if (trouble) {
    // a step-down episode opens, or a memory episode does (also in one the line or the load had opened)
    const first = !open || (memory !== null && pendingEpisode(state, at) === undefined)
    const fromRunning = Math.max(1, first ? running - 1 : running)
    // no step-down raises the count: more leads run than it allows where some passed it (a fix, the drill, a lead whose
    // tests run elsewhere), and trouble must not make their number the aim
    const down = Math.min(target, memory || first ? fromRunning : target)
    if (open && down === target)
      return { state: { target, since: null }, reason: `${trouble}: already stepped down, held` }
    return { state: { target: down, since: null }, reason: `${trouble}: ${running} leads run, down to ${down}` }
  }
  if (!tests || !trip) {
    const unread = [...(tests ? [] : ['the test line']), ...(trip ? [] : ['the load'])].join(' and ')
    // the clear time starts over, and an open episode stays open
    return { state: { target, since: open ? null : at }, reason: `${unread} not read: held` }
  }

  const since = state?.since ?? at
  if (at.getTime() - since.getTime() < LEAD_AIM_STEP_MS)
    return { state: { target, since }, reason: 'clear, waiting out 2 minutes' }
  // No ceiling: the count only grows while as many leads run as it allows, so it stays within one of the leads that run.
  if (running < target) return { state: { target, since }, reason: `clear, ${running} of ${target} leads run` }
  if (signals.waiting === 0) return { state: { target, since }, reason: 'clear, no queued lead waits for the aim' }
  const held = episodeHold(episode, target, at) ?? slotHold(signals.slots, target, state?.returnTo)
  if (held) return { state: { target, since }, reason: `clear, but ${held}: held` }
  return {
    state: { target: target + 1, since: at },
    reason: `clear 2 minutes, ${running} leads run: ${target} to ${target + 1}`,
  }
}
