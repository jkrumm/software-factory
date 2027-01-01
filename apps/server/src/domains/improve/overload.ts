import { scrub } from '../../kernel/scrub.ts'
import { FRESH_MS, MINUTE_GAP_MS } from './selfwatch.ts'
import type { CapacityMinute, ClassCpuWindow, Finding, PsRow, QueueReasonCount, SlotMinute } from './selfwatch-model.ts'

/**
 * The factory's own overload, as three conditions read from rows that already exist (the host samples with their capacity
 * facts and the slot minutes). Detection and evidence only: nothing here gates
 * admission, slots or a deploy. The evening of 2026-11-14 (load 200 twice, the Console 502) is what they are for.
 */

const iso = (date: Date): string => date.toISOString()
const oneLine = (text: string, max = 240): string => text.replace(/\s+/g, ' ').trim().slice(0, max)
const byTime = <T extends { at: Date }>(rows: readonly T[]): T[] =>
  [...rows].sort((a, b) => a.at.getTime() - b.at.getTime())

/** The newest unbroken run of consecutive minute samples that all satisfy `holds` (a gap past `MINUTE_GAP_MS` or a miss breaks it). */
function tailRun<T extends { at: Date }>(rows: readonly T[], holds: (row: T) => boolean): T[] {
  const run: T[] = []
  for (const row of byTime(rows)) {
    const previous = run[run.length - 1]
    if (!holds(row) || (previous !== undefined && row.at.getTime() - previous.at.getTime() > MINUTE_GAP_MS)) {
      run.length = 0
      if (!holds(row)) continue
    }
    run.push(row)
  }
  return run
}

const freshRun = (run: readonly { at: Date }[], now: Date): boolean => {
  const last = run[run.length - 1]
  return last !== undefined && now.getTime() - last.at.getTime() <= FRESH_MS
}

// ---- 11. load_over_ceiling --------------------------------------------------------------------------------------------------

/**
 * Bursts over the ceiling are the host's intended state (leads filled up to the aim, the load gate holding new steps): on
 * 2026-12-23 it was over in a third of a day's samples, never longer than 13 in a row and at most 35 of any 60 minutes.
 * A lead can act only on a load the gate and the aim do not bring down, so most of an hour must be over: a share of a window,
 * so that up to 12 minutes of dips in a sustained overload clear nothing.
 */
export const LOAD_WINDOW_MINUTES = 60
/** The minutes of that window that must be over; a sample that is missing or unread counts as not over. */
export const LOAD_OVER_SAMPLES = 48

export function loadOverCeilingFindings(
  minutes: readonly CapacityMinute[],
  rules: Pick<AdmissionRules, 'overLoad'>,
  now: Date,
): Finding[] {
  const ordered = byTime(minutes)
  if (!freshRun(ordered, now)) return []
  const since = now.getTime() - LOAD_WINDOW_MINUTES * 60_000
  const over = ordered.filter(
    (m) => m.at.getTime() > since && m.load !== null && m.loadCeiling !== null && rules.overLoad(m.load, m.loadCeiling),
  )
  const first = over[0]
  const newest = ordered[ordered.length - 1]
  if (!first || !newest || over.length < LOAD_OVER_SAMPLES) return []
  const peak = Math.max(...over.map((m) => m.load ?? 0))
  return [
    {
      kind: 'load_over_ceiling',
      subject: 'host',
      runSince: first.at,
      figure: Number(peak.toFixed(1)),
      title: 'Self-watch: the one-minute load of the host has been over the load ceiling for most of an hour',
      facts: [
        `the one-minute load was over the load ceiling in at least ${LOAD_OVER_SAMPLES} host samples of ${LOAD_WINDOW_MINUTES} minutes`,
      ],
      context: [
        `${over.length} samples over in the last ${LOAD_WINDOW_MINUTES} minutes, the first at ${iso(first.at)}: load ${newest.load?.toFixed(1) ?? 'unread'} now, ${peak.toFixed(1)} at most, ceiling ${newest.loadCeiling ?? 'unread'}`,
        `Now: ${iso(now)}`,
      ],
      reproduce: 'factory read host; factory read capacity-loop (minutes over the ceiling)',
    },
  ]
}

