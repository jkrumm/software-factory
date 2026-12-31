import type { PlanStep, PlanStepKind } from '@software-factory/contract'
import { Link, useNavigate } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { ChangeMark, changeMarkVariants, type ChangeState, useChangeHover } from 'basalt-ui/ui/change-mark'
import { Menu, MenuContent, MenuGroup, MenuItem } from 'basalt-ui/ui/menu'
import { vars } from 'basalt-ui'
import { type ComponentProps, type KeyboardEvent, type ReactNode, useState } from 'react'
import { barParts, changeId, MARKS_MOST, PART_WORDS, planMarks, STEP_STATE, type PlanMark } from '@/lib/mark'
import { planCount } from '@/lib/plan-roadmap'
import { planPage } from '@/lib/plan-page'
import { legendOf, type PlanFigures } from '@/lib/talk'

/** One change as its mark. A press opens its panel: the peek takes the click on the link. */
export function Mark({
  issue,
  ...props
}: Omit<ComponentProps<typeof ChangeMark>, 'render'> & { issue: number | null }) {
  return (
    <ChangeMark
      {...props}
      render={issue === null ? undefined : <Link to="/issues/$id" params={{ id: String(issue) }} />}
    />
  )
}

/** The mark a key goes to from `at`; none where the key is not one of the walk, or no row lies that way. */
function markAt(key: string, all: readonly HTMLElement[], at: number): HTMLElement | undefined {
  if (key === 'ArrowRight') return all[at + 1] ?? all[at]
  if (key === 'ArrowLeft') return all[at - 1] ?? all[at]
  if (key === 'Home') return all[0]
  if (key === 'End') return all.at(-1)
  const down = key === 'ArrowDown'
  const from = all[at]
  if (!from || (!down && key !== 'ArrowUp')) return undefined
  // marks that wrap: the nearest row that way, and in it the mark closest across
  const beyond = all.filter((one) => (down ? one.offsetTop > from.offsetTop : one.offsetTop < from.offsetTop))
  const rows = beyond.map((one) => one.offsetTop)
  const row = down ? Math.min(...rows) : Math.max(...rows)
  const across = (one: HTMLElement) => Math.abs(one.offsetLeft - from.offsetLeft)
  return beyond.filter((one) => one.offsetTop === row).toSorted((a, z) => across(a) - across(z))[0]
}

export interface Roving {
  focused: string | null
  onFocus: (square: string) => void
}

/** One tab stop for all marks of a group; the arrows, Home and End walk the ones that carry `data-square`. */
export function useMarkKeys(shown: readonly string[]) {
  const [focused, setFocused] = useState<string | null>(null)
  const roving: Roving = {
    focused: focused !== null && shown.includes(focused) ? focused : (shown[0] ?? null),
    onFocus: setFocused,
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const all = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-square]'))
    const at = all.indexOf(event.target as HTMLElement)
    const next = at < 0 ? undefined : markAt(event.key, all, at)
    if (!next) return
    event.preventDefault()
    next.focus()
  }
  return { roving, onKeyDown }
}

/** A mark of a step the read cannot name: it is drawn and nothing more. */
const Unnamed = ({ state }: { state: ChangeState }) => (
  <span aria-hidden data-state={state} className={changeMarkVariants({ state })} />
)

export function Marks({ name, marks }: { name: string; marks: PlanMark[] }) {
  const named = marks.filter((mark) => mark.label !== null)
  const { roving, onKeyDown } = useMarkKeys(named.map((mark) => mark.change))
  return (
    <div
      role="toolbar"
      tabIndex={-1}
      aria-label={`Steps of ${name}`}
      onKeyDown={onKeyDown}
      className="mark-row flex min-w-0 flex-wrap"
    >
      {marks.map((mark) =>
        mark.label === null ? (
          <Unnamed key={mark.change} state={mark.state} />
        ) : (
          <Mark
            key={mark.change}
            change={mark.change}
            issue={mark.issue}
            label={mark.label}
            state={mark.state}
            data-square={mark.change}
            tabIndex={roving.focused === mark.change ? 0 : -1}
            onFocus={() => roving.onFocus(mark.change)}
            // above a card's or a row's own link
            className={cn('z-1', mark.className)}
          />
        ),
      )}
    </div>
  )
}

