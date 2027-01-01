import { Loading } from '@/components/loading'
import type { PlanGraphModel, PlanGraphNode, PlanRoadmapModel } from '@software-factory/contract'
import { planPage } from '@/lib/plan-page'
import { ChatCircleIcon, PencilSimpleIcon } from '@phosphor-icons/react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { ChainView, RowList, type RowListProps } from 'basalt-ui/cards'
import { ControlHome } from 'basalt-ui/controls'
import { Heading, QueryState } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Menu, MenuContent, MenuItem, MenuTrigger } from 'basalt-ui/ui/menu'
import { Select } from 'basalt-ui/ui/select'
import { useMemo } from 'react'
import { Marks, PlanBar } from '@/components/mark'
import { AskAbout, useAsk, useChatsOn } from '@/components/talk/ask-about'
import { PlanWords, type PlanWordsActs } from '@/components/talk/plan-words'
import { openPeek } from '@/lib/peek'
import {
  blockersInOrder,
  drawnSteps,
  openPlan,
  PLANS_AS_ROWS,
  planEnd,
  planFigures,
  stepLine,
  type ChatPlan,
} from '@/lib/talk'
import { planMarks } from '@/lib/mark'
import { planCount } from '@/lib/plan-roadmap'
import { usePlanGraph } from '@/queries/plans'
import { usePlanRoadmap } from '@/queries/roadmap'
import { NOW_WORDS } from '@software-factory/contract'

/** Wide enough for a title of five or six words and the line under it. */
const STEP = { width: 200, height: 64 }

/** The picker's value for "no plan named": the rows of an undertaking with many plans. */
const ALL = 'all'

type Row = NonNullable<RowListProps['items']>[number]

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
      <RowList
        size={48}
        label="Plans of this chat"
        items={plans.map((plan): Row => {
          const figures = planFigures(roadmap, plan.plan)
          const count = planCount(figures)
          const end = planEnd(figures, now)
          return {
            key: plan.plan,
            label: plan.name,
            ...(count === null ? {} : { detail: end ? `${count} · ${end}` : count }),
            onClick: () => onPick(plan.plan),
            // a mark opens its change; a press on the name or its count opens the plan
            ...(count === null ? {} : { below: <Marks name={plan.name} marks={planMarks(plan.plan, figures)} /> }),
            data: { 'data-testid': 'plan-row', 'data-shot': 'plan-row' },
          }
        })}
      />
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
    else void navigate(planPage(graph.plan))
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
          return { title: step.title, sub: line, done: step.closed, selected: line === NOW_WORDS.atWork.word }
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
      <PlanBar plan={plan.plan} name={plan.name} figures={figures} end={planEnd(figures, now)} />
      <Link {...planPage(plan.plan)} className="self-start text-sm underline-offset-2 hover:underline">
        Open the plan
      </Link>
      {/* the count is the roadmap's, so the chip's time and read are too */}
      {planCount(figures) === null ? null : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <AskAbout
            label={plan.name}
            value={`${planCount(figures)} steps`}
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
        <Loading what="the chain" rows={12} />
      )}
      <PlanWords plan={plan.plan} acts={acts} />
    </div>
  )
}

/** The plans of a chat in the order of their steps: rows while none is picked, else the one plan with a picker. */
export function PlanTab({
  plans,
  asked,
  onPick,
  acts,
  onChange,
}: {
  /** in the order of the picker */
  plans: readonly ChatPlan[]
  /** the plan the address names, else empty */
  asked: string
  onPick: (plan: string) => void
  acts: PlanWordsActs
  /** he wants to say what is to change in this plan */
  onChange: (plan: ChatPlan) => void
}) {
  const roadmap = usePlanRoadmap().data
  const open = openPlan(plans, asked)
  const many = plans.length > PLANS_AS_ROWS
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {plans.length > 1 ? (
        <div className="max-w-56 min-w-0 self-end">
          <ControlHome home="view-mode">
            <Select
              aria-label="Plan"
              size="sm"
              className="w-full"
              value={open?.plan ?? ALL}
              onValueChange={(value) => onPick(value === ALL || value === null ? '' : value)}
              options={[
                ...(many ? [{ value: ALL, label: `All ${plans.length} plans` }] : []),
                ...plans.map((one) => ({ value: one.plan, label: one.name })),
              ]}
            />
          </ControlHome>
        </div>
      ) : null}
      {open ? (
        <OnePlan key={open.plan} plan={open} roadmap={roadmap} acts={acts} onChange={onChange} />
      ) : (
        <PlanRows plans={plans} roadmap={roadmap} onPick={onPick} />
      )}
    </div>
  )
}
