import type { PortError, Result } from '../../kernel/result.ts'
import type { Check } from './watch.ts'

/**
 * How the Watch judges a landed commit of a repo with a `batch` rule that has no CI run of its own: by the first full run
 * that contains it, and by that run's stored verdict where it is red.
 */

/** One full run is allowed this long, beside the longest wait for it to start (`batch.after`). */
const RUN_MS = 60 * 60_000
/** A run that ended red may take this much longer for its verdict (the loop `batch` gives up well before). */
const VERDICT_MS = 2 * 60 * 60_000

export type BatchJudgement =
  /** plan files alone: no test reads them, and no run is started for them */
  | { state: 'inert' }
  /** a full run that holds the commit passed, or was red only by chance */
  | { state: 'passed'; sha: string }
  /** its verdict: the changes it names, none where it could name none */
  | { state: 'red'; sha: string; culprits: readonly string[]; words: string }
  /** no verdict yet. `ran`: a full run that holds the commit ended red and is still being looked into */
  | { state: 'waiting'; ran: boolean; words: string }

export interface Judged {
  sha: string
  /** a full run, ended or not, is of exactly this commit */
  tested: boolean
  judgement: BatchJudgement
}

export interface BatchJudge {
  /** `sha` first, then those of `also` that are landings of their own, newest first. Null: `base` is not the default branch */
  of(input: {
    repo: string
    sha: string
    also?: readonly string[]
    base?: string
    workflow: string
    paths: readonly string[]
  }): Promise<Result<readonly Judged[] | null, PortError>>
}

const short = (sha: string): string => sha.slice(0, 7)

/**
 * The `ci` check of a ship's landings, `sha` (the newest) first: one a red names makes it red, else one that still waits
 * makes it wait. A full run that passed the newest holds the others, so it answers for all.
 */
export function shipCheck(judged: readonly Judged[], input: { since: Date | null; now: Date; afterMs: number }): Check {
  const needing = judged.filter((one) => one.judgement.state !== 'inert')
  const [newest, ...older] = (needing.length > 0 ? needing : judged.slice(0, 1)).map((one) => ({
    state: one.judgement.state,
    check: batchCheck(one.judgement, { ...input, sha: one.sha }),
  }))
  if (!newest) return { name: 'ci', ok: true, detail: 'no landed commit to judge' }
  if (newest.state === 'passed') return newest.check
  const all = [newest, ...older].map((one) => one.check)
  const red = all.find((check) => !check.ok && !check.inherited && !check.blocked)
  return red ?? all.find((check) => check.waits) ?? newest.check
}

/**
 * The `ci` check of such a commit. A red goes to the change its verdict names; for every other commit of the run it is
 * `inherited`. While there is no verdict the check waits (`waits`: a red of another check still counts), for the longest
 * batch wait plus one run, then it is red.
 */
export function batchCheck(
  judgement: BatchJudgement,
  /** `since`: when it landed; null (unknown) counts as long ago, so an unjudged one waits for nothing */
  input: { sha: string; since: Date | null; now: Date; afterMs: number },
): Check {
  const name = 'ci'
  const sha = short(input.sha)
  switch (judgement.state) {
    case 'inert':
      return { name, ok: true, detail: `no full run needed for ${sha}: it changes nothing a full run tests` }
    case 'passed':
      return { name, ok: true, detail: `proven for ${sha} by the full run of ${short(judgement.sha)}` }
    case 'red':
      if (judgement.culprits.includes(input.sha)) return { name, ok: false, detail: judgement.words }
      return { name, ok: false, inherited: true, detail: `not named for ${sha}. ${judgement.words}` }
    case 'waiting': {
      const limit = input.afterMs + RUN_MS
      const age = input.since ? input.now.getTime() - input.since.getTime() : Number.POSITIVE_INFINITY
      if (age <= limit + (judgement.ran ? VERDICT_MS : 0))
        return { name, ok: false, blocked: true, waits: true, detail: `${sha} waits for its batch: ${judgement.words}` }
      return {
        name,
        ok: false,
        detail: `no full run judged ${sha} within ${Math.round(limit / 60_000)} min of its landing: ${judgement.words}`,
      }
    }
  }
}
