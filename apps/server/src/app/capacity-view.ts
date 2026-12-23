import { type AccountReading, isFresh, orderOf, RANK_LANE } from '../domains/capacity/accounts.ts'
import type { Claim } from '../domains/capacity/claims.ts'
import type { MemoryReading } from '../domains/capacity/host.ts'
import type { QueueStates } from '../domains/capacity/queue-state.ts'
import { type SlotRow, slotLines } from '../domains/capacity/slots.ts'
import { holdWords, type HostHold, hostHold, type HostStartFault } from '../kernel/host-hold.ts'
import { hostLabel } from '../kernel/step-hosts.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { type CapacityDeps, pollIfDue, readHost, refreshAccounts } from './capacity-admit.ts'

export interface AccountState {
  reading: AccountReading
  fresh: boolean
  open: boolean
  why: string | null
  opensAt: Date | null
  /** 1-based place in the applied order; null: not ranked, or the rank is stale */
  rank: number | null
  rankReason: string | null
  /** the leads that hold a claim on it */
  leads: number
}

const accountState = (reading: AccountReading, now: Date, leads: number): AccountState => ({
  reading,
  fresh: isFresh(reading, now),
  open: reading.open,
  why: reading.open ? null : reading.closedWhy,
  opensAt: reading.open ? null : reading.opensAt,
  rank: reading.position,
  rankReason: reading.reason,
  leads,
})

export interface CapacityState {
  accounts: AccountState[]
  /** the package's order of the open accounts for the bulk lane, as the newest poll read it; null: nothing read yet */
  rank: {
    lane: string
    at: Date
    readAt: Date
    sampledAt: Date | null
    order: { account: string; reason: string; weight: null }[]
  } | null
  rankFresh: boolean
  host: { load: number | null; memory: MemoryReading | null; notes: string[] }
  claims: Claim[]
  states: QueueStates
  slots: SlotRow[]
  slotLines: string[]
  /** the step hosts held after runs that never started (`host-hold.ts`) */
  holds: (HostHold & { reason: string })[]
}

const leadsOn = (reading: AccountReading, claims: readonly Claim[]): number =>
  claims.filter((claim) => claim.account === reading.account).length

const rankOf = (readings: readonly AccountReading[]): CapacityState['rank'] => {
  const readAt = readings.reduce<Date | null>((newest, r) => (!newest || r.readAt > newest ? r.readAt : newest), null)
  const sampledAt = readings.reduce<Date | null>(
    (newest, r) => (r.sampledAt && (!newest || r.sampledAt > newest) ? r.sampledAt : newest),
    null,
  )
  return readAt ? { lane: RANK_LANE, at: readAt, readAt, sampledAt, order: orderOf(readings) } : null
}

/** The poll, now: what `factory capacity refresh` runs. */
export async function refreshState(deps: CapacityDeps): Promise<Result<AccountState[], PortError>> {
  const polled = await refreshAccounts(deps)
  if (!polled.ok) return polled
  const now = deps.clock.now()
  const seen = await deps.uow.run(async ({ capacity }) =>
    ok({ readings: await capacity.latestReadings(), claims: await capacity.claims() }),
  )
  if (!seen.ok) return seen
  return ok(seen.value.readings.map((reading) => accountState(reading, now, leadsOn(reading, seen.value.claims))))
}

/** Accounts and their windows, the host, who holds which claim, the queue states and the test slots. Reads (and polls when the readings are old). */
const holdsOf = (faults: readonly HostStartFault[], now: Date): CapacityState['holds'] =>
  [...new Set(faults.map((fault) => fault.host))].flatMap((host) => {
    const hold = hostHold(faults, host)
    return hold === null ? [] : [{ ...hold, reason: holdWords(hold, hostLabel(host), now) }]
  })

export async function capacityState(deps: CapacityDeps): Promise<Result<CapacityState, PortError>> {
  const notes = await pollIfDue(deps)
  const host = await readHost(deps)
  const now = deps.clock.now()
  return deps.uow.run(async ({ capacity }) => {
    const slots = await capacity.slots()
    const readings = await capacity.latestReadings()
    const claims = await capacity.claims()
    const rank = rankOf(readings)
    return ok<CapacityState>({
      accounts: readings.map((reading) => accountState(reading, now, leadsOn(reading, claims))),
      rank,
      rankFresh: rank !== null && isFresh(rank, now),
      host: { load: host.load, memory: host.memory, notes: [...notes, ...host.notes] },
      claims,
      states: await capacity.queueStates(now),
      slots,
      slotLines: slotLines(slots, now),
      holds: holdsOf(await capacity.hostStartFaults(), now),
    })
  })
}
