import type { MachineEntry, MachinesModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { RemoteProbeAnswer } from '../domains/capacity/ports.ts'
import {
  diskFullWhy,
  idleCores,
  isStepHost,
  macIdleCores,
  MINI,
  SAMPLE_MAX_AGE_MS,
  STEP_LOAD_PER_CORE,
  type HostLeads,
  type StepHostKind,
  WAITER_TTL_MS,
} from '../kernel/step-hosts.ts'
import type { HostLinkState } from '../kernel/host-link.ts'
import { boundedRead } from './bounded.ts'
import { stepProject } from './throughput-redact.ts'
import { isWorkRepo, type OpenProject } from './work.ts'

/** A step host not heard from for this long is off: its probe runs only while something asks (a slot call, this read). */
const MACHINE_SEEN_MS = 10 * 60_000

/** A configured step host as its probe last saw it. */
export interface StepHostReading {
  name: string
  kind: StepHostKind
  /** null: no probe has answered since the server started */
  answer: RemoteProbeAnswer | null
  /** the memory stall (percent) above which the placement sends no step there */
  memoryPressureLine: number
  /** null: it takes no lead */
  leads: HostLeads | null
  /** the link to a host that takes leads; null: none */
  link: HostLinkState | null
}

type Pressure = MachineEntry['usage']['memoryPressure']

const Sample = z.object({
  memory_used_pct: z.number().nullable(),
  swap_used_pct: z.number().nullable(),
  pressure_level: z.number().nullable(),
  cpu_user_pct: z.number().nullable(),
  cpu_sys_pct: z.number().nullable(),
})

const SlotRow = z.object({
  name: z.string(),
  host: z.string().nullable(),
  slot: z.number().nullable(),
  leased_until: z.date().nullable(),
  seen_at: z.date(),
})

const Aim = z.object({ target: z.number() })

const Seen = z.object({ host: z.string(), at: z.date() })
const LeadRow = z.object({ host: z.string().nullable(), issue_id: z.string(), running: z.boolean() })

export type SlotStep = Pick<z.infer<typeof SlotRow>, 'name' | 'host' | 'slot' | 'leased_until' | 'seen_at'>

/** The slot rows of one machine: the steps that hold a slot and those that still wait for one. */
export function slotRowsOn<Row extends SlotStep>(rows: readonly Row[], name: string, now: Date) {
  const on = rows.filter((row) => (isStepHost(row.host) ? row.host : MINI) === name)
  return {
    running: on.filter((row) => row.slot !== null && (row.leased_until?.getTime() ?? 0) >= now.getTime()),
    waiting: on.filter((row) => row.slot === null && row.seen_at.getTime() >= now.getTime() - WAITER_TTL_MS),
  }
}

const round = (n: number): number => Math.round(n * 10) / 10
const pct = (part: number, whole: number): number | null => (whole > 0 ? round((part / whole) * 100) : null)

const miniPressure = (level: number | null): Pressure =>
  level === 1 ? 'normal' : level === 2 ? 'warning' : level === 4 ? 'critical' : null

/** The MacBook's word: its runner status names the reason it serves nothing, and `in-use` when he works on it. */
function presenceOf(offer: RemoteProbeAnswer['offer']): MachineEntry['presence'] {
  if (!offer) return 'idle'
  const reasons = offer.reasons ?? []
  if (!offer.serving) return reasons.includes('away') ? 'away' : 'off'
  return offer.why.includes('in-use') ? 'in_use' : 'idle'
}

/** What a machine read says of a MacBook whose own figures were not read. */
const MAC_UNREAD = "the Mac's own load and busy share could not be read"
const MAC_DISK_UNREAD = "the free space of the Mac's own disk could not be read"

/**
 * The load, cores and busy share a host is shown and sampled by: a MacBook's are its Mac's, never its VM's, and are
 * absent while the Mac's could not be read.
 */
export function loadOf(reading: RemoteProbeAnswer['reading']): { load?: number; cores?: number; busyPct?: number } {
  const { mac } = reading
  if (mac === undefined) return { load: reading.load1, cores: reading.cores, busyPct: reading.cpuBusyPct }
  return mac === null ? {} : { load: mac.load1, cores: mac.cores, busyPct: mac.cpuBusyPct }
}

/** That no core is idle (under 1), naming the side of a MacBook that is full: its Mac, or its steps VM. */
function noIdleCoreWhy(reading: RemoteProbeAnswer['reading'], now: Date): string {
  const onMac = macIdleCores({ reading, holders: [], now })
  if (reading.mac && onMac !== undefined && onMac < 1) return 'no idle core on the Mac'
  return reading.mac === undefined ? 'no idle core' : 'no idle core in its steps VM'
}

/** The words for the lines a running machine is over; none: available. */
function judged(input: { load: number | null; ceiling: number | null; pressure: Pressure; more?: string | null }) {
  const { load, ceiling, pressure } = input
  const reasons = [
    load !== null && ceiling !== null && load > ceiling
      ? `load ${round(load)} is over its ceiling of ${ceiling}`
      : null,
    pressure === 'warning' || pressure === 'critical' ? `memory pressure is ${pressure}` : null,
    input.more ?? null,
  ].filter((reason) => reason !== null)
  return reasons.length === 0
    ? { state: 'available' as const, reason: null }
    : { state: 'constrained' as const, reason: reasons.join('; ') }
}

function stepHostEntry(input: {
  host: StepHostReading
  now: Date
  stored: Date | null
  steps: Pick<MachineEntry['steps'], 'running' | 'waiting'>
  /** the Issues with a lead on it */
  issues: readonly string[]
  /** how many of them have a lead running */
  running: number
}): MachineEntry {
  const { host, now, stored, steps } = input
  const { answer, leads, link } = host
  const answered = answer?.reading.at ?? null
  const last = [answered, stored].reduce<Date | null>((a, b) => (b !== null && (a === null || b > a) ? b : a), null)
  const base = {
    name: host.name,
    role: host.kind === 'runner-mode' ? ('runner-mode' as const) : ('step-host' as const),
    lastContactAt: last?.toISOString() ?? null,
    presence: host.kind === 'runner-mode' ? ('off' as const) : null,
    leads: leads && {
      atMost: leads.atMost,
      projects: [...leads.projects],
      accounts: [...leads.accounts],
      seats: leads.seats && [...leads.seats],
      silenceMinutes: leads.silenceMinutes,
      issues: [...input.issues],
      link: link && { up: link.up, since: link.since.toISOString() },
    },
    leadSeats: leads && { running: input.running, atMost: leads.atMost },
  }
  const offered = answer?.offer?.offered ?? null
  const rests = answer?.offer?.rests
  const blank = {
    ...base,
    state: 'off' as const,
    usage: { cpuBusyPct: null, memoryUsedPct: null, memoryPressure: null },
    load: null,
    loadCeiling: null,
    swapUsedPct: null,
    steps: { ...steps, slots: null },
  }
  if (answer === null) return { ...blank, reason: 'no probe has answered since the server started' }
  const age = now.getTime() - answer.reading.at.getTime()
  if (age > MACHINE_SEEN_MS) return { ...blank, reason: `no answer for ${Math.round(age / 60_000)} min` }
  // a host that says it does not serve gives no figures of its load: the reading beside that word is a placeholder
  if (answer.offer && !answer.offer.serving)
    return {
      ...blank,
      presence: host.kind === 'runner-mode' ? presenceOf(answer.offer) : null,
      reason: rests ?? `not serving steps: ${answer.offer.why}`,
      ...(rests === undefined ? {} : { resting: true }),
      steps: { ...steps, slots: 0 },
    }
  const { reading } = answer
  const stall = reading.memoryPressure
  // placement's cores rule for the smallest step: beside a running one, it needs a core that is idle
  const busyOut = steps.running.length > 0 && idleCores({ reading, holders: [], now }) < 1
  const shown = loadOf(reading)
  const load = shown.load ?? null
  const loadCeiling = shown.cores === undefined ? null : STEP_LOAD_PER_CORE * shown.cores
  // the MacBook's line is 0 or 100 (its kernel at critical): below that it says nothing of normal against warning
  const pressure: Pressure =
    stall === null
      ? null
      : host.kind === 'runner-mode'
        ? stall > 0
          ? 'critical'
          : null
        : stall > host.memoryPressureLine
          ? 'warning'
          : 'normal'
  const verdict = judged({
    load,
    ceiling: loadCeiling,
    pressure,
    more:
      [
        busyOut ? noIdleCoreWhy(reading, now) : null,
        offered === 0 ? (rests ?? `it offers no step slot: ${answer.offer?.why}`) : null,
        diskFullWhy(reading),
      ]
        .filter((why) => why !== null)
        .join('; ') || null,
  })
  return {
    ...base,
    presence: host.kind === 'runner-mode' ? presenceOf(answer.offer) : null,
    ...verdict,
    ...(rests === undefined ? {} : { resting: true }),
    // no line is crossed by a figure that was not read, so the state stays; the words say why the figures are missing
    reason:
      [
        verdict.reason,
        reading.mac === null ? MAC_UNREAD : null,
        reading.macDiskFreeBytes === null ? MAC_DISK_UNREAD : null,
      ]
        .filter((why) => why !== null)
        .join('; ') || null,
    usage: {
      cpuBusyPct: shown.busyPct ?? null,
      memoryUsedPct: pct(reading.ramMib - reading.availableMib, reading.ramMib),
      memoryPressure: pressure,
    },
    load,
    loadCeiling,
    swapUsedPct: reading.swapUsedMib === undefined ? null : pct(reading.swapUsedMib, reading.ramMib),
    steps: { ...steps, slots: offered },
  }
}

/**
 * Every machine that runs work, the mini first: CPU and memory as one pair, load against its ceiling, the steps on it and
 * the steps waiting for it. The mini's figures are its newest minute sample with the load read now; a step host's are its
 * probe's.
 */
export async function readMachines(
  sql: SQL,
  input: {
    now: Date
    mini: { load: number | null; loadCeiling: number | null; slots: number | null }
    hosts: readonly StepHostReading[]
  },
): Promise<MachinesModel> {
  const { now, mini } = input
  const found = await boundedRead(sql, 5_000, async (tx) => {
    const samples: unknown[] = await tx`
      SELECT factory.share_pct(memory_used_bytes, ram_bytes) AS memory_used_pct,
        factory.share_pct(swap_used_bytes, ram_bytes) AS swap_used_pct, pressure_level, cpu_user_pct, cpu_sys_pct
      FROM factory.host_samples WHERE at >= ${new Date(now.getTime() - SAMPLE_MAX_AGE_MS)} AND at <= ${now}
      ORDER BY at DESC LIMIT 1`
    const slots: unknown[] = await tx`
      SELECT name, host, slot, leased_until, seen_at FROM factory.capacity_slots ORDER BY requested_at, name`
    // what a probe stored outlives a restart: the last contact of a host that has not answered this process yet
    const seen: unknown[] = await tx`SELECT host, max(at) AS at FROM factory.remote_samples GROUP BY host`
    // the aim caps what the mini runs at once, as the grant reads it
    const aims: unknown[] = await tx`SELECT target FROM factory.slot_aim`
    const leads: unknown[] = await tx`
      SELECT a.host, a.issue_id, a.started_at IS NOT NULL AND a.dormant_at IS NULL AS running
      FROM factory.lead_attempts a JOIN factory.issues i ON i.id = a.issue_id AND i.attempt = a.attempt
      WHERE a.gone_at IS NULL AND i.state NOT IN ('queued', 'closed') AND NOT EXISTS (
        SELECT 1 FROM factory.lead_finalizations f
        WHERE f.issue_id = a.issue_id AND f.attempt = a.attempt AND (f.terminals_at IS NOT NULL OR f.done_at IS NOT NULL))
      ORDER BY a.first_try_at, a.issue_id`
    return { samples, slots, seen, aims, leads }
  })
  const sample = found.samples[0] === undefined ? null : Sample.parse(found.samples[0])
  const aim = found.aims[0] === undefined ? null : Aim.parse(found.aims[0]).target
  const miniSlots = mini.slots === null ? null : Math.max(1, aim ?? mini.slots)
  const rows = found.slots.map((row) => SlotRow.parse(row))
  const stored = new Map(found.seen.map((raw) => Seen.parse(raw)).map((row) => [row.host, row.at]))
  const leadRows = found.leads.map((row) => LeadRow.parse(row))
  // a null host is the mini's
  const issuesOn = (host: string | null) => [
    ...new Set(leadRows.filter((row) => row.host === host).map((row) => row.issue_id)),
  ]
  const runningOn = (host: string | null) =>
    new Set(leadRows.filter((row) => row.host === host && row.running).map((row) => row.issue_id)).size
  const stepsOn = (name: string) => {
    const on = slotRowsOn(rows, name, now)
    return { running: on.running.map((row) => row.name), waiting: on.waiting.map((row) => row.name) }
  }
  const pressure = miniPressure(sample?.pressure_level ?? null)
  const user = sample?.cpu_user_pct ?? null
  const sys = sample?.cpu_sys_pct ?? null
  const factory: MachineEntry = {
    name: MINI,
    role: 'factory',
    ...judged({ load: mini.load, ceiling: mini.loadCeiling, pressure }),
    usage: {
      cpuBusyPct: user === null || sys === null ? null : round(user + sys),
      memoryUsedPct: sample?.memory_used_pct ?? null,
      memoryPressure: pressure,
    },
    load: mini.load,
    loadCeiling: mini.loadCeiling,
    swapUsedPct: sample?.swap_used_pct ?? null,
    steps: { ...stepsOn(MINI), slots: miniSlots },
    // this process answering is its contact
    lastContactAt: now.toISOString(),
    presence: null,
    leads: null,
    leadSeats: { running: runningOn(null), atMost: null },
  }
  return {
    at: now.toISOString(),
    machines: [
      factory,
      ...input.hosts.map((host) =>
        stepHostEntry({
          host,
          now,
          stored: stored.get(host.name) ?? null,
          steps: stepsOn(host.name),
          issues: issuesOn(host.name),
          running: runningOn(host.name),
        }),
      ),
    ],
  }
}

/** The list as anyone but the owner and the orchestrator reads it: a work repo's step is named only as one. */
export function redactMachines(model: MachinesModel, open: readonly OpenProject[]): MachinesModel {
  // a name that does not start with an open project is hidden, whatever it is: nothing of a work repo gets out
  const names = (steps: readonly string[]) =>
    steps.map((step) => (isWorkRepo(stepProject(step), open) ? 'a work step' : step))
  return {
    ...model,
    machines: model.machines.map((machine) => ({
      ...machine,
      steps: { ...machine.steps, running: names(machine.steps.running), waiting: names(machine.steps.waiting) },
      leads: machine.leads && {
        ...machine.leads,
        projects: machine.leads.projects.filter((project) => !isWorkRepo(project, open)),
        accounts: null,
      },
    })),
  }
}
