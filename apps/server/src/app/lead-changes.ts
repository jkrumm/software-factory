import type { ChangedFile, WorktreeChanges } from '../domains/leads/ports.ts'
import { parseLeadKey } from '../domains/leads/names.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { type LeadDeps, loadIssue } from './leads.ts'

export type ChangesRead =
  /** no such lead, or one at work on a lead host, whose tree is not on the mini */
  | { kind: 'unknown' }
  /** `repo` is the Issue's: a work repo's tree is shown to nobody, which the caller decides */
  | { kind: 'ended'; repo: string | null }
  | { kind: 'shown'; repo: string | null; files: ChangedFile[]; more: number; at: Date }

/** What the worktree of a lead (`lead-<n>-<attempt>`) has changed so far. A chat's agent has none. */
export async function leadChanges(
  deps: Pick<LeadDeps, 'uow' | 'clock'> & { changes: WorktreeChanges },
  session: string,
): Promise<Result<ChangesRead, PortError>> {
  const name = parseLeadKey(session)
  if (!name) return ok({ kind: 'unknown' })
  const found = await deps.uow.run<{ repo: string | null; worktree: string | null; away: boolean } | null, never>(
    async ({ work, leads }) => {
      const row = await leads.attempt(name.issue, name.attempt)
      if (!row) return ok(null)
      return ok({
        repo: (await loadIssue(work, name.issue))?.issue.repo ?? null,
        worktree: row.worktreePath,
        away: row.host !== null && row.goneAt === null && !(await leads.finalization(name.issue, name.attempt))?.doneAt,
      })
    },
  )
  if (!found.ok) return found
  if (!found.value) return ok({ kind: 'unknown' })
  const { repo, worktree, away } = found.value
  // its twin here, where there is one, holds what was last fetched and not what the lead has now
  if (away) return ok({ kind: 'unknown' })
  if (!worktree) return ok({ kind: 'ended', repo })
  const read = await deps.changes.read(worktree)
  if (!read.ok) return read
  if (read.value.kind === 'gone') return ok({ kind: 'ended', repo })
  return ok({ kind: 'shown', repo, files: read.value.files, more: read.value.more, at: deps.clock.now() })
}
