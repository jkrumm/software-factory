import { useControl } from 'basalt-ui'
import { filterSlot, spec } from 'basalt-ui/controls'
import { CardGrid, Section } from 'basalt-ui/page'
import { Details } from '@/components/capacity/detail'
import { MiniChart } from '@/components/capacity/machines'
import { Resources } from '@/components/capacity/resources'
import { InfoHint, Skeleton } from '@/components/kit'
import { limitHeadline, limitHolds, stuckWords } from '@/lib/capacity'
import { factoryFilters, hoursOf } from '@/lib/filters'
import { epochLine, windowName } from '@/lib/throughput'
import { useCapacityLoop, useMachines, useThroughput } from '@/queries/figures'
import { usePulse } from '@/queries/pulse'

/** The likely limit in one line: what holds the most ready Issues, how many wait on it and what is stuck. */
function LimitLine() {
  const pulse = usePulse()
  const model = pulse.data
  if (!model)
    return pulse.isError ? (
      <p className="text-sm text-muted-foreground">The likely limit could not be read.</p>
    ) : (
      <Skeleton height={20} width={320} />
    )
  return (
    <p data-testid="factory-limit" className="min-w-0 text-sm break-words">
      <span className="font-medium">Likely limit: {limitHeadline(model.limit)}.</span>{' '}
      <InfoHint word="binding reason" />{' '}
      <span className="text-muted-foreground">
        {limitHolds(model.limit)} {stuckWords(model.states)}.
      </span>
    </p>
  )
}

/**
 * What the machines can take: the likely limit in a line, each machine's state and the mini's CPU and memory together.
 * Each part reads on its own and shows its own loading and failure. The window of the machines (24 hours, 7 or 14 days)
 * is in the section's head; the details behind it are `MachineDetails`.
 */
export function MachinesSection({ now }: { now: Date }) {
  const [window] = useControl(factoryFilters.field.hours)
  const hours = hoursOf(window)
  const throughput = useThroughput(hours)
  const machines = useMachines()
  const model = throughput.data
  return (
    <Section title="Machines" controls={filterSlot([spec(factoryFilters.field.hours, 'Window', { as: 'segmented' })])}>
      <div className="grid min-w-0 gap-4 @container">
        <p className="text-sm text-muted-foreground">
          {model ? (epochLine(model) ?? `Over ${windowName(model.hours)}`) : ' '}
        </p>
        <LimitLine />
        <CardGrid min="regular">
          <Resources machines={machines} now={now} />
          <MiniChart query={throughput} />
        </CardGrid>
      </div>
    </Section>
  )
}

/** The machines' details, each a closed fold: the host over time, the queue, the cost and the capacity loop. */
export function MachineDetails() {
  const [window] = useControl(factoryFilters.field.hours)
  const hours = hoursOf(window)
  const throughput = useThroughput(hours)
  const loop = useCapacityLoop(Math.max(1, Math.round(hours / 24)))
  return throughput.data ? <Details model={throughput.data} loop={loop.data} /> : null
}
