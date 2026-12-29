import type { PlanGraphModel, PlanGraphNode, PlanRoadmapModel } from '@software-factory/contract'
import { ChatCircleIcon, PencilSimpleIcon } from '@phosphor-icons/react'
import { useNavigate } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { ChainView } from 'basalt-ui/cards'
import { DividedItem, DividedList, Heading, QueryState } from 'basalt-ui/page'
import { Button, Pressable } from 'basalt-ui/ui/button'
import { Menu, MenuContent, MenuItem, MenuTrigger } from 'basalt-ui/ui/menu'
import { Progress } from 'basalt-ui/ui/progress'
import { useMemo, type ReactNode } from 'react'
import { ChainSkeleton } from '@/components/skeletons'
import { AskAbout, useAsk, useChatsOn } from '@/components/talk/ask-about'
import { PlanWords, type PlanWordsActs } from '@/components/talk/plan-words'
import { openPeek } from '@/lib/peek'
import {
  blockersInOrder,
  drawnSteps,
  openPlan,
  planEnd,
  planFigures,
  stepLine,
  type ChatPlan,
  type PlanFigures,
} from '@/lib/talk'
import { usePlanGraph } from '@/queries/plans'
import { usePlanRoadmap } from '@/queries/roadmap'

/** Wide enough for a title of five or six words and the line under it. */
const STEP = { width: 200, height: 64 }

const countWords = ({ built, total }: PlanFigures): string | null =>
  built === null || total === null ? null : `${built} of ${total}`

/** The bar, the count and the end of one plan; a plan the roadmap no longer carries has none. */
function Bar({ name, figures, end }: { name: string; figures: PlanFigures; end: string | null }) {
  const count = countWords(figures)
  if (count === null) return null
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Progress
        aria-label={`Steps shipped of ${name}`}
        tone="neutral"
        value={figures.total ? ((figures.built ?? 0) / figures.total) * 100 : 0}
        className="min-w-0 flex-1"
      />
      <p className="shrink-0 text-sm tabular-nums">{count}</p>
      {end ? <p className="shrink-0 text-sm text-muted-foreground">{end}</p> : null}
    </div>
  )
}

/** More plans than a picker shows at a glance: one row each with its bar, a click opens it. */
function PlanRows({
  plans,
  roadmap,
  onPick,
}: {
  plans: readonly ChatPlan[]
  roadmap: PlanRoadmapModel | undefined
  onPick: (plan: string) => void
}) {
  const now = useNow(60_000)
  return (
    <div data-testid="plan-rows" data-shot="plan-rows">
      <DividedList label="Plans of this chat">
        {plans.map((plan) => {
          const figures = planFigures(roadmap, plan.plan)
          return (
            <DividedItem key={plan.plan} className="flex min-w-0 flex-col gap-1">
              {/* the whole row is the button, laid over its words: a bar is no content of a button */}
              <div
                className="relative flex min-w-0 flex-col gap-1 rounded-ctrl px-2 py-1 hover:bg-accent"
                data-testid="plan-row"
                data-shot="plan-row"
              >
                <p className="min-w-0 text-sm font-medium wrap-anywhere">{plan.name}</p>
                <Bar name={plan.name} figures={figures} end={planEnd(figures, now)} />
                <div className="absolute inset-0">
                  <Pressable size="fill" aria-label={plan.name} onClick={() => onPick(plan.plan)} />
                </div>
              </div>
            </DividedItem>
          )
        })}
      </DividedList>
    </div>
  )
}

