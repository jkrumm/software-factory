import type { ReadIssueDetail } from '@software-factory/contract'
import { needsFilters } from '@/lib/filters'
import { Link } from '@tanstack/react-router'
import { Facts } from 'basalt-ui/page'
import { KindBadge } from '@/components/kit/kind-badge'
import { Lozenge } from '@/components/kit/lozenge'
import { durationWords } from '@/components/kit/step-rail'
import { kindOf, lozengeStateOf, nextActions, regressionCount } from '@/lib/issue-page'
import { spanWords } from '@/lib/needs'
import { Ago } from './ago'
import { ProjectChip } from './project-chip'
import { LINK_CLASS } from './source-link'

const seatWords = ({ tier, effort, role }: NonNullable<ReadIssueDetail['ranOn']>) =>
  [tier, effort, role].filter(Boolean).join(' · ')

/** Title, state, the owner's next moves as links, and the facts. The Console only links: it never starts or cancels. */
export function Header({ issue, now, narrow }: { issue: ReadIssueDetail; now: number; narrow?: boolean }) {
  const { insights } = issue
  const kind = kindOf(issue.kind)
  const regressions = regressionCount(issue)
  const { decisionId, artifactId } = nextActions(issue)
  const closedAt = issue.state === 'closed' ? issue.closedAt : null
  return (
    <header className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {kind ? <KindBadge kind={kind} /> : null}
          <Lozenge state={lozengeStateOf(issue)} />
          {issue.waitingOnOwner ? <Lozenge tone="warn">On you</Lozenge> : null}
          {issue.gate ? <Lozenge tone="accent">Owner gate</Lozenge> : null}
          {regressions > 0 ? <Lozenge tone="bad">{`Regressed ${regressions}×`}</Lozenge> : null}
          <ProjectChip name={issue.repoName} />
        </div>
        {/* oxlint-disable-next-line basalt/primitive-bypass -- the Issue's own title, under its badges, on the page and in the peek; Section titles parts with h2 and h3, and the peek has no PageBar; upstream:5764 */}
        <h1 className="font-heading text-xl font-semibold tracking-tight">{issue.title}</h1>
        {issue.summary ? <p className="max-w-xl text-sm text-muted-foreground">{issue.summary}</p> : null}
        <nav aria-label="Next moves" className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
          {decisionId ? (
            <Link to="/needs-you" {...needsFilters.field.item.link(decisionId)} className={LINK_CLASS}>
              Answer on Needs you
            </Link>
          ) : null}
          {artifactId ? (
            <Link to="/artifacts/$id" params={{ id: artifactId }} className={LINK_CLASS}>
              Give a verdict
            </Link>
          ) : null}
          <Link to="/chain" className={LINK_CLASS}>
            See it in Work
          </Link>
        </nav>
      </div>
      <Facts
        layout="stacked"
        columns={narrow ? 3 : 4}
        rows={[
          { label: 'Created', value: <Ago iso={issue.createdAt} now={now} className="font-mono text-xs" /> },
          closedAt
            ? { label: 'Closed', value: <Ago iso={closedAt} now={now} className="font-mono text-xs" /> }
            : { label: 'Updated', value: <Ago iso={issue.updatedAt} now={now} className="font-mono text-xs" /> },
          { label: 'Elapsed', value: <span className="tabular-nums">{spanWords(insights.elapsedMs)}</span> },
          { label: 'Active time', value: <span className="tabular-nums">{durationWords(insights.workingMs)}</span> },
          { label: 'Attempts', value: <span className="tabular-nums">{insights.attempts}</span> },
          { label: 'Size', value: issue.size ? `${issue.size.charAt(0).toUpperCase()}${issue.size.slice(1)}` : '–' },
          { label: 'Seat', value: issue.ranOn ? seatWords(issue.ranOn) : '–' },
        ]}
      />
    </header>
  )
}
