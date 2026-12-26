// Whether the pool forecast is worth the owner's eye: the one rule for the card and the Overview. Pure.
import type { AccountsStatus } from './ports.ts'

const SOON_MS = 7 * 86_400_000
/** A third of the pool expiring unused at the next resets is worth saying while there is work planned. */
const UNUSED_SHARE = 1 / 3

/**
 * True only while the accounts run short within a week, a third goes unused while plans are open, or only the owner's
 * hands help (a failing login, a blocked subscription).
 */
export function poolSpeaks(
  status: Pick<AccountsStatus, 'accounts' | 'health' | 'machine'> & { pool: NonNullable<AccountsStatus['pool']> },
  plansOpen: boolean,
  now: Date,
): boolean {
  const { pool } = status
  const out = pool.runs_out.usual
  if (out !== null && Date.parse(out) - now.getTime() < SOON_MS) return true
  if (status.accounts.some((a) => a.enabled && !a.auth_ok)) return true
  // the other machine out of reach is asleep or off; this one not reading its own accounts is for his hands
  const asleep = (row: { check: string; machine: string }) => row.check === 'reach' && row.machine !== status.machine
  if (status.health?.rows.some((row) => row.state === 'fail' && !asleep(row))) return true
  const units = pool.each.reduce((sum, a) => sum + a.units, 0)
  const unused = pool.each.reduce((sum, a) => sum + (a.units * a.unused) / 100, 0)
  return plansOpen && units > 0 && unused / units >= UNUSED_SHARE
}
