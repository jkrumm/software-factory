import type {
  AccountLines,
  AccountMode,
  AccountModeBody,
  AccountsView,
  ShortOrderBody,
  ShortOrderView,
} from '@software-factory/contract'
import { isFresh } from '../domains/capacity/accounts.ts'
import { poolSpeaks } from '../domains/capacity/pool-speaks.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { type CapacityDeps, refreshAccounts } from './capacity-admit.ts'

/**
 * `GET /v1/accounts`: the package's status of every account, plus the factory's own: the Issues whose leads run there,
 * and the card fields as the newest poll stored them. The account set and
 * every verdict (state, lane, closure, forecast) are the package's; the factory adds only what it alone knows.
 */
export async function accountsView(deps: CapacityDeps): Promise<Result<AccountsView, PortError>> {
  const now = deps.clock.now()
  const status = deps.desk.status(now)
  if (!status.ok) return status
  const seen = await deps.uow.run(async ({ capacity, planning }) =>
    ok({
      readings: await capacity.latestReadings(),
      claims: await capacity.claims(),
      plansOpen: (await planning.planRows()).some((row) => row.open),
    }),
  )
  if (!seen.ok) return seen
  const accounts = status.value.accounts.map((row) => {
    const reading = seen.value.readings.find((r) => r.account === row.id)
    const claims = seen.value.claims.filter((claim) => claim.account === row.id)
    const fresh = reading ? isFresh(reading, now) : false
    const iso = (at: Date | null | undefined) => at?.toISOString() ?? null
    return {
      ...row,
      leads: claims.map((claim) => claim.issue),
      account: row.id,
      fiveHourUsed: reading?.fiveHourUsed ?? null,
      weeklyUsed: reading?.weeklyUsed ?? null,
      fiveHourResetsAt: iso(reading?.fiveHourResetsAt),
      weeklyResetsAt: iso(reading?.weeklyResetsAt),
      exhaustedUntil: iso(reading?.exhaustedUntil),
      fresh,
      rank: fresh && reading?.open ? reading.position : null,
      rankReason: fresh && reading?.open ? reading.reason : null,
    }
  })
  const { pool, ...rest } = status.value
  return ok({
    ...rest,
    accounts,
    pool: pool && { ...pool, speaks: poolSpeaks({ ...rest, pool }, seen.value.plansOpen, now) },
  })
}

/** `GET /v1/accounts/lines`: the package's own, every account by the hour. */
export function accountLines(deps: CapacityDeps): Result<AccountLines, PortError> {
  return deps.desk.lines(deps.clock.now())
}

/**
 * Sets the mode override of one account through the package, so `claude-account` sees it; the answer is the mode now in force.
 * The poll runs again at once, so the stored verdict admission reads follows the override and a claim in the next minute
 * cannot start a lead on an account just paused.
 */
export async function setAccountMode(
  deps: CapacityDeps,
  account: string,
  body: AccountModeBody,
): Promise<Result<AccountMode, PortError>> {
  const set = deps.desk.setMode(account, body, deps.clock.now())
  if (set.ok) await refreshAccounts(deps)
  return set
}

/** Clears the override of one account; the registry's mode applies again, and the poll runs again at once. */
export async function clearAccountMode(deps: CapacityDeps, account: string): Promise<Result<AccountMode, PortError>> {
  const cleared = deps.desk.clearMode(account, deps.clock.now())
  if (cleared.ok) await refreshAccounts(deps)
  return cleared
}

/** Stores the order for short weeks; the poll runs again at once, so admission follows it. */
export async function setShortOrder(
  deps: CapacityDeps,
  change: ShortOrderBody,
): Promise<Result<ShortOrderView, PortError>> {
  const set = deps.desk.setShortOrder(change, deps.clock.now())
  if (set.ok) await refreshAccounts(deps)
  return set
}
