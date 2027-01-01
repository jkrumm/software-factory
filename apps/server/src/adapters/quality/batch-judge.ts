import type { BatchForge, FullRun } from '../../domains/quality/batch.ts'
import type { BatchJudge, BatchJudgement, Judged } from '../../domains/quality/batch-proof.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'

/** The conclusions that judge a commit; a cancelled run says nothing of it. */
const JUDGED = new Set(['success', 'failure', 'timed_out'])

type BatchLook = Extract<Awaited<ReturnType<BatchForge['look']>>, { ok: true }>['value']

export interface JudgeForge extends Pick<BatchForge, 'look' | 'inert'> {
  /** whether `later` has `sha` in its history */
  holds(slug: string, later: string, sha: string): Promise<Result<boolean, PortError>>
}

/** The stored verdict of one red full run (`factory.batch_verdicts`); null: none is stored yet. */
export type Ruling = (
  slug: string,
  sha: string,
) => Promise<{ verdict: 'flaky' | 'red' | null; words: string; culprits: string[] } | null>

/** What the full runs of a repo's default branch say of one landed commit. */
export function batchJudge(options: { forge: JudgeForge; ruling: Ruling }): BatchJudge {
  const { forge, ruling } = options

  /** `unruled`: a red run no verdict is stored for, which a later run may stand in for */
  async function ruled(slug: string, run: FullRun): Promise<BatchJudgement & { unruled?: boolean }> {
    if (run.conclusion === 'success') return { state: 'passed', sha: run.sha }
    const found = await ruling(slug, run.sha)
    if (found?.verdict === 'flaky') return { state: 'passed', sha: run.sha }
    if (found?.verdict === 'red') return { state: 'red', sha: run.sha, culprits: found.culprits, words: found.words }
    return {
      state: 'waiting',
      ran: true,
      words: `the full run of ${run.sha.slice(0, 7)} is red and has no verdict yet`,
      ...(found ? {} : { unruled: true }),
    }
  }

  async function judge(
    look: BatchLook,
    sha: string,
    paths: readonly string[],
  ): Promise<Result<BatchJudgement, PortError>> {
    const { slug, runs, changes } = look
    // the landings, newest first: a run of a newer one holds an older one, with nothing asked
    const landed = new Map(changes.map((change, index) => [change.after, index]))
    const at = landed.get(sha)
    const change = at === undefined ? undefined : changes[at]
    let unruled: BatchJudgement | null = null
    // the oldest run first: the first batch that holds the commit is the one that judges it
    for (const run of runs.toReversed()) {
      if (!run.done || !JUDGED.has(run.conclusion ?? '') || !run.sha) continue
      // a run from before the landing holds none of it: nothing to ask GitHub about
      if (change && run.at && run.at < change.at && run.sha !== sha) continue
      const ran = landed.get(run.sha)
      let holds = run.sha === sha
      if (!holds && at !== undefined && ran !== undefined) holds = ran < at
      else if (!holds) {
        const compared = await forge.holds(slug, run.sha, sha)
        if (!compared.ok) return compared
        holds = compared.value
      }
      if (!holds) continue
      const { unruled: none, ...judgement } = await ruled(slug, run)
      if (!none) return ok(judgement)
      unruled ??= judgement
    }
    if (unruled) return ok(unruled)
    if (change) {
      const inert = await forge.inert(slug, change, paths)
      if (!inert.ok) return inert
      if (inert.value) return ok({ state: 'inert' })
    }
    return ok({ state: 'waiting', ran: false, words: 'no full run that holds it has ended' })
  }

  return {
    async of({ repo, sha, also = [], base, workflow, paths }) {
      const looked = await forge.look(repo, workflow)
      if (!looked.ok) return looked
      const { branch, runs, changes } = looked.value
      if (base && base !== branch) return ok(null)
      const others = changes
        .map((change) => change.after)
        .filter((after) => after !== sha && also.some((commit) => after.startsWith(commit)))
      const judged: Judged[] = []
      for (const one of [sha, ...others]) {
        const judgement = await judge(looked.value, one, paths)
        if (!judgement.ok) return judgement
        judged.push({ sha: one, tested: runs.some((run) => run.sha === one), judgement: judgement.value })
      }
      return ok(judged)
    },
  }
}
