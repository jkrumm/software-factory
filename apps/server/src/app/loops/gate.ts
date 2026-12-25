import {
  finderOf,
  judgedIssues,
  mayFile,
  NEW_FINDER,
  verdictOf,
  type FindingLoop,
} from '../../domains/improve/finders.ts'
import type { LoopReads, LoopStore } from './stores.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import type { UnitOfWork } from '../unit-of-work.ts'

/**
 * What a pass may file, decided once at its start from the outcomes of each finder's Issues. A finder is the loop plus the
 * key's first segment across every repo (one probe misfiring everywhere is the pattern; `finderOf` names the exceptions). A finder on probation (muted before, or with
 * no closed Issue yet) may file one Issue at a time across repos: an open Issue of the finder in any repo holds it. `allows`
 * claims the slot for this pass. The third finding of one key in one repo within a week is held. A paused project
 * files nothing but a security finding, and files again once the pause ends.
 */
export interface FinderGate {
  /** true when the finding's finder may file now for this subject (and claims the finder's slot for this pass): not muted, not held for the key in the repo, and a finder on probation files one Issue */
  allows(key: string, repo: string, security?: boolean): boolean
  /** the repo's product is paused: a pass files nothing for it but a security finding */
  paused(repo: string): boolean
  /**
   * the finding stands as an Issue: remember which finder filed it, with the figure it was filed against (null: it has none)
   * and the signal; the reason when that could not be stored; `repo` is stored as a fact, not part of the finder
   */
  record(
    issue: string | null,
    key: string,
    repo: string,
    filed: { figure: number | null; signal: string | null; at: Date; direction?: 'up' | 'down'; security?: boolean },
  ): Promise<string | null>
}

export async function readGate(
  deps: { uow: UnitOfWork<{ loops: LoopStore; loopReads: LoopReads }> },
  input: { loop: FindingLoop; now: Date },
): Promise<Result<FinderGate, PortError>> {
  const read = await deps.uow.run(async ({ loopReads }) =>
    ok({ classes: await loopReads.classIssues(input.loop), paused: new Set(await loopReads.pausedRepos()) }),
  )
  if (!read.ok) return read
  const { classes, paused } = read.value
  const verdicts = new Map(
    Object.entries(classes).map(([name, issues]) => [name, verdictOf(judgedIssues(name, issues), input.now)]),
  )
  const claimed = new Set<string>()
  return ok({
    paused: (repo) => paused.has(repo),
    allows(key, repo, security) {
      // nothing but a security finding, and that one whatever the finder's record says: a paused product still gets its fix
      if (paused.has(repo)) return security === true
      const name = finderOf(input.loop, key)
      if (!mayFile(verdicts.get(name) ?? NEW_FINDER, { repo, key }, claimed.has(name))) return false
      claimed.add(name)
      return true
    },
    async record(issue, key, repo, filed) {
      if (issue === null) return null
      const recorded = await deps.uow.run(async ({ loops }) => {
        await loops.recordFinding({
          issue,
          loop: input.loop,
          repo,
          class: finderOf(input.loop, key),
          key,
          signal: filed.signal,
          filedAt: filed.at,
          figure: filed.figure,
          ...(filed.direction ? { direction: filed.direction } : {}),
          ...(filed.security ? { security: true } : {}),
        })
        return ok(undefined)
      })
      return recorded.ok ? null : `${recorded.error.kind}: ${recorded.error.detail}`
    },
  })
}
