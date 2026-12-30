import type { ReadIssueDetail } from '@software-factory/contract'
import { drawerLink } from '@/components/yours/link'
import { Link } from '@tanstack/react-router'
import { Alert } from 'basalt-ui/ui/alert'
import { buttonVariants } from 'basalt-ui/ui/button'
import { AgentAsked, QuestionDock } from '@/components/questions/card'
import { type Waiting, waitingOnYou } from '@/lib/issue-page'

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
            <Link {...drawerLink(waiting.id)} className={BUTTON}>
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
