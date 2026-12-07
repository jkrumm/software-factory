import { PacketModel, PACKET_TOKEN_CAP } from '@software-factory/contract'
import type { SQL } from 'bun'
import type { CapacityState } from './app/capacity-view.ts'
import { packetTeamFacts } from './app/team-packet.ts'
import { type ShiftPacket, wakePacket } from './app/team-shifts.ts'
import { groupKeyOf } from './domains/errands/match.ts'
import type { MemberName } from './kernel/events.ts'
import { err, ok, portError, type Result } from './kernel/result.ts'
import type { QueueReasons } from './read/flow.ts'
import type { StepHostReading } from './read/machines.ts'
import { type PacketCapacity, readQueueManagerPacket } from './read/packet-queue-manager.ts'
import { renderPacket } from './read/packet.ts'
import type { PulseHost, SlotsReading } from './read/pulse.ts'
import type { SeatTable } from './read/seats.ts'
import { readTeamFacts } from './read/team.ts'

/**
 * A team member's packet, composed for `GET /v1/packet/:member` and for the shift runner: the team record folded by
 * `app/team-packet.ts`, the sections read by `read/`. No model is called and nothing is written.
 */

export interface PacketDeps {
  sql: SQL
  now: () => Date
  /** shifts a member may begin in a day (`config/team.json`) */
  cap: number
  /** `config/team.json` `weeklyBudgetUsd` */
  weeklyBudgetUsd?: Partial<Record<MemberName, number>>
  queueReasons?: () => Promise<QueueReasons | null>
  machine?: () => Promise<PulseHost | null>
  slots?: () => Promise<SlotsReading | null>
  capacity?: () => Promise<CapacityState | null>
  stepHostReadings?: () => Promise<readonly StepHostReading[]>
  miniSlots?: number
  longWaitMs?: number
  seatTable?: SeatTable
  epoch?: Date | null
}

export type PacketError = { kind: 'no_packet' | 'invalid_since'; detail: string }

export type PacketRead = (input: {
  member: string
  since?: string | undefined
  shift?: Parameters<ShiftPacket>[0]
}) => Promise<Result<PacketModel, PacketError>>

/** The members with a packet; the Basalt Maintainer's is row tm-packet-bm. */
const BUILT: MemberName = 'queue-manager'

function capacityOf(state: CapacityState): PacketCapacity {
  const { states } = state
  const drains = [
    ...(states.global === 'drain' ? [null] : []),
    ...[...states.projects].filter(([, value]) => value === 'drain').map(([project]) => project),
  ]
  return {
    leads: state.claims.length,
    accounts: state.accounts
      .map((account) => ({
        account: account.reading.account,
        open: account.open,
        why: account.why,
        leads: account.leads,
      }))
      .sort((a, b) => a.account.localeCompare(b.account)),
    drains: drains
      .sort((a, b) => (a ?? '').localeCompare(b ?? ''))
      .map((project) => {
        const set = states.switches.get(project ?? '')
        return {
          project,
          by: set?.setBy ?? null,
          since: set?.setAt ?? null,
          until: set?.until ?? null,
          reason: set?.reason ?? null,
        }
      }),
  }
}

export function packetReader(deps: PacketDeps): PacketRead {
  return async ({ member, since, shift }) => {
    if (member !== BUILT) return err({ kind: 'no_packet', detail: `no packet for ${member}: ${BUILT} has one` })
    const now = deps.now()
    const [queue, host, slots, capacity, stepHosts] = await Promise.all([
      deps.queueReasons?.().catch(() => null),
      deps.machine?.().catch(() => null),
      deps.slots?.().catch(() => null),
      deps.capacity?.().catch(() => null),
      deps.stepHostReadings?.().catch(() => []),
    ])
    const record = await readTeamFacts(deps.sql, { now, queue, redact: true })
    const week = record.spend?.[BUILT].week
    const of = deps.weeklyBudgetUsd?.[BUILT]
    const team = packetTeamFacts({
      budget: week === undefined || of === undefined ? null : { week, of },
      events: record.events,
      writes: record.writes,
      member: BUILT,
      now,
      cap: deps.cap,
      ...(shift ? { shift } : {}),
      ...(since === undefined ? {} : { since }),
    })
    if (!team.ok) return err({ kind: 'invalid_since', detail: team.error })
    const sections = await readQueueManagerPacket(deps.sql, {
      now,
      team: team.value,
      groupKeyOf,
      staleWaits: record.stale,
      facts: {
        queue: queue ?? null,
        host: host ?? null,
        slots: slots ?? null,
        capacity: capacity ? capacityOf(capacity) : null,
        stepHosts: stepHosts ?? [],
        miniSlots: deps.miniSlots ?? null,
      },
      longWaitMs: deps.longWaitMs,
      seatTable: deps.seatTable,
      epoch: deps.epoch,
    })
    const rendered = renderPacket({
      head: `# Queue Manager packet: shift ${team.value.shift}\n\nAs of ${now.toISOString()}, since ${team.value.since.toISOString()}. Facts only.`,
      cap: PACKET_TOKEN_CAP,
      sections,
    })
    return ok(
      PacketModel.parse({
        at: now.toISOString(),
        member,
        shift: team.value.shift,
        since: team.value.since.toISOString(),
        cap: PACKET_TOKEN_CAP,
        ...rendered,
      }),
    )
  }
}

/** The shift runner's packet: the member's own where one is built, else its wakes alone. */
export function shiftPacket(read: PacketRead): ShiftPacket {
  return async (shift) => {
    if (shift.member !== BUILT) return ok(wakePacket(shift))
    try {
      const packet = await read({ member: shift.member, shift })
      return packet.ok ? ok(packet.value.text) : err(portError('refused', packet.error.detail))
    } catch (error) {
      return err(portError('refused', error instanceof Error ? error.message : String(error)))
    }
  }
}
