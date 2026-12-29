import type { ThreadActView } from '@software-factory/contract'
import { EyeIcon, PencilSimpleIcon, PlayIcon, SquareIcon } from '@phosphor-icons/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, linkOptions } from '@tanstack/react-router'
import { notify, useNow } from 'basalt-ui'
import { Facts } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { Button } from 'basalt-ui/ui/button'
import { Card, CardLink } from 'basalt-ui/ui/card'
import { ChangeRow, MarkLegend, PlanBar, PlanLine } from '@/components/mark'
import { pauseIssue, pausePlan, resumePlan } from '@/lib/api'
import { changeId } from '@/lib/mark'
import { format } from '@/lib/format'
import { endWords, projectOfPlan } from '@/lib/plan-roadmap'
import { asLandedWords, ifStartedWords, issueWords, planStand, planWords, takesWords } from '@/lib/talk'
import { readHeld } from '@/queries/threads'

/**
 * What a chat's turn leaves: a plan that was landed and an Issue that was filed. Only what waits for him is a raised card:
 * a plan that waits for his start, and a running one where the side does not show it. Stop is a hold recorded as his; what
 * stands shows the state the record then says, never what was clicked.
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
  beside,
  onLook,
  onChange,
}: {
  thread: number
  act: ThreadActView
  planRef: string
  /** one line for each later landing of the plan */
  later: readonly string[]
  /** the side shows the plan's work: the talk holds it as one line */
  beside: boolean
  onLook: (() => void) | null
  /** he wants to say what is to change in this plan */
  onChange: (plan: { plan: string; name: string }) => void
}) {
  const now = useNow(60_000)
  const stop = useHold(thread, () => pausePlan(planRef), { done: 'Stopped. No new step starts', failed: 'Not stopped' })
  const goOn = useHold(thread, () => resumePlan(planRef), { done: 'Its steps may start again', failed: 'Not resumed' })
  const plan = act.plan
  if (!plan) return null
  const stand = planStand(plan, act.state)
  // while a step can start, the key and the head already say where it stands
  const stands =
    stand === 'running' && plan.steps.some((step) => step.kind === 'can_start') ? null : planWords(plan, stand)
  // the chat's own read carries the roadmap's steps and counts, and moves with the card
  const figures = { built: plan.built, total: plan.total, steps: plan.steps, now: null, end: null }
  const after = later.map((line, index) => (
    <p key={`${index}:${line}`} className="text-sm text-muted-foreground" data-testid="talk-plan-later">
      {line}
    </p>
  ))
  // the one hold a plan has, on the card and on the line alike: stop it, or let it go on
  const hold =
    stand === 'running' || stand === 'stopped' ? (
      <Button
        variant="secondary"
        size="sm"
        className="relative z-1 shrink-0"
        disabled={(stand === 'running' ? stop : goOn).isPending}
        onClick={() => (stand === 'running' ? stop : goOn).mutate()}
      >
        {stand === 'running' ? <SquareIcon /> : <PlayIcon />}
        {stand === 'running' ? 'Stop the plan' : 'Go on'}
      </Button>
    ) : null
  if (beside && stand !== 'proposed')
    return (
      <div className="flex min-w-0 flex-col gap-1" data-testid="talk-plan" data-plan={planRef}>
        <PlanLine plan={planRef} name={plan.name} figures={figures} act={hold} />
        {after}
      </div>
    )
  const ends = plan.end?.endsAt && stand === 'running' ? `ends ${endWords(plan.end, now)}` : null
  const takes = takesWords(plan.ifStarted?.hoursLeft ?? null, plan.atOnce)
  const left = plan.total - plan.built
  const started = format.time(new Date(act.at), { hour: '2-digit', minute: '2-digit' })
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid="talk-plan" data-plan={planRef} data-shot="plan-card">
      <Card>
        <CardLink
          href={navTarget(linkOptions({ to: '/projects/$name/plan', params: { name: projectOfPlan(planRef) } }))}
          label={`${plan.name}: open its plan`}
        />
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex min-w-0 items-start justify-between gap-2">
            <span className="min-w-0 text-md font-semibold tracking-tight wrap-anywhere">{plan.name}</span>
            {hold}
          </div>
          {plan.outcome ? <p className="min-w-0 text-sm wrap-anywhere">{plan.outcome}</p> : null}
          {stands ? (
            <p className="text-sm text-muted-foreground" data-testid="talk-plan-stands">
              {stands}
            </p>
          ) : null}
          {plan.total > 0 ? (
            <PlanBar plan={planRef} name={plan.name} figures={figures} end={ends} countTestId="talk-plan-built" />
          ) : null}
          {stand === 'proposed' ? (
            <>
              <Facts
                rows={[
                  ...(plan.ifStarted ? [{ label: 'Ends', value: ifStartedWords(plan.ifStarted, now) }] : []),
                  ...(takes ? [{ label: 'Takes', value: takes }] : []),
                  { label: 'Size', value: asLandedWords(act.detail) },
                  ...(plan.notLookedAt ? [{ label: 'Not looked at', value: plan.notLookedAt }] : []),
                ]}
              />
              <div className="relative z-1 flex flex-wrap gap-2">
                <Button variant="primary" size="sm" disabled={goOn.isPending} onClick={() => goOn.mutate()}>
                  <PlayIcon />
                  Start {left} {left === 1 ? 'step' : 'steps'}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => onChange({ plan: planRef, name: plan.name })}>
                  <PencilSimpleIcon />
                  Change it in words
                </Button>
              </div>
            </>
          ) : (
            <>
              <MarkLegend steps={plan.steps} />
              <p className="text-sm text-muted-foreground tabular-nums">
                Landed {started} · {asLandedWords(act.detail)}
              </p>
            </>
          )}
          {onLook ? (
            <div className="relative z-1 flex">
              <Look onLook={onLook} />
            </div>
          ) : null}
        </div>
      </Card>
      {after}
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
      <div
        className="flex min-h-8 min-w-0 items-center gap-3"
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
    </ChangeRow>
  )
}
