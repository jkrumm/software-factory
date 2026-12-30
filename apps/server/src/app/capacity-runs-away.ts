/**
 * What admission reads of the repos and step hosts for leads whose tests run elsewhere (`runs-away.ts`): the shares and
 * the hosts' pressure lines are read once an hour and kept, since admission judges every candidate several times a pass.
 */
import { heldHostWhy } from '../kernel/host-hold.ts'
import { pressureThreshold, type PressureThreshold } from '../kernel/remote-pressure.ts'
import { AWAY_WINDOW_MS, type AwayHost, awayShare, type ProbedHost } from '../domains/capacity/runs-away.ts'
import type { CapacityStore } from '../domains/capacity/ports.ts'
import { liveAwayHolders } from '../domains/capacity/slots.ts'

const KEEP_MS = 60 * 60_000

export interface RunsAway {
  shares: ReadonlyMap<string, number | null>
  hosts: readonly AwayHost[]
}

export type RunsAwayReader = (
  store: Pick<CapacityStore, 'stepShares' | 'pressureBaseline' | 'hostStartFaults' | 'slots'>,
  probed: readonly ProbedHost[],
  now: Date,
) => Promise<RunsAway>

export function runsAwayReader(): RunsAwayReader {
  let kept: {
    at: number
    shares: ReadonlyMap<string, number | null>
    pressure: Map<string, PressureThreshold>
  } | null = null
  return async (store, probed, now) => {
    if (!kept || now.getTime() - kept.at >= KEEP_MS) {
      const shares = awayShare(await store.stepShares(new Date(now.getTime() - AWAY_WINDOW_MS)))
      kept = { at: now.getTime(), shares, pressure: new Map() }
    }
    const holders = liveAwayHolders(await store.slots(), now)
    const faults = await store.hostStartFaults()
    const hosts: AwayHost[] = []
    for (const host of probed) {
      const pressure = kept.pressure.get(host.name) ?? pressureThreshold(await store.pressureBaseline(now, host.name))
      kept.pressure.set(host.name, pressure)
      const holding = holders.filter((row) => row.host === host.name).length
      const heldWhy = heldHostWhy(faults, { host: host.name, holding, now })
      hosts.push({ ...host, holding, pressure, ...(heldWhy === undefined ? {} : { heldWhy }) })
    }
    return { shares: kept.shares, hosts }
  }
}