/** One step asked about: the chip carries where it stands in the plan. */
function AskStep({ graph, steps }: { graph: PlanGraphModel; steps: readonly PlanGraphNode[] }) {
  const now = useNow(60_000)
  const { put } = useAsk()
  return (
    <Menu>
      <MenuTrigger render={<Button variant="ghost" size="sm" className="self-start" />}>
        <ChatCircleIcon />
        Ask about a step
      </MenuTrigger>
      <MenuContent>
        {steps.map((step) => (
          <MenuItem
            key={step.id}
            onClick={() =>
              put({
                label: step.title,
                value: stepLine(step, graph, now),
                read: 'plan-graph',
                args: ['--plan', graph.plan],
                at: graph.at,
              })
            }
          >
            {step.title}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  )
}

function Steps({ graph }: { graph: PlanGraphModel }) {
  const now = useNow(60_000)
  const navigate = useNavigate()
  const { steps, counted } = useMemo(() => drawnSteps(graph), [graph])
  const blockers = useMemo(() => blockersInOrder(graph), [graph])
  const open = (step: PlanGraphNode) => {
    if (step.issue !== null) openPeek({ kind: 'issue', id: String(step.issue) })
    else void navigate({ to: '/projects/$name/plan', params: { name: step.repo } })
  }
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="plan-steps" data-shot="plan-steps">
      {counted > 0 ? (
        <p className="text-sm text-muted-foreground">
          {counted} finished {counted === 1 ? 'step' : 'steps'} not drawn
        </p>
      ) : null}
      <ChainView
        label="Steps of the plan"
        nodes={steps}
        getId={(step) => step.id}
        waitsOn={(step) => blockers.get(step.id) ?? []}
        face={(step) => {
          const line = stepLine(step, graph, now)
          return { title: step.title, sub: line, done: step.closed, selected: line === 'at work' }
        }}
        nodeSize={STEP}
        onActivate={open}
      />
    </div>
  )
}

/** One plan: its outcome, how far it is, what it is at and the order of its steps. */
function OnePlan({
  plan,
  roadmap,
  acts,
  onChange,
}: {
  plan: ChatPlan
  roadmap: PlanRoadmapModel | undefined
  acts: PlanWordsActs
  onChange: (plan: ChatPlan) => void
}) {
  const now = useNow(60_000)
  const graph = usePlanGraph(plan.plan)
  const chatsOn = useChatsOn()
  const figures = planFigures(roadmap, plan.plan)
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 items-start justify-between gap-3">
        <Heading level={2} size="headline">
          {plan.outcome ?? plan.name}
        </Heading>
        <Button variant="ghost" size="sm" className="shrink-0" onClick={() => onChange(plan)}>
          <PencilSimpleIcon />
          Change
        </Button>
      </div>
      <Bar name={plan.name} figures={figures} end={planEnd(figures, now)} />
      {/* the count is the roadmap's, so the chip's time and read are too */}
      {countWords(figures) === null ? null : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <AskAbout
            label={plan.name}
            value={`${countWords(figures)} steps shipped`}
            read="plan-roadmap"
            at={roadmap?.at ?? null}
          />
          {graph.data && chatsOn ? <AskStep graph={graph.data} steps={drawnSteps(graph.data).steps} /> : null}
        </div>
      )}
      {figures.now ? <p className="text-sm text-muted-foreground">{figures.now.sentence}</p> : null}
      {graph.data ? (
        <Steps graph={graph.data} />
      ) : graph.error ? (
        <QueryState
          label="the steps"
          phase={{ tag: 'error', message: graph.error.message, retry: () => void graph.refetch() }}
        />
      ) : (
        <ChainSkeleton />
      )}
      <PlanWords plan={plan.plan} acts={acts} />
    </div>
  )
}

/** The Plan tab of a chat; `idle` is what stands there while the chat has no plan. */
export function PlanTab({
  plans,
  asked,
  onPick,
  idle,
  acts,
  onChange,
}: {
  /** in the order of the picker */
  plans: readonly ChatPlan[]
  /** the plan the address names, else empty */
  asked: string
  onPick: (plan: string) => void
  idle: ReactNode
  acts: PlanWordsActs
  /** he wants to say what is to change in this plan */
  onChange: (plan: ChatPlan) => void
}) {
  const roadmap = usePlanRoadmap().data
  const open = openPlan(plans, asked)
  if (plans.length === 0)
    return (
      <div className="flex min-w-0 flex-col gap-2" data-testid="plan-none" data-shot="plan-none">
        <Heading level={2}>No plan yet</Heading>
        {idle}
      </div>
    )
  if (!open) return <PlanRows plans={plans} roadmap={roadmap} onPick={onPick} />
  return <OnePlan key={open.plan} plan={open} roadmap={roadmap} acts={acts} onChange={onChange} />
}
