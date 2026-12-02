import { type ResolvedSeat, type Seat, TIERS } from '@software-factory/contract'
import { LEAD_ROLE } from '../domains/leads/light.ts'
import type { Roles } from '../domains/leads/ports.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'

/** The role table as filing reads it. */
export type SeatRoles = Pick<Roles, 'role'>

/** A seat the request or the plan row names wrongly: `field` is the name to show (`seat.role`). */
export interface SeatRefused {
  kind: 'seat_refused'
  field: string
  detail: string
}

export interface SeatGiven {
  /** the seat as it is stored */
  seat: ResolvedSeat
  /** one line on why it is not the one asked for; absent when it is */
  notice?: string
}

/** Whether a tier is above the lead row's: the seats that need a reason. */
const aboveLead = (tier: ResolvedSeat['tier'], lead: ResolvedSeat['tier']): boolean =>
  TIERS.indexOf(tier) > TIERS.indexOf(lead)

/**
 * A seat as it is stored: tier and effort given are kept, a role is looked up in the table now and kept beside what it
 * said, so the Issue starts on what was asked for even if the table changes later. A seat that asked to move up and is the
 * lead row's tier and effort is stored as the lead row (`role: lead`): that is the seat whose move-up goes to the stronger row.
 * Only a stated reason starts an Issue above the lead row, whoever files it: without `why` such a seat becomes the lead
 * row with `moveUp`, and with it the seat is kept, without a `moveUp` it has no row to take. Nothing is refused for
 * either. `moveUpSpent`: the Issue was moved up already, so the lead row it gets carries no `moveUp` (the machine takes none).
 */
export async function resolveSeat(
  roles: SeatRoles,
  seat: Seat,
  options: { moveUpSpent?: boolean } = {},
): Promise<Result<SeatGiven, SeatRefused | PortError>> {
  const keep = {
    ...(seat.moveUp ? { moveUp: true as const } : {}),
    ...(seat.why ? { why: seat.why } : {}),
  }
  let resolved: ResolvedSeat
  if ('role' in seat) {
    const found = await roles.role(seat.role)
    if (!found.ok) {
      return err(
        found.error.kind === 'refused'
          ? { kind: 'seat_refused', field: 'seat.role', detail: found.error.detail }
          : found.error,
      )
    }
    // the row's program is read again at the start (`seatOf`): a filed seat stores tier, effort and role only
    resolved = { tier: found.value.tier, effort: found.value.effort, role: seat.role, ...keep }
  } else {
    resolved = { tier: seat.tier, effort: seat.effort, ...keep }
  }
  const lead = await roles.role(LEAD_ROLE)
  if (!lead.ok) return lead.error.kind === 'refused' ? ok({ seat: resolved }) : err(lead.error)
  if (aboveLead(resolved.tier, lead.value.tier)) {
    if (!resolved.why) {
      const step = options.moveUpSpent ? {} : { moveUp: true as const }
      const given = options.moveUpSpent ? 'without move-up (this Issue took its step already)' : 'with move-up'
      return ok({
        seat: { ...lead.value, role: LEAD_ROLE, ...step },
        notice: `seat: the lead row ${given}, not the ${resolved.tier} ${resolved.effort} seat asked for: only a seat with seat.why (one sentence on what the work needs that the lead row cannot do) starts above the lead row`,
      })
    }
    if (!resolved.moveUp) return ok({ seat: resolved })
    const { moveUp: _, ...kept } = resolved
    return ok({
      seat: kept,
      notice: `seat: kept ${kept.tier} ${kept.effort} without moveUp: a seat above the lead row has no row to move up to`,
    })
  }
  const asLead =
    seat.moveUp && !resolved.role && resolved.tier === lead.value.tier && resolved.effort === lead.value.effort
  return ok({ seat: asLead ? { ...resolved, role: LEAD_ROLE } : resolved })
}
