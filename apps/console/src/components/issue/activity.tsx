import {
  AlarmIcon,
  ArrowCounterClockwiseIcon,
  ArrowFatLinesUpIcon,
  CheckCircleIcon,
  CircleIcon,
  FilePlusIcon,
  FlagCheckeredIcon,
  GavelIcon,
  HandIcon,
  HourglassIcon,
  type Icon,
  NoteIcon,
  PlayIcon,
  QuestionIcon,
  RocketIcon,
  SealIcon,
  SkullIcon,
  StopIcon,
  WrenchIcon,
  EyeIcon,
  ChatCircleIcon,
  PaperPlaneTiltIcon,
  SlidersIcon,
} from '@phosphor-icons/react'
import type { ReadIssueDetail } from '@software-factory/contract'
import { Button } from 'basalt-ui/ui/button'
import { useState } from 'react'
import { Section } from 'basalt-ui/page'
import { EmptyState } from '@/components/kit/empty-state'
import { type Step, StepRail, stepSpanWords } from '@/components/kit/step-rail'
import { type ActivityStep, activityGroups, milestoneActivity, milestoneLines } from '@/lib/issue-page'

/** The icon of each event kind (`domains/work/events.ts`); a kind not listed is a circle. */
const KIND_ICON: Record<string, Icon> = {
  filed: FilePlusIcon,
  settled: GavelIcon,
  admitted: PlayIcon,
  lead_started: PlayIcon,
  lead_gone: SkullIcon,
  seated: SlidersIcon,
  noted: NoteIcon,
  amended: NoteIcon,
  ask_refused: QuestionIcon,
  asked: QuestionIcon,
  answered: ChatCircleIcon,
  submitted: PaperPlaneTiltIcon,
  verdict_given: SealIcon,
  errand_raised: HandIcon,
  errand_done: CheckCircleIcon,
  deferred: HourglassIcon,
  stalled: StopIcon,
  moved_up: ArrowFatLinesUpIcon,
  handed_over: ArrowFatLinesUpIcon,
  woken: AlarmIcon,
  shipped: RocketIcon,
  watch_passed: EyeIcon,
  regressed: ArrowCounterClockwiseIcon,
  reopened: WrenchIcon,
  cancelled: StopIcon,
  closed: FlagCheckeredIcon,
}

const iconed = ({ kind, ...step }: ActivityStep): Step => ({
  ...step,
  icon: step.failed ? undefined : (KIND_ICON[kind] ?? CircleIcon),
})

/** The milestones; the agents' own steps, by attempt and with their durations, behind one button. */
export function Activity({ issue, now }: { issue: ReadIssueDetail; now: number }) {
  const [agentSteps, setAgentSteps] = useState(false)
  if (issue.timeline.length === 0)
    return (
      <EmptyState
        title="Nothing has happened to this Issue yet."
        cause="Its first event shows here when a lead starts or a note arrives."
      />
    )
  const hidden = issue.timeline.length > milestoneLines(issue.timeline).length
  const groups = agentSteps
    ? activityGroups({ timeline: issue.timeline, sessions: issue.sessions, now, closed: issue.state === 'closed' })
    : []
  // one scale for every attempt, said in the caption over them
  const longestMs = Math.max(0, ...groups.flatMap((group) => group.steps.map((step) => step.durationMs ?? 0)))
  return (
    <div className="@container flex flex-col gap-4">
      {hidden ? (
        <div className="flex items-center justify-end gap-3">
          {agentSteps && longestMs > 0 ? (
            // the bars show only where there is room for them, and so does what they mean
            <p className="mr-auto hidden text-xs text-muted-foreground @regular:block">
              Bar: time until the next step. A full bar is {stepSpanWords(longestMs)}.
            </p>
          ) : null}
          <Button variant="ghost" size="sm" onClick={() => setAgentSteps(!agentSteps)}>
            {agentSteps ? 'Hide agent steps' : 'Show agent steps'}
          </Button>
        </div>
      ) : null}
      {agentSteps ? (
        <div className="flex flex-col gap-8">
          {groups.map((group) => (
            <Section divided key={group.key} title={group.title} headingLevel={3}>
              <StepRail wrap longestMs={longestMs} steps={group.steps.map(iconed)} />
            </Section>
          ))}
        </div>
      ) : (
        <StepRail wrap steps={milestoneActivity(issue.timeline).map(iconed)} />
      )}
    </div>
  )
}
