import type { IssueSpans } from '@software-factory/contract'
import type { SQL } from 'bun'
import { CAUSE_WORDS, lostOf, lostSentence, splitOf, usualOf } from '../domains/improve/lost.ts'
import { readIssueSpans, type IssueSpansOptions } from '../read/issue-spans.ts'

/** The life of one change as spans with what was lost of it; null where there is no such Issue. */
export async function issueSpans(sql: SQL, issue: string, options: IssueSpansOptions): Promise<IssueSpans | null> {
  const times = await readIssueSpans(sql, issue, options)
  if (!times) return null
  const stretches = lostOf(times.spans, times.facts)
  const lostMs = stretches.reduce((sum, s) => sum + s.to.getTime() - s.from.getTime(), 0)
  return {
    ...times.view,
    lost: stretches.map((s) => ({
      from: s.from.toISOString(),
      to: s.to.toISOString(),
      cause: s.cause,
      words: CAUSE_WORDS[s.cause],
      repair: times.repairs.get(`lost_minutes:${s.cause}`) ?? null,
    })),
    lostMinutes: Math.round(lostMs / 6000) / 10,
    lostSentence: lostSentence(stretches),
    split: splitOf(times.spans, options.now),
    usual: usualOf(times.usual),
  }
}
