import { type Run, runProcess } from '../../server/src/adapters/process.ts'
import { AgwReview } from '../../server/src/adapters/quality/review.ts'
import { reviewOf } from '../../server/src/domains/quality/evidence.ts'
import { git, work } from './land-support.ts'

/** Imported by land-resolved.test.ts only: the server's review reading is kept out of every other land test's import graph. */
/**
 * The ship's review read of what landed as `base..head`, with an agw that covers `reviewed` and calls the landed commits
 * `stale` picks uncovered, as the ledger does after a land that rewrote them.
 */
export async function shipReads(input: {
  base: string
  head: string
  reviewed: string
  stale: (subject: string) => boolean
}) {
  const { base, head, reviewed } = input
  const landed = (await git(work, 'log', '--reverse', '--format=%H %s', `${base}..${head}`)).split('\n').map((line) => {
    const [sha = '', ...subject] = line.split(' ')
    return { sha, subject: subject.join(' '), required: 'standard', reason: 'stale' }
  })
  const stale = landed.filter(({ subject }) => input.stale(subject))
  const run: Run = async (cmd, timeoutMs, options) => {
    if (cmd[0] !== 'agw') return runProcess(cmd, timeoutMs, options)
    if (cmd[2] === 'route') return { exitCode: 0, stdout: '{"tier":"standard"}' }
    const answer = cmd.includes(reviewed)
      ? { covered: true, commits: [{ sha: head, subject: '', required: 'standard', coveredBy: 'rv_1' }], uncovered: [] }
      : { covered: false, commits: landed, uncovered: stale.map(({ sha }) => sha) }
    return { exitCode: 0, stdout: JSON.stringify(answer) }
  }
  const ranges = [{ base, head }]
  const read = await new AgwReview({ bin: 'agw', run }).read({ repo: work, ranges, issue: 7 })
  return {
    stale: stale.map(({ subject }) => subject),
    status: reviewOf({ ranges, read: read.ok ? read.value : null, problem: null }).status,
  }
}
