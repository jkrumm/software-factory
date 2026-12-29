import { Link } from '@tanstack/react-router'
import { useControl, useNow } from 'basalt-ui'
import { cn, vars } from 'basalt-ui/core/cn'
import { DividedItem, DividedList, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Sheet, SheetContent } from 'basalt-ui/ui/sheet'
import { Part } from '@/components/overview/part'
import { PlanDetailBody } from '@/components/pulse/plan-detail'
import { useRoomPhone } from '@/lib/pane'
import { overviewFilters } from '@/lib/filters'
import { projectOfPlan } from '@/lib/plan-roadmap'
import type { Reading } from '@/lib/sealed'
import type { WeekRow, WeekView } from '@/lib/week'

// "The week": one row per undertaking, its bar on the days of the stretch. A list and not a chart, since each row carries
// its closing line, which a chart's label would drop where it has no room. A phone reads the same list without bars.

const NAME = 'w-56 shrink-0'
const STEPS = 'w-32 shrink-0 text-right tabular-nums'

// level with the first line of the row, where its name and its steps stand
const PLACED = 'absolute top-4 h-3 -translate-y-1/2 left-(--left) w-(--width)'

function Bar({ row, view }: { row: WeekRow; view: WeekView }) {
  return (
    // to the row's edges, so the day lines run through the list
    <div aria-hidden data-column="bar" className="relative min-w-0 flex-1 self-stretch">
      {view.ticks.map((tick) => (
        <span
          key={tick.at}
          className="absolute inset-y-0 left-(--left) w-px bg-border"
          style={vars({ '--left': `${tick.at}%` })}
        />
      ))}
      <span
        className="absolute inset-y-0 left-(--left) w-px bg-muted-foreground"
        style={vars({ '--left': `${view.now}%` })}
      />
      <span
        data-bar="built"
        className={cn(PLACED, 'rounded-sm bg-muted-foreground')}
        style={vars({ '--left': `${row.built.left}%`, '--width': `${row.built.width}%` })}
      />
      {row.ahead ? (
        // the right side stays open: nobody knows the end
        <span
          data-bar="ahead"
          className={cn(PLACED, 'border border-r-0 border-muted-foreground')}
          style={vars({ '--left': `${row.ahead.left}%`, '--width': `${row.ahead.width}%` })}
        />
      ) : null}
    </div>
  )
}

function Row({ row, view, phone, open }: { row: WeekRow; view: WeekView; phone: boolean; open: (id: string) => void }) {
  return (
    <DividedItem>
      <div data-testid="week-row" data-undertaking={row.id} className="relative flex min-w-0 items-start gap-3">
        <div className={cn('min-w-0 py-0.5', phone ? 'flex-1' : NAME)}>
          {/* stretched over the row */}
          <Button
            variant="link"
            size="sm"
            className="max-w-full min-w-6 after:absolute after:inset-0"
            onClick={() => open(row.id)}
          >
            <span className="truncate">{row.name}</span>
          </Button>
          {row.closing ? (
            <p data-column="closing" className="line-clamp-2 text-xs text-muted-foreground">
              {row.closing}
            </p>
          ) : null}
        </div>
        {phone ? null : <Bar row={row} view={view} />}
        <div data-column="steps" className={cn(STEPS, 'py-0.5')}>
          <span className="block leading-7">{row.steps}</span>
          <span className="block text-xs text-muted-foreground">{row.shipped}</span>
        </div>
      </div>
    </DividedItem>
  )
}

function Axis({ view }: { view: WeekView }) {
  return (
    <div aria-hidden className="flex min-w-0 items-end gap-3 border-b border-border pb-1 text-xs text-muted-foreground">
      <div className={NAME} />
      <div className="relative h-4 min-w-0 flex-1">
        {view.ticks.map((tick) => (
          <span
            key={tick.at}
            className="absolute left-(--left) whitespace-nowrap tabular-nums"
            style={vars({ '--left': `${tick.at}%` })}
          >
            {tick.words}
          </span>
        ))}
        <span className="absolute left-(--left) -translate-x-1/2" style={vars({ '--left': `${view.now}%` })}>
          now
        </span>
      </div>
      <div className={STEPS} />
    </div>
  )
}

function Body({ view, open }: { view: WeekView; open: (id: string) => void }) {
  const phone = useRoomPhone()
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      {phone ? null : <Axis view={view} />}
      <DividedList label="Undertakings" padding="none">
        {view.rows.map((row) => (
          <Row key={row.id} row={row} view={view} phone={phone} open={open} />
        ))}
        {view.rest.map((one) => (
          <DividedItem key={one.key}>
            <div data-testid="week-rest" className="flex min-w-0 justify-between gap-3 py-1 text-muted-foreground">
              <span>{one.words}</span>
              <span className="tabular-nums">{one.shipped}</span>
            </div>
          </DividedItem>
        ))}
        <DividedItem>
          <div data-testid="week-total" className="flex min-w-0 justify-between gap-3 py-1 font-medium">
            <span>{view.since}</span>
            <Link
              to="/results"
              search={view.counted}
              className="inline-flex min-h-6 items-center rounded-sm tabular-nums underline focus-ring"
            >
              {view.total}
            </Link>
          </div>
        </DividedItem>
      </DividedList>
    </div>
  )
}

/** The plan or group a row names, beside the page. */
function Panel({ view }: { view: WeekView }) {
  const [plan] = useControl(overviewFilters.field.week)
  const now = useNow(60_000)
  const row = view.rows.find((one) => one.id === plan)
  return (
    <Sheet state={overviewFilters.field.week}>
      <SheetContent title={row?.name ?? 'Plan'}>
        {plan === '' ? null : <PlanDetailBody plan={plan} now={now} missing={<Missing plan={plan} />} />}
      </SheetContent>
    </Sheet>
  )
}

/** A plan that finished too long ago for the roadmap: its rows are on its project's Plan tab. */
function Missing({ plan }: { plan: string }) {
  const ref = plan.slice(plan.indexOf(':') + 1)
  return (
    <p data-testid="week-missing" className="p-4 text-sm text-muted-foreground">
      The roadmap keeps no card of it any more.{' '}
      <Link to="/projects/$name/plan" params={{ name: projectOfPlan(ref) }} className="underline">
        The plans of {projectOfPlan(ref)}
      </Link>
    </p>
  )
}

export function Week({ reading }: { reading: Reading<WeekView> }) {
  const [, setPlan] = useControl(overviewFilters.field.week)
  return (
    <div data-testid="overview-week" data-shot="overview-week" className="min-w-0">
      <Section title="The week">
        <Part name="week" reading={reading} height={240}>
          {(view) => (
            <>
              <Body view={view} open={setPlan} />
              <Panel view={view} />
            </>
          )}
        </Part>
      </Section>
    </div>
  )
}
