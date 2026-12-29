import type { ThreadActView } from '@software-factory/contract'
import { EyeIcon, PlayIcon, SquareIcon } from '@phosphor-icons/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, linkOptions } from '@tanstack/react-router'
import { notify, useNow } from 'basalt-ui'
import { navTarget } from 'basalt-ui/router'
import { Button } from 'basalt-ui/ui/button'
import { Card, CardLink } from 'basalt-ui/ui/card'
import { ChangeRow, PlanBar } from '@/components/mark'
import { pauseIssue, pausePlan, resumePlan } from '@/lib/api'
import { changeId } from '@/lib/mark'
import { endWords } from '@/lib/plan-roadmap'
import { asLandedWords, issueWords, planStand, planWords } from '@/lib/talk'
import { readHeld } from '@/queries/threads'

/**
 * The cards a chat's turn leaves: a plan that was landed and runs already, and an Issue that was filed. Stop is a hold
 * recorded as his; a card shows the state the record then says, never what was clicked.
 */

/** A button's words in the one-line card: below the regular width they are its name alone, so the title keeps room. */
const NARROW_LABEL = 'sr-only @regular:not-sr-only'

/** Opens what a card's work shipped, on the Result tab. */
function Look({ onLook, labelClassName }: { onLook: () => void; labelClassName?: string }) {
  return (
    <Button variant="secondary" size="sm" onClick={onLook}>
      <EyeIcon />
      <span className={labelClassName}>Look at it</span>
    </Button>
  )
}

/** One write of a card: a toast for the answer, and the chat read again for the state. */
function useHold(thread: number, write: () => Promise<unknown>, words: { done: string; failed: string }) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: write,
    onSuccess: async () => {
      notify('success', { message: words.done })
      // the write is recorded: a failed re-read says so of the card, never of the hold
      await readHeld(client, thread).catch(() =>
        notify('warning', { message: 'The card could not be read again. It catches up on the next read' }),
      )
    },
    onError: (error) => notify('error', { title: words.failed, message: error.message }),
  })
}

export function PlanCard({
  thread,
  act,
  planRef,
  later,
  onLook,
}: {
  thread: number
  act: ThreadActView
  planRef: string
  /** one line for each later landing of the plan */
  later: readonly string[]
  onLook: (() => void) | null
}) {
  const now = useNow(60_000)
  const stop = useHold(thread, () => pausePlan(planRef), { done: 'Stopped. No new step starts', failed: 'Not stopped' })
  const goOn = useHold(thread, () => resumePlan(planRef), { done: 'Its steps may start again', failed: 'Not resumed' })
  const plan = act.plan
  if (!plan) return null
  const stand = planStand(plan, act.state)
  const words = planWords(plan, stand)
  const ends = plan.end && stand !== 'finished' ? endWords(plan.end, now) : null
  const project = planRef.split('/')[0] ?? planRef
  // the chat's own read carries the roadmap's steps and counts, and moves with the card
  const figures = { built: plan.built, total: plan.total, steps: plan.steps, now: null, end: null }
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid="talk-plan" data-plan={planRef} data-shot="plan-card">
      <Card>
        <CardLink
          href={navTarget(linkOptions({ to: '/projects/$name/plan', params: { name: project } }))}
          label={`${plan.name}: open its plan`}
        />
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex min-w-0 items-baseline justify-between gap-2">
            <span className="min-w-0 text-md font-semibold tracking-tight wrap-anywhere">{plan.name}</span>
            <span className="shrink-0 text-sm text-muted-foreground" data-testid="talk-plan-state">
              {words.state}
            </span>
          </div>
          {plan.outcome ? <p className="min-w-0 text-sm wrap-anywhere">{plan.outcome}</p> : null}
          {words.stands ? (
            <p className="text-sm text-muted-foreground" data-testid="talk-plan-stands">
              {words.stands}
            </p>
          ) : null}
          {plan.next ? (
            <p className="text-sm text-muted-foreground" data-testid="talk-plan-next">
              {[plan.next, ends && (plan.end?.endsAt ? `ends ${ends}` : null)].filter(Boolean).join(' · ')}
            </p>
          ) : null}
          <p className="text-sm text-muted-foreground tabular-nums">{asLandedWords(act.detail)}</p>
          {plan.total > 0 ? (
            <PlanBar plan={planRef} name={plan.name} figures={figures} end={null} countTestId="talk-plan-built" />
          ) : null}
          {onLook || stand === 'running' || stand === 'stopped' ? (
            <div className="relative z-1 flex flex-wrap gap-2">
              {onLook ? <Look onLook={onLook} /> : null}
              {stand === 'running' ? (
                <Button variant="secondary" size="sm" disabled={stop.isPending} onClick={() => stop.mutate()}>
                  <SquareIcon />
                  Stop
                </Button>
              ) : null}
              {stand === 'stopped' ? (
                <Button variant="secondary" size="sm" disabled={goOn.isPending} onClick={() => goOn.mutate()}>
                  <PlayIcon />
                  Go on
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </Card>
      {later.map((line, index) => (
        <p key={`${index}:${line}`} className="text-sm text-muted-foreground" data-testid="talk-plan-later">
          {line}
        </p>
      ))}
    </div>
  )
}

export function IssueCard({
  thread,
  act,
  number,
  onLook,
}: {
  thread: number
  act: ThreadActView
  number: string
  onLook: (() => void) | null
}) {
  const stop = useHold(thread, () => pauseIssue(number), { done: `Stopped #${number}`, failed: 'Not stopped' })
  const state = act.state ?? 'closed'
  return (
    <ChangeRow change={changeId(Number(number))} className="@container">
      <Card>
        <div
          className="flex min-w-0 items-center gap-3"
          data-testid="talk-issue"
          data-issue={number}
          data-shot="issue-card"
        >
          <Link
            to="/issues/$id"
            params={{ id: number }}
            className="min-w-0 flex-1 truncate py-0.5 text-sm underline-offset-2 hover:underline"
          >
            {act.title ?? `#${number}`}
          </Link>
          <span className="shrink-0 text-sm text-muted-foreground" data-testid="talk-issue-state">
            {issueWords(state, act.wait)}
          </span>
          {onLook ? <Look onLook={onLook} labelClassName={NARROW_LABEL} /> : null}
          {act.stops ? (
            <Button variant="secondary" size="sm" disabled={stop.isPending} onClick={() => stop.mutate()}>
              <SquareIcon />
              <span className={NARROW_LABEL}>Stop</span>
            </Button>
          ) : null}
        </div>
      </Card>
    </ChangeRow>
  )
}
