import type { ReadIssueDetail } from '@software-factory/contract'
import { Lozenge } from '@/components/kit/lozenge'
import { regressionCount } from '@/lib/issue-page'

/** What is unusual about a change, said in its head. */
export function badges(issue: ReadIssueDetail): React.ReactNode[] {
  const regressions = regressionCount(issue)
  return [
    regressions > 0 ? <Lozenge key="regressed" tone="bad">{`Regressed ${regressions}×`}</Lozenge> : null,
    issue.gate ? (
      <Lozenge key="gate" tone="accent">
        Owner gate
      </Lozenge>
    ) : null,
  ]
}
