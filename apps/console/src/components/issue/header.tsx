import type { ReadIssueDetail } from '@software-factory/contract'
import { agentOver } from '@/lib/agent'
import { needsFilters } from '@/lib/filters'
import { Link } from '@tanstack/react-router'
import { Heading } from 'basalt-ui/page'
import { Alert } from 'basalt-ui/ui/alert'
import { buttonVariants } from 'basalt-ui/ui/button'
import { InfoHint } from '@/components/kit/info-hint'
import { KindBadge } from '@/components/kit/kind-badge'
import { Lozenge } from '@/components/kit/lozenge'
import {
  descriptions,
  kindOf,
  lozengeStateOf,
  regressionCount,
  sizeLetter,
  type Waiting,
  waitedWords,
  waitingOnYou,
} from '@/lib/issue-page'
import { Ago } from './ago'
import { ProjectChip } from './project-chip'

const BUTTON = buttonVariants({ variant: 'primary', size: 'sm' })

/** What waits on the owner: what to do and the one way there. */
export function WaitingStrip({ waiting }: { waiting: Waiting }) {
  return (
    <section aria-label="Waits on you" className="min-w-0">
      <Alert tone="warn" className="*:last:flex-1 @regular:items-center">
        <div className="flex flex-wrap items-center justify-between gap-3 text-foreground">
          <p className="max-w-xl min-w-0">
            <span className="font-semibold">Waits on you.</span> {waiting.what}
          </p>
          {waiting.kind === 'decision' ? (
            <Link to="/needs-you" {...needsFilters.field.item.link(waiting.id)} className={BUTTON}>
              {waiting.action}
            </Link>
          ) : (
            <Link to="/artifacts/$id" params={{ id: waiting.id }} className={BUTTON}>
              {waiting.action}
            </Link>
          )}
        </div>
      </Alert>
    </section>
  )
}

/** Parts the meta line's items; on a narrow column the gap alone does, so no line ends in a dot. */
const Dot = () => (
  <span aria-hidden="true" className="hidden @regular:inline">
    ·
  </span>
)

/** Filed, last move, size and, while it waits, for how long: one line. */
function Meta({ issue, now, since }: { issue: ReadIssueDetail; now: number; since: string | undefined }) {
  const closedAt = issue.state === 'closed' ? issue.closedAt : null
  return (
    <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground @regular:gap-x-2">
      <span>
        Filed <Ago iso={issue.createdAt} now={now} />
      </span>
      <Dot />
      <span>
        {closedAt ? 'closed' : 'updated'} <Ago iso={closedAt ?? issue.updatedAt} now={now} />
      </span>
      {issue.size ? (
        <>
          <Dot />
          <span>size {sizeLetter(issue.size)}</span>
        </>
      ) : null}
      {since ? (
        <>
          <Dot />
          <span>waiting {waitedWords(now - Date.parse(since))}</span>
        </>
      ) : null}
    </p>
  )
}

/** The page of the newest attempt's agent, at work and afterwards. */
function AgentLink({ issue }: { issue: ReadIssueDetail }) {
  const session = issue.sessions.at(-1)
  if (!session) return null
  return (
    <p className="text-sm">
      <Link
        to="/agents/$id"
        params={{ id: session.id }}
        className="underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
      >
        {agentOver(issue, session.id) ? 'What its agent said' : 'Watch its agent'}
      </Link>
    </p>
  )
}

/** Title, state, what waits on the owner and the dates. The Console only links: it never starts or cancels. */
export function Header({ issue, now }: { issue: ReadIssueDetail; now: number }) {
  const kind = kindOf(issue.kind)
  const regressions = regressionCount(issue)
  const waiting = waitingOnYou(issue)
  const summary = descriptions(issue).header
  return (
    <header className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {kind ? <KindBadge kind={kind} /> : null}
        <Lozenge state={lozengeStateOf(issue)} />
        {issue.waitingOnOwner || waiting ? <Lozenge tone="warn">On you</Lozenge> : null}
        {issue.gate ? (
          <span className="inline-flex items-center">
            <Lozenge tone="accent">Owner gate</Lozenge>
            <InfoHint word="owner gate" />
          </span>
        ) : null}
        {regressions > 0 ? <Lozenge tone="bad">{`Regressed ${regressions}×`}</Lozenge> : null}
        <ProjectChip name={issue.repoName} />
      </div>
      <Heading level={1} size="headline">
        {issue.title}
      </Heading>
      {summary ? <p className="max-w-xl text-sm text-muted-foreground">{summary}</p> : null}
      {waiting ? <WaitingStrip waiting={waiting} /> : null}
      <Meta issue={issue} now={now} since={waiting?.since} />
      <AgentLink issue={issue} />
    </header>
  )
}
