import { useControl } from 'basalt-ui'
import { filterSlot, spec } from 'basalt-ui/controls'
import { shotState } from 'basalt-ui/data'
import { CardGrid, Section } from 'basalt-ui/page'
import { Details } from '@/components/capacity/detail'
import { StaysOnMini, WhoWorks, WorkOverTime } from '@/components/capacity/machine-work'
import { MiniChart } from '@/components/capacity/machines'
import { InfoHint, Skeleton } from '@/components/kit'
import { limitHeadline } from '@/lib/capacity'
import { factoryFilters, hoursOf } from '@/lib/filters'
import { machineWords, shareSentence } from '@/lib/machines'
import { epochLine, windowName } from '@/lib/throughput'
import { useCapacityLoop, useMachines, useMachineUse, useThroughput } from '@/queries/figures'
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
      <InfoHint word="binding reason" />
    </p>
  )
}

/**
 * Who does the test work, how it moved and what still runs on the mini, under the shares in words and the likely limit.
 * Each part reads on its own and shows its own loading and failure. The window of the machines (24 hours, 7 or 14 days)
 * is in the section's head; the details behind it are `MachineDetails`.
 */
export function MachinesSection({ now }: { now: Date }) {
  const [window] = useControl(factoryFilters.field.hours)
  const hours = hoursOf(window)
  const throughput = useThroughput(hours)
  const machines = shotState(useMachines())
  const use = shotState(useMachineUse(hours))
  const model = throughput.data
  return (
    <Section
      title="Machines"
      {...(model ? { info: epochLine(model) ?? `Over ${windowName(model.hours)}` } : {})}
      controls={filterSlot([spec(factoryFilters.field.hours, 'Window', { as: 'segmented' })])}
    >
      <div className="grid min-w-0 gap-4 @container">
        {use.data && !machines.isPending ? (
          <p data-testid="factory-shares" className="min-w-0 text-sm font-medium break-words">
            {shareSentence(use.data, machineWords(machines.data?.machines))}
          </p>
        ) : null}
        <LimitLine />
        <CardGrid min="regular">
          <WhoWorks machines={machines} use={use} now={now} />
          <WorkOverTime machines={machines} use={use} />
          <StaysOnMini use={use} />
        </CardGrid>
      </div>
    </Section>
  )
}

/** The machines' details, each a closed fold: the mini's CPU and memory, the host over time, the queue, the cost and the capacity loop. */
export function MachineDetails() {
  const [window] = useControl(factoryFilters.field.hours)
  const hours = hoursOf(window)
  const throughput = useThroughput(hours)
  const loop = useCapacityLoop(Math.max(1, Math.round(hours / 24)))
  return throughput.data ? (
    <Details model={throughput.data} loop={loop.data} mini={<MiniChart query={throughput} />} />
  ) : null
}