// ---- 12. slot_line ----------------------------------------------------------------------------------------------------------

/** More callers than this waiting for a test slot, not counting those an exclusive group holds back (`classWaiters`)... */
export const SLOT_WAITERS = 8
/** ...in this many consecutive minutes is a line that does not move. */
export const SLOT_WAIT_MINUTES = 15
/** A base slot empty while a caller waits, this many consecutive minutes; a minute the load tripwire held it, or only callers an exclusive group holds back waited, is not counted. */
export const SLOT_EMPTY_MINUTES = 5

/** The callers waiting for a test slot that minute, apart from those an exclusive group holds back (they wait for the group, not a slot). */
const slotWaiters = (m: SlotMinute): number => m.waiters - m.classWaiters

/**
 * The base slots callers were granted against that minute: `FACTORY_SLOTS`, or the aim's target when it is lower
 * (`app/capacity-slots.ts` hands `min(slots, aim)` to the grant rule, which then says "all N slots are busy").
 */
const grantBase = (m: SlotMinute): number => Math.min(m.liveSlots, m.aimSlots)

export function slotLineFindings(minutes: readonly SlotMinute[], now: Date): Finding[] {
  const found: Finding[] = []
  const waiting = tailRun(minutes, (m) => slotWaiters(m) > SLOT_WAITERS)
  const waitingLast = waiting[waiting.length - 1]
  if (waitingLast && waiting.length >= SLOT_WAIT_MINUTES && freshRun(waiting, now)) {
    const most = Math.max(...waiting.map(slotWaiters))
    found.push({
      kind: 'slot_line',
      subject: 'waiting',
      title: 'Self-watch: more than eight callers have waited for a test slot for fifteen minutes',
      facts: [`more than ${SLOT_WAITERS} callers waited for a test slot in ${SLOT_WAIT_MINUTES} consecutive minutes`],
      context: [
        `${waiting.length} minutes in a row since ${iso(waiting[0]?.at ?? waitingLast.at)}: ${slotWaiters(waitingLast)} waiting for a slot now (${waitingLast.classWaiters} more wait for an exclusive group), ${most} at most, ${waitingLast.holders} of ${grantBase(waitingLast)} base slots held`,
        `Now: ${iso(now)}`,
      ],
      reproduce: 'factory capacity get (the slot lines); factory slot list',
    })
  }
  const empty = tailRun(minutes, (m) => m.holders < grantBase(m) && m.waiters > m.classWaiters && !m.loadTripped)
  const emptyLast = empty[empty.length - 1]
  if (emptyLast && empty.length >= SLOT_EMPTY_MINUTES && freshRun(empty, now)) {
    found.push({
      kind: 'slot_line',
      subject: 'base_empty',
      title: 'Self-watch: a base test slot sits empty while callers wait',
      facts: [`a base test slot was empty while a caller waited in ${SLOT_EMPTY_MINUTES} consecutive minutes`],
      context: [
        `${empty.length} minutes in a row since ${iso(empty[0]?.at ?? emptyLast.at)}: ${emptyLast.holders} of ${grantBase(emptyLast)} base slots held, ${emptyLast.waiters} waiting`,
        `Now: ${iso(now)}`,
      ],
      reproduce: 'factory capacity get (the slot lines name the reason of each waiter)',
    })
  }
  return found
}

// ---- 13. gates_passed -------------------------------------------------------------------------------------------------------

/** The newest samples within this long of the newest one are looked at for a lead that was admitted past a gate. */
const GATE_WINDOW_MS = 10 * 60_000

/**
 * The admission rules, as the capacity layer holds them (`overLoad`, `overMemory` in `domains/capacity/host.ts`): passed in
 * by the app, so these conditions judge by the very comparisons admission makes and a changed rule moves both.
 */
export interface AdmissionRules {
  overLoad(load: number, ceiling: number): boolean
  /** The load tripwire: admission pulls back only when this many minute samples in a row, the oldest at most `spanMs` old, were over (`loadTrip`). */
  sustainedLoad: { samples: number; spanMs: number; liveAfterMs: number }
  overMemory(reading: AdmissionMemory): boolean
  /** The swapouts the gate holds against its ceiling: the minute samples of the window before `now` as one figure (`sustainedSwapoutMb`), so one burst minute is not over. */
  sustainedSwapoutMb(samples: readonly { at: Date; swapoutMbPer300s: number | null }[], now: Date): number
}

