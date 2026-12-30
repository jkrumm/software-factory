import type { CapacityStore } from '../domains/capacity/ports.ts'
import { isLanding } from '../domains/capacity/claims.ts'
import type { MergeStandings } from '../domains/improve/ports.ts'
import type { Clock } from '../kernel/clock.ts'
import { ok } from '../kernel/result.ts'
import { reportLine } from '../kernel/telemetry.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** How long the host may take to say where the lands stand: past it the pass goes on and no land rests its lead. */
const STANDINGS_TIMEOUT_MS = 3_000

export interface LandingDeps {
  uow: UnitOfWork<{ capacity: Pick<CapacityStore, 'claimedWorktrees'> }>
  clock: Clock
  /** the marks a `factory land` leaves on the host; absent: no land rests its lead */
  standings?: MergeStandings | undefined
}

/**
 * The worktrees of working leads whose `factory land` waits now (`isLanding`), for `restingLeads`. Asked of the host
 * outside any transaction. A host that does not answer is reported, and then every such lead counts.
 */
export async function landingWorktrees(deps: LandingDeps, timeoutMs = STANDINGS_TIMEOUT_MS): Promise<Set<string>> {
  if (!deps.standings) return new Set()
  const worktrees = await deps.uow.run(async ({ capacity }) => ok(await capacity.claimedWorktrees()))
  if (!worktrees.ok) return unread(worktrees.error.detail)
  if (worktrees.value.length === 0) return new Set()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs)
  })
  try {
    const found = await Promise.race([deps.standings.standings(worktrees.value), late])
    if (!found) return unread(`no answer within ${timeoutMs} ms`)
    if (!found.ok) return unread(found.error.detail)
    const now = deps.clock.now()
    return new Set([...found.value].flatMap(([worktree, marks]) => (isLanding(marks, now) ? [worktree] : [])))
  } finally {
    clearTimeout(timer)
  }
}

function unread(detail: string): Set<string> {
  reportLine('warn', `the lead count has no merge line: ${detail}`, 'capacity.landing_unread')
  return new Set()
}
