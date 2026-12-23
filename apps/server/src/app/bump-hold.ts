import type { Signal } from '@software-factory/contract'
import { BUMP_GAP_MS, releaseBumpOf } from '../domains/basalt/bumps.ts'
import type { BumpHistory, OpenIssues } from '../domains/intake/ports.ts'
import { bumpOf, OWN_ASK } from '../kernel/bump-title.ts'
import type { Clock } from '../kernel/clock.ts'
import { ok, type Result, type PortError } from '../kernel/result.ts'

/**
 * When the bump a release asks for may start: 24 hours after the last bump of the package shipped in the repo, so a stream
 * of releases costs a consumer one a day. A newer bump that replaces a held one reads the same ship, so the start never
 * moves further away. Null, start now: no release bump, none shipped in that time, an ask of the consumer that this or an
 * open older bump fixes, or another open Issue waiting for an older one (it moves to the new bump, `bump-replace.ts`).
 */
export async function bumpNotBefore(
  deps: { bumps: BumpHistory; openIssues: OpenIssues; clock: Clock },
  signal: Signal,
): Promise<Result<Date | null, PortError>> {
  const bump = releaseBumpOf(signal.title, signal.source)
  if (!bump || !signal.repo || OWN_ASK.test(signal.text)) return ok(null)
  const samePackage = (issue: { title: string }) => bumpOf(issue.title)?.pkg === bump.pkg
  const shipped = await deps.bumps.shippedSince(signal.repo, new Date(deps.clock.now().getTime() - BUMP_GAP_MS))
  if (!shipped.ok) return shipped
  const last = shipped.value.find(samePackage)
  if (!last) return ok(null)
  const open = await deps.openIssues.inRepo(signal.repo)
  if (!open.ok) return open
  const older = open.value.filter(samePackage).map((issue) => issue.id)
  const pressing = await deps.bumps.pressing(older)
  if (!pressing.ok) return pressing
  return ok(pressing.value ? null : new Date(last.at.getTime() + BUMP_GAP_MS))
}