export interface AdmissionMemory {
  swapoutMbPer300s: number
  swapUsedPct: number
}

/** A lead admitted: an Issue's `admitted` event (an attempt begins). A resume of a waiting lead is no admission and has none. */
export interface Admission {
  at: Date
  issue: string
  /**
   * The load admission read when it decided (its `admitted` event), which no minute sample holds; absent or null (an event from before it was recorded, or a host
   * that read none): the sample after stands in for it.
   */
  load?: number | null
  /** The memory reading admission decided with, recorded as `load` is; absent or null: the minute samples stand in, read as the gate reads them. */
  memory?: AdmissionMemory | null
  /** the mini's rules it was not asked: all of them on a lead host, the load rule for a queued landing */
  exempt?: 'lead_host' | 'landing' | null
}

const loadOver = (m: CapacityMinute, rules: AdmissionRules): boolean =>
  m.load !== null && m.loadCeiling !== null && rules.overLoad(m.load, m.loadCeiling)
/**
 * Whether the load rule refused at `t`: admission reads the tripwire (`loadTrip`), the newest `samples` minute samples all over
 * their ceiling, never one peak, and the reading of the instant still over. A trip that admission holds after the load dipped under the
 * ceiling (`held`, released only at 3/4 of it) is not judged here: the finding names a lead admitted into a load over the
 * ceiling, which that rule refuses at every instant. With fewer fresh samples than that it falls back to the reading of the instant alone. The reading of the instant is
 * the one the admission recorded; for an admission that recorded none it is the sample after.
 */
function loadRuleRefused(
  ordered: readonly CapacityMinute[],
  t: number,
  after: CapacityMinute,
  admission: Admission,
  rules: AdmissionRules,
): boolean {
  const recorded = typeof admission.load === 'number' ? admission.load : null
  const instantOver =
    recorded === null
      ? loadOver(after, rules)
      : after.loadCeiling !== null && rules.overLoad(recorded, after.loadCeiling)
  if (!instantOver) return false
  const { samples, spanMs, liveAfterMs } = rules.sustainedLoad
  const upTo = ordered.filter((m) => m.at.getTime() <= t)
  const newestBefore = upTo[upTo.length - 1]
  // the reading admission took is the newest sample when the newest recorded one is old enough (`loadTrip` does the same)
  const live: CapacityMinute[] =
    recorded !== null && (!newestBefore || t - newestBefore.at.getTime() >= liveAfterMs)
      ? [{ ...after, at: admission.at, load: recorded }]
      : []
  const window = [...upTo, ...live].slice(-samples)
  const oldest = window[0]
  const unknown =
    window.length < samples || !oldest || t - oldest.at.getTime() > spanMs || window.some((m) => m.load === null)
  if (unknown)
    return recorded !== null || (window.length > 0 && loadOver(window[window.length - 1] as CapacityMinute, rules))
  return window.every((m) => loadOver(m, rules))
}

/**
 * The reading the memory rule is judged on: the one admission recorded. For an admission that recorded none: the lower swap
 * share of the samples either side and the swapouts of the window up to it, never one burst minute. Null: swap unread.
 */
function judgedMemory(
  ordered: readonly CapacityMinute[],
  before: CapacityMinute,
  after: CapacityMinute,
  admission: Admission,
  rules: AdmissionRules,
): AdmissionMemory | null {
  if (admission.memory) return admission.memory
  if (before.swapUsedPct === null || after.swapUsedPct === null) return null
  const t = admission.at.getTime()
  return {
    swapUsedPct: Math.min(before.swapUsedPct, after.swapUsedPct),
    swapoutMbPer300s: rules.sustainedSwapoutMb(
      ordered.filter((m) => m.at.getTime() <= t),
      admission.at,
    ),
  }
}

