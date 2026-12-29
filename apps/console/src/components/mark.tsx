import { Link } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { ChangeMark, changeMarkVariants, type ChangeState, useChangeHover } from 'basalt-ui/ui/change-mark'
import { type ComponentProps, type KeyboardEvent, type ReactNode, useState } from 'react'
import { planMarks, type PlanMark } from '@/lib/mark'
import { planCount } from '@/lib/plan-roadmap'
import type { PlanFigures } from '@/lib/talk'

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

/** The keys that walk the marks, and how far each goes. */
const STEPS: Partial<Record<string, number>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }

export interface Roving {
  focused: string | null
  onFocus: (square: string) => void
}

/** One tab stop for all marks of a group; the arrows walk the ones that carry `data-square`. */
export function useMarkKeys(shown: readonly string[]) {
  const [focused, setFocused] = useState<string | null>(null)
  const roving: Roving = {
    focused: focused !== null && shown.includes(focused) ? focused : (shown[0] ?? null),
    onFocus: setFocused,
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = STEPS[event.key]
    const all = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-square]'))
    const at = all.indexOf(event.target as HTMLElement)
    if (step === undefined || at < 0) return
    event.preventDefault()
    all[Math.min(all.length - 1, Math.max(0, at + step))]?.focus()
  }
  return { roving, onKeyDown }
}

/** A mark of a step the read cannot name: it is drawn and nothing more. */
const Unnamed = ({ state }: { state: ChangeState }) => (
  <span aria-hidden data-state={state} className={changeMarkVariants({ state })} />
)

function Marks({ name, marks }: { name: string; marks: PlanMark[] }) {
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
            className="z-1"
          />
        ),
      )}
    </div>
  )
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
