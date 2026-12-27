/**
 * What GitHub's check conclusions and commit-status states say of the code, in one place: intake's incidents, the Watch,
 * the ship's CI evidence and the self-watch all read a failing check through it, so none can call green what another
 * calls red. Pure.
 */

/** A check run that ended in one of these is red. `cancelled`, `skipped` and `neutral` say nothing of the code. */
export const RED_CONCLUSIONS: ReadonlySet<string> = new Set(['failure', 'timed_out', 'startup_failure'])
/** A commit status in one of these states is red; `pending` (or anything unknown) has not concluded. */
const RED_STATES: ReadonlySet<string> = new Set(['failure', 'error'])

export type CheckVerdict = 'red' | 'green'

export const isRedConclusion = (conclusion: string | null | undefined): boolean =>
  !!conclusion && RED_CONCLUSIONS.has(conclusion)

/** A check run with a conclusion and a completed_at has finished, whatever its status still says: GitHub lags on it. */
export const isFinishedRun = (run: {
  status: string
  conclusion?: string | null | undefined
  completed_at?: string | null | undefined
}): boolean => run.status === 'completed' || (!!run.conclusion && !!run.completed_at)

/** A finished check run's verdict; undefined when it says nothing of the code. */
export function conclusionVerdict(conclusion: string | null | undefined): CheckVerdict | undefined {
  if (conclusion === 'success') return 'green'
  return isRedConclusion(conclusion) ? 'red' : undefined
}

/** A commit status's verdict; undefined while it is pending (or a state this does not know). */
export function statusVerdict(state: string): CheckVerdict | undefined {
  if (state === 'success') return 'green'
  return RED_STATES.has(state) ? 'red' : undefined
}

/** A matrix shard `<job> (i/n)`: which shard fails moves when the work is split anew, so its family recovers as one. */
const SHARD = /^(.*) \(\d+\/\d+\)$/

/** The family of a shard's name, or null for a name that is no shard. */
export const shardFamilyOf = (name: string): string | null => SHARD.exec(name)?.[1] ?? null
