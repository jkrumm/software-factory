import type { ReadIssueDetail } from '@software-factory/contract'
import { ThingMore } from '@/components/acts/thing-more'
import { agentOver } from '@/lib/agent'
import { needsFilters } from '@/lib/filters'
import { Link } from '@tanstack/react-router'
import { Alert } from 'basalt-ui/ui/alert'
import { buttonVariants } from 'basalt-ui/ui/button'
import { Answer } from '@/components/page'
import { InfoHint } from '@/components/kit/info-hint'
import { KindBadge } from '@/components/kit/kind-badge'
import { Lozenge } from '@/components/kit/lozenge'
import { AgentAsked, QuestionDock } from '@/components/questions/card'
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

const BUTTON = buttonVariants({ variant: 'primary', size: 'sm' })

/** What waits on the owner: what to do and the one way there. */
function WaitingStrip({ waiting }: { waiting: Waiting }) {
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

/** The page of the newest attempt's agent, at work and afterwards. */
function AgentLink({ issue }: { issue: ReadIssueDetail }) {
  const session = issue.sessions.at(-1)
  if (!session) return null
  return (
    <Link
      to="/agents/$id"
      params={{ id: session.id }}
      className="underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
    >
      {agentOver(issue, session.id) ? 'What its agent said' : 'Watch its agent'}
    </Link>
  )
}

/** Its kind, its state and what is special about it. */
function Badges({ issue, waiting }: { issue: ReadIssueDetail; waiting: boolean }) {
  const kind = kindOf(issue.kind)
  const regressions = regressionCount(issue)
  return (
    <span className="inline-flex flex-wrap items-center gap-2 align-middle">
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
    </span>
  )
}

/** The title with its state and dates in one line: the head of the page and of the peek. The Console only links here: it never starts or cancels. */
export function IssueAnswer({ issue, now }: { issue: ReadIssueDetail; now: number }) {
  const waiting = waitingOnYou(issue)
  const closedAt = issue.state === 'closed' ? issue.closedAt : null
  return (
    <Answer
      sentence={issue.title}
      aside={<ThingMore thing={{ kind: 'change', number: issue.id }} label="Change actions" />}
      facts={[
        <Badges key="state" issue={issue} waiting={waiting !== null} />,
        <span key="filed">
          Filed <Ago iso={issue.createdAt} now={now} />
        </span>,
        <span key="moved">
          {closedAt ? 'closed' : 'updated'} <Ago iso={closedAt ?? issue.updatedAt} now={now} />
        </span>,
        issue.size ? `size ${sizeLetter(issue.size)}` : null,
        waiting?.since ? `on you for ${waitedWords(now - Date.parse(waiting.since))}` : null,
        issue.sessions.length > 0 ? <AgentLink key="agent" issue={issue} /> : null,
      ]}
    />
  )
}

/** What waits on the owner here: a question on its card, else the strip. Null: nothing does. */
export function Asked({ issue }: { issue: ReadIssueDetail }) {
  const waiting = waitingOnYou(issue)
  const { questions } = issue.atOwner
  // a question is answered here, on its card; the strip only speaks of what has none
  const strip = waiting?.kind === 'decision' && questions.length !== 0 ? null : waiting
  if (!strip && questions.length === 0) return null
  return (
    <>
      {strip ? <WaitingStrip waiting={strip} /> : null}
      {questions.length === 0 ? null : (
        <div className="max-w-xl">
          <QuestionDock
            cards={questions.map((one) => ({
              key: one.id,
              render: (step) => <AgentAsked question={one} step={step} />,
            }))}
          />
        </div>
      )}
    </>
  )
}

/** What stands first under the head: what it is about and what waits on the owner. */
export function IssueLead({ issue }: { issue: ReadIssueDetail }) {
  const summary = descriptions(issue).header
  if (!summary && !waitingOnYou(issue) && issue.atOwner.questions.length === 0) return null
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {summary ? <p className="max-w-xl text-sm text-muted-foreground">{summary}</p> : null}
      <Asked issue={issue} />
    </div>
  )
}