/** A plan too long for a mark each: one bar, a mark's height, its parts in the marks' looks and order. */
function MarksBar({ plan, name, marks }: { plan: string; name: string; marks: PlanMark[] }) {
  const parts = barParts(marks)
  const { roving, onKeyDown } = useMarkKeys(parts.map((part) => part.state))
  const navigate = useNavigate()
  /** where a right click asked, and on which part */
  const [asked, setAsked] = useState<{ words: string; x: number; y: number } | null>(null)
  return (
    <div
      role="toolbar"
      tabIndex={-1}
      aria-label={`Steps of ${name}`}
      onKeyDown={onKeyDown}
      data-testid="marks-bar"
      className="flex max-w-160 min-w-0 flex-1 basis-40 gap-px"
    >
      {parts.map(({ state, count }) => (
        <ChangeMark
          key={state}
          change={`${plan}:${state}`}
          state={state}
          label={`${count} ${count === 1 ? 'change' : 'changes'}`}
          data-square={state}
          data-own-menu=""
          tabIndex={roving.focused === state ? 0 : -1}
          onFocus={() => roving.onFocus(state)}
          onContextMenu={(event) => {
            // this press is on a count: the chat's menu of the row is not asked
            event.preventDefault()
            event.stopPropagation()
            const words = `${count} ${PART_WORDS[state]}`
            setAsked({ words, x: event.clientX, y: event.clientY })
          }}
          // above the row's own link; its share of the bar, never thinner than 4 px
          className="z-1 w-auto min-w-1 basis-0 grow-(--share)"
          style={vars({ '--share': String(count) })}
        />
      ))}
      {asked === null ? null : (
        <Menu open onOpenChange={(open) => (open ? undefined : setAsked(null))}>
          <MenuContent anchor={{ getBoundingClientRect: () => new DOMRect(asked.x, asked.y, 0, 0) }}>
            <MenuGroup label={asked.words}>
              <MenuItem onClick={() => void navigate(planPage(plan))}>Open the plan</MenuItem>
            </MenuGroup>
          </MenuContent>
        </Menu>
      )}
    </div>
  )
}

/** A mark each up to `MARKS_MOST`, else one bar. */
export function MarksOrBar({ plan, name, marks }: { plan: string; name: string; marks: PlanMark[] }) {
  return marks.length > MARKS_MOST ? (
    <MarksBar plan={plan} name={name} marks={marks} />
  ) : (
    <Marks name={name} marks={marks} />
  )
}

/** The marks of some steps of a plan, one a step in the order of its bar. */
export function PlanMarks({
  name,
  steps,
}: {
  name: string
  steps: readonly { issue: number | null; name: string; kind: PlanStepKind; id: string }[]
}) {
  return (
    <Marks
      name={name}
      marks={steps.map((step) => ({
        change: step.issue === null ? step.id : changeId(step.issue),
        issue: step.issue,
        label: step.name,
        state: STEP_STATE[step.kind],
      }))}
    />
  )
}

/** The marks of a plan's bar alone, where the count and the end stand in columns of their own. */
export function PlanStrip({ plan, name, figures }: { plan: string; name: string; figures: PlanFigures }) {
  return <Marks name={name} marks={planMarks(plan, figures)} />
}

/** Every plan bar of the Console: a mark a step, the one count and the one end. A plan the roadmap lost has none. */
export function PlanBar({
  plan,
  name,
  figures,
  end,
  countTestId,
}: {
  plan: string
  name: string
  figures: PlanFigures
  end: string | null
  countTestId?: string
}) {
  const count = planCount(figures)
  if (count === null) return null
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid="plan-bar" data-shot="plan-bar">
      <Marks name={name} marks={planMarks(plan, figures)} />
      <p className="text-sm tabular-nums">
        <span data-testid={countTestId}>{count}</span>
        {end ? <span className="text-muted-foreground">{` · ${end}`}</span> : null}
      </p>
    </div>
  )
}

/** The key under a plan's marks: one mark of each look and its count. */
export function MarkLegend({ steps }: { steps: readonly PlanStep[] }) {
  const legend = legendOf(steps)
  if (legend.length === 0) return null
  return (
    <ul className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground" data-testid="plan-legend">
      {legend.map(({ kind, words }) => (
        <li key={kind} className="flex items-center gap-1.5">
          <span aria-hidden className={changeMarkVariants({ state: STEP_STATE[kind] })} />
          {words}
        </li>
      ))}
    </ul>
  )
}

/** A plan in one line of 40: its name, its marks and how far it is. A press opens the plan. */
export function PlanLine({
  plan,
  name,
  figures,
  act,
}: {
  plan: string
  name: string
  figures: PlanFigures
  /** what he can do to the plan from here */
  act?: ReactNode
}) {
  return (
    <div className="flex min-h-10 min-w-0 items-center gap-3 py-1" data-testid="talk-plan-line" data-shot="plan-line">
      <Link
        {...planPage(plan)}
        className="max-w-1/3 min-w-0 shrink-0 truncate text-sm font-medium underline-offset-2 hover:underline"
      >
        {name}
      </Link>
      {/* a plan with more steps than one row holds wraps and the line grows: no change loses its mark */}
      <div className="min-w-0 flex-1">
        <Marks name={name} marks={planMarks(plan, figures)} />
      </div>
      <p className="shrink-0 text-sm tabular-nums">
        {figures.built} of {figures.total}
      </p>
      {act}
    </div>
  )
}

/** A row that stands for one change: it lights with the change's marks and lights them in turn. */
export function ChangeRow({
  change,
  className,
  children,
}: {
  change: string
  className?: string
  children: ReactNode
}) {
  const hover = useChangeHover(change)
  return (
    <div
      data-lit={hover.lit ? '' : undefined}
      data-change-row={change}
      onPointerEnter={hover.enter}
      onPointerLeave={hover.leave}
      onFocus={hover.focus}
      onBlur={hover.blur}
      className={cn('min-w-0 rounded-ctrl data-lit:bg-selected', className)}
    >
      {children}
    </div>
  )
}