/**
 * More leads working than the admission rules allow, judged per admission (an `admitted` event; a lead that resumes from a
 * wait takes its claim again without these gates and is no admission). Each is set against the host samples on either side
 * of it, within `MINUTE_GAP_MS`: it passed the load rule when the tripwire admission reads (the load over its ceiling in each
 * of the newest 5 minute samples, and over in the reading admission recorded, or in the sample after for an admission that recorded none) held, not for one or two minutes over it, which the rule lets
 * through by design; the memory rule on the reading `judgedMemory` names. Judged over the ten minutes
 * before the newest sample; one signal, the passed gates are its facts. An admission the mini's rules did not hold (`exempt`)
 * passed none of them.
 */
export function gatesPassedFindings(
  minutes: readonly CapacityMinute[],
  admissions: readonly Admission[],
  rules: AdmissionRules,
  now: Date,
): Finding[] {
  const ordered = byTime(minutes)
  const newest = ordered[ordered.length - 1]
  if (!newest || now.getTime() - newest.at.getTime() > FRESH_MS) return []
  const facts: string[] = []
  const context: string[] = []
  const passed: { load?: string; memory?: string } = {}
  for (const admission of byTime(admissions)) {
    if (newest.at.getTime() - admission.at.getTime() > GATE_WINDOW_MS) continue
    if (admission.exempt === 'lead_host') continue
    const t = admission.at.getTime()
    const before = [...ordered].reverse().find((m) => m.at.getTime() <= t)
    const after = ordered.find((m) => m.at.getTime() >= t)
    if (!before || !after || t - before.at.getTime() > MINUTE_GAP_MS || after.at.getTime() - t > MINUTE_GAP_MS) continue
    const memory = judgedMemory(ordered, before, after, admission, rules)
    const seen = `${admission.issue} admitted at ${iso(admission.at)}: load ${(typeof admission.load === 'number' ? admission.load : after.load)?.toFixed(1) ?? 'unread'}${typeof admission.load === 'number' ? ' at admission' : ''} (ceiling ${after.loadCeiling ?? 'unread'}), swap ${memory?.swapUsedPct ?? 'unread'}%, swapouts ${memory?.swapoutMbPer300s ?? 'unread'} MiB/300s${admission.memory ? ' at admission' : ' over the window'}, ${after.leads ?? 'unread'} leads`
    if (admission.exempt !== 'landing' && loadRuleRefused(ordered, t, after, admission, rules)) passed.load ??= seen
    if (memory && rules.overMemory(memory)) passed.memory ??= seen
  }
  if (passed.load) {
    facts.push('a lead was admitted while the load was over its ceiling')
    context.push(`load rule: ${passed.load}`)
  }
  if (passed.memory) {
    facts.push('a lead was admitted while swap was over its ceiling')
    context.push(`memory rule: ${passed.memory}`)
  }
  if (facts.length === 0) return []
  return [
    {
      kind: 'gates_passed',
      subject: 'host',
      title: 'Self-watch: leads were admitted past the admission gates',
      facts,
      context: [...context, `Now: ${iso(now)}`],
      reproduce: 'factory read host (leads, load, load ceiling per minute); factory queue order; factory capacity get',
    },
  ]
}

/** The kinds of a pass that need the evidence block (`overloadEvidence`). */
export const OVERLOAD_KINDS: ReadonlySet<string> = new Set(['load_over_ceiling', 'slot_line', 'gates_passed'])

// ---- the evidence -----------------------------------------------------------------------------------------------------------

/** The program of a command line; a postgres backend retitles itself `postgres: <role> <db> …`, so a trailing colon goes. */
const program = (command: string): string => ((command.split(/\s+/)[0] ?? '').split('/').pop() ?? '').replace(/:$/, '')

