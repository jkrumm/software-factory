import type { Issue } from '../domains/work/issue.ts'
import { replay } from '../domains/work/machine.ts'
import type { WorkStore } from '../domains/work/ports.ts'
import type { IssueId } from '../kernel/ids.ts'

/** How an Issue is read where its own module cannot be imported without a cycle. */

export async function issueOf(work: WorkStore, id: IssueId): Promise<Issue | null> {
  const history = await work.history(id)
  return history ? replay(id, history) : null
}

/**
 * Whether the Issue waits right now for this checkpoint to be settled. A Decision the lead raised about an artifact under
 * review is waited for too: the review wait lists it.
 */
export const waitingOn = (issue: Issue, reason: 'decision' | 'review' | 'errand', checkpoint: string): boolean => {
  const { wait } = issue
  if (issue.state !== 'waiting' || !wait) return false
  if (reason === 'decision' && wait.reason === 'review') {
    return wait.decisions?.some((open) => open.id === checkpoint) ?? false
  }
  return wait.reason === reason && 'holds' in wait && wait.holds.id === checkpoint
}
