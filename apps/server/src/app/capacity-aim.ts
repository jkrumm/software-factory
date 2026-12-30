import { countsForAim } from '../domains/capacity/claims.ts'
import { SAMPLE_MAX_AGE_MS } from '../domains/capacity/costs.ts'
import { LOAD_TRIP_HISTORY_SAMPLES, loadTrip, sustainedSwapoutMb } from '../domains/capacity/host.ts'
import {
  AIM_QUIET_MS,
  type AimState,
  aimStep,
  leadAimStep,
  sameMemoryEvent,
  swapGrowing,
} from '../domains/capacity/slot-aim.ts'
import { classWaiters, slotCounts, STEP_WINDOW_MS, testLineOf } from '../domains/capacity/slots.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { placesPass } from './capacity-places.ts'
import { landingWorktrees } from './landing-leads.ts'
import type { PlanningDeps } from './planning-deps.ts'

/** The minute rows are kept as long as the host samples they sit beside. */
const SLOT_SHADOW_KEEP_MS = 14 * 86_400_000

export interface SlotAimDeps extends PlanningDeps {
  /** `FACTORY_SLOTS`: the live rule's base slots, and where the aim starts */
  slots: number
  /** the load ceiling of the lead admission: the slot aim's tripwire is set at it */
  loadCeiling: number
  /** the swapouts of 300 s above which the slot aim halves (`memoryCeilings.swapoutMbPer300s`) */
  swapoutCeilingMb?: number
  /** the queued Issues that only the lead aim holds back; null: unread. Absent or unread, the lead aim adds nothing */
  leadWaiters?: () => Promise<number | null>
}

/**
 * One minute of the slot aim, run by the host loop after it stored the sample: the aim moves by `aimStep` on the newest
 * host samples, and the minute's decision is stored beside the base slots (`slot_shadow`, which the self-watch's
 * `slot_line` and the capacity loop read). The count governs the grants of `app/capacity-slots.ts`; a step already running is
 * never touched. The minute pass also gives each project's places count its hourly judgment (`placesPass`).
 */
export async function slotAimPass(deps: SlotAimDeps): Promise<Result<string, PortError>> {
  // read outside the transaction: it is a look at the queue, which opens its own
  const leadWaiting = (await deps.leadWaiters?.().catch(() => null)) ?? null
  const landing = await landingWorktrees(deps)
  const aimed = await deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    const now = deps.clock.now()
    const samples = await capacity.recentHostSamples(Math.max(5, LOAD_TRIP_HISTORY_SAMPLES))
    const newest = samples[0]
    const fresh = newest !== undefined && now.getTime() - newest.at.getTime() <= SAMPLE_MAX_AGE_MS
    const before: AimState = (await capacity.slotAim()) ?? { target: deps.slots, quietSince: null }
    const slots = await capacity.slots()
    const { holders, waiters, leaving } = slotCounts(slots, now)
    const growing = fresh && swapGrowing(samples)
    const leadBefore = await capacity.leadAim()
    const swapouts =
      fresh && deps.swapoutCeilingMb !== undefined && sustainedSwapoutMb(samples, now) > deps.swapoutCeilingMb
    const trip = loadTrip(samples, deps.loadCeiling, now, null) // no live reading: a recorded sample is not the reading of the instant
    const pressuredBefore = await capacity.slotAimPressuredSince(new Date(now.getTime() - AIM_QUIET_MS))
    const step = aimStep(before, {
      at: now,
      pressureLevel: fresh ? newest.pressureLevel : null,
      swapGrowing: growing,
      pressuredBefore,
      load: fresh ? newest.load : null,
      loadTrip: trip,
      loadCeiling: deps.loadCeiling,
      waiters,
      holders,
      base: deps.slots,
      swapouts,
      sameEvent: fresh && sameMemoryEvent(samples, deps.swapoutCeilingMb),
      leadsHeld: leadBefore?.returnTo !== undefined && (leadWaiting ?? 0) > 0,
    })
    await capacity.saveSlotAim(step.state, now)
    // The lead aim reads what binds a host that runs leads: the test line the admission judges, the load tripwire and a sustained sign of memory trouble.
    const stepMs = await capacity.stepMedianMs(new Date(now.getTime() - STEP_WINDOW_MS))
    const running = countsForAim(await capacity.claims(), await capacity.restingLeads(now, landing))
    const lead = leadAimStep(leadBefore, {
      at: now,
      tests: { ...testLineOf(slots, now), stepMs },
      loadTrip: trip,
      loadCeiling: deps.loadCeiling,
      running,
      waiting: leadWaiting ?? 0,
      memory: {
        pressureLevel: fresh ? newest.pressureLevel : null,
        swapGrowing: growing,
        swapouts,
        slotsCut: step.state.target < before.target,
      },
      // a step a host could run holds no lead back, as in the test line
      slots: { aim: step.state, waiters: waiters - leaving },
    })
    await capacity.saveLeadAim(lead.state)
    await capacity.recordSlotShadow({
      at: now,
      liveSlots: deps.slots,
      aimSlots: step.state.target,
      holders,
      waiters,
      classWaiters: classWaiters(slots, now),
      pressureLevel: fresh ? newest.pressureLevel : null,
      swapUsedPct: fresh ? newest.swapUsedPct : null,
      swapoutMbPer300s: fresh ? newest.swapoutMbPer300s : null,
      swapGrowing: growing,
      load: fresh ? newest.load : null,
      loadTripped: trip?.tripped === true,
      reason: step.reason,
      leadAim: lead.state.target,
      leadsRunning: running,
    })
    await capacity.pruneSlotShadow(new Date(now.getTime() - SLOT_SHADOW_KEEP_MS))
    return ok(
      `slot aim ${before.target} to ${step.state.target}: ${step.reason}; lead aim ${lead.state.target} for ${running} running: ${lead.reason}`,
    )
  })
  if (!aimed.ok) return aimed
  // after the aim, so a places read that fails never costs the host its minute
  const places = await placesPass(deps)
  return places.ok ? ok([aimed.value, ...places.value].join('; ')) : places
}