/** Which of the processes the control plane's priority is compared across a row is, if any. */
function roleOf(row: PsRow, serverPid: number): 'server' | 'door' | 'postgres' | 'lead' | null {
  if (row.pid === serverPid) return 'server'
  if (/\bapps\/door\//.test(row.command)) return 'door'
  const name = program(row.command)
  if (name === 'postgres' || name === 'postmaster') return 'postgres'
  if (name === 'claude') return 'lead'
  return null
}

const ROLES = ['server', 'door', 'postgres', 'lead'] as const
const PRIORITY_LABEL = {
  server: 'the server',
  door: 'the door',
  postgres: 'postgres',
  lead: "a lead's claude",
} as const

/** One line: the scheduling priority of the control plane against a lead's process (a launchd job that ran throttled was cause one). */
export function priorityLine(rows: readonly PsRow[], serverPid: number): string {
  const parts = ROLES.map((role) => {
    const mine = rows.filter((row) => roleOf(row, serverPid) === role)
    if (mine.length === 0) return `${PRIORITY_LABEL[role]}: not found`
    const priorities = [...new Set(mine.map((row) => row.pri))].sort((a, b) => a - b).join('/')
    return `${PRIORITY_LABEL[role]}: ${priorities}${mine.length > 1 ? ` (${mine.length} processes)` : ''}`
  })
  return `Scheduling priority (ps -o pri, a higher number is scheduled sooner): ${parts.join('; ')}`
}

const BUSIEST = 15
/** The class and repo groups the CPU line names. */
const CPU_GROUPS = 6

/**
 * Whose work the load is: the CPU of each class and repo over the host minutes of the window, as cores (CPU time over the
 * window). One parallel build is a dozen rows in the busiest-processes list but one group here, and a `lead` group is work
 * no test slot saw, a `step` group is one a slot admitted. The host loop samples once a minute and counts each process's CPU since
 * the previous sample (its whole time when first seen) plus that of its children that ended since, so a process that starts and
 * exits between two samples shows only through its parent, and
 * the kernel's time shows only as far as `top` prints a TIME for `kernel_task` (the system group): read the groups as a ranking,
 * not a total, and the second line (`cpuAccountingLine`) for how much of the load they leave out.
 */
function cpuLine(window: ClassCpuWindow | null): string {
  if (!window || window.minutes === 0 || window.rows.length === 0)
    return '- CPU by class and repo: no host minutes read'
  const groups = [...window.rows]
    .sort((a, b) => b.cpuMs - a.cpuMs)
    .slice(0, CPU_GROUPS)
    .map(
      (row) =>
        `${row.class}${row.repo ? ` ${row.repo}` : ''} ${Math.round((row.cpuMs / (window.minutes * 60_000)) * 10) / 10} cores`,
    )
  return `- CPU by class and repo over the last ${window.minutes} host minutes (sampled once a minute, a ranking): ${groups.join(', ')}`
}

/**
 * The host's busy CPU against what the per-process groups account for, over the minutes that carry both: busy cores from the `top` header (100 minus idle,
 * of all cores), the user and system split, the cores the sampled processes took, and the remainder. The remainder is what
 * a once-a-minute sample cannot name (processes that ended unseen and whose parent ended too, and kernel time); a system share that dominates it points at the kernel, a user share at churn.
 */
export function cpuAccountingLine(window: ClassCpuWindow | null, cores: number | undefined): string {
  const host = window?.host
  // the split and the groups are read over the same host minutes; a window with no class CPU has no groups to net against (the first snapshot after a restart has none)
  if (!window || !host || window.minutes === 0 || window.rows.length === 0)
    return '- CPU accounting: no host CPU split read'
  const busyPct = Math.max(0, 100 - host.idlePct)
  const split = `host ${Math.round(busyPct)}% busy (user ${Math.round(host.userPct)}%, system ${Math.round(host.sysPct)}%, idle ${Math.round(host.idlePct)}%) over ${host.samples} host minutes`
  if (cores === undefined || cores <= 0)
    return `- CPU accounting: ${split}; the core count is unknown, so the remainder is not computed`
  const attributed = window.rows.reduce((sum, row) => sum + row.cpuMs, 0) / (Math.max(window.minutes, 1) * 60_000)
  const busy = (busyPct / 100) * cores
  const remainder = Math.max(0, busy - attributed)
  const share = busy > 0 ? Math.round((remainder / busy) * 100) : 0
  return `- CPU accounting: ${split} = ${Math.round(busy * 10) / 10} of ${cores} cores; the sampled processes account for ${Math.round(attributed * 10) / 10} cores, ${Math.round(remainder * 10) / 10} cores (${share}%) are unattributed (processes that ended unseen with their parents, kernel time)`
}

const SLOT_LINES_LISTED = 12

export interface EvidenceInputs {
  now: Date
  /** `slotLines(rows, now)`: a held slot past half its limit, and a waiter with its reason */
  slotLines: readonly string[]
  /** `slotHoldLines` since the first over-ceiling sample of the load window; absent: no load finding in this pass, or the ledger was not read */
  holdLines?: readonly string[]
  queue: readonly QueueReasonCount[]
  /** `classCpu`: the CPU by class and repo over the newest host minutes; null: not read */
  cpu: ClassCpuWindow | null
  /** the newest host sample with its capacity facts; null: none */
  host: CapacityMinute | null
  /** the host's cores, for the CPU accounting; absent: the remainder is not computed */
  cores?: number
  /** `ps`'s output, or why it was not read */
  ps: { rows: PsRow[] } | { failure: string }
  serverPid: number
  /** the last deploy lines, or why `deploys.log` was not read */
  deployLines: { lines: readonly string[] } | { failure: string }
}

const figure = (value: number | null, unit = ''): string =>
  value === null ? 'unread' : `${Math.round(value * 10) / 10}${unit}`

/**
 * What a lead needs to find the cause instead of the symptom: the slot lines with their reasons, the queue by reason, the
 * host's memory, compressor and swap, the CPU by class and repo, the busiest processes with their scheduling priority, the priority of the server, the
 * door and Postgres against a lead's process, and the last deploy lines. Read when a signal is filed, never hashed.
 */
export function overloadEvidence(input: EvidenceInputs): string[] {
  const lines: string[] = ['Evidence at the time of filing:']

  lines.push(`- Test slot lines (${input.slotLines.length}):${input.slotLines.length === 0 ? ' none' : ''}`)
  for (const line of input.slotLines.slice(0, SLOT_LINES_LISTED)) lines.push(`- slot line: ${oneLine(scrub(line))}`)
  if (input.slotLines.length > SLOT_LINES_LISTED)
    lines.push(`- slot lines: and ${input.slotLines.length - SLOT_LINES_LISTED} more`)

  lines.push(
    input.queue.length === 0
      ? '- Queue by reason: nothing queued'
      : `- Queue by reason: ${input.queue
          .map(
            (q) =>
              `${q.kind} ${q.count} (oldest ${Math.max(0, Math.round((input.now.getTime() - q.since.getTime()) / 60_000))} min)`,
          )
          .join(', ')}`,
  )

  const host = input.host
  lines.push(
    host
      ? `- Host at ${iso(host.at)}: load ${figure(host.load)} (ceiling ${figure(host.loadCeiling)}), leads ${figure(host.leads)}, memory used ${figure(host.memoryUsedPct, '%')}, compressor ${figure(host.compressorMib, ' MiB')}, swap ${figure(host.swapUsedPct, '%')}, swapouts ${figure(host.swapoutMbPer300s, ' MiB/300s')}, pressure level ${figure(host.pressureLevel)}`
      : '- Host: no sample',
  )

  lines.push(cpuLine(input.cpu), cpuAccountingLine(input.cpu, input.cores))

  if ('failure' in input.ps) {
    lines.push(`- Processes: not read: ${oneLine(input.ps.failure)}`)
  } else {
    const rows = input.ps.rows
    const busiest = [...rows].sort((a, b) => b.pcpu - a.pcpu || a.pid - b.pid).slice(0, BUSIEST)
    lines.push(`- The ${busiest.length} busiest processes of ${rows.length} by CPU:`)
    for (const row of busiest)
      lines.push(
        `- process pid=${row.pid} pri=${row.pri} cpu=${row.pcpu}% rss=${row.rssMib}MiB cmd=${oneLine(scrub(row.command), 140)}`,
      )
    lines.push(`- ${priorityLine(rows, input.serverPid)}`)
  }

  if ('failure' in input.deployLines) {
    lines.push(`- Last deploy lines: not read: ${oneLine(input.deployLines.failure)}`)
  } else {
    lines.push(`- Last deploy lines:${input.deployLines.lines.length === 0 ? ' none read' : ''}`)
    for (const line of input.deployLines.lines) lines.push(`- deploy log: ${oneLine(scrub(line), 200)}`)
  }
  // last, as the longest section; never cut here, `slotHoldLines` bounds it and counts what it leaves out
  for (const line of input.holdLines ?? []) lines.push(`- ${scrub(line).replace(/\s+/g, ' ')}`)
  return lines
}
