import type { MachinesModel, MachineUseModel } from '@software-factory/contract'
import type { UseQueryResult } from '@tanstack/react-query'
import { BarList, RowList } from 'basalt-ui/cards'
import { BandStrip, Bars, ChartCard } from 'basalt-ui/charts'
import { Facts } from 'basalt-ui/page'
import { Fold } from '@/components/kit'
import { SERIES } from '@/components/kit/series'
import { ageWords } from '@/lib/age'
import { format } from '@/lib/format'
import { LANGUAGE } from '@/lib/language.gen'
import { CAUSE_WORDS, machineColor, machineWords, resourceReasons, totalCpuHours, workRows } from '@/lib/machines'
import { hoursWords, windowName } from '@/lib/throughput'

type Use = UseQueryResult<MachineUseModel>

const NO_STEP = 'No step ran in this window. Choose a longer window above.'

/** Who does the work: one row a machine with its state, steps now, CPU hours and share over the window and red runs. */
export function WhoWorks({ machines, use, now }: { machines: UseQueryResult<MachinesModel>; use: Use; now: Date }) {
  const items = machines.data ? workRows(machines.data, use.data, (at) => ageWords(now.getTime() - Date.parse(at))) : []
  // a row's second line never wraps, so a reason stands under the card, whole
  // the MacBook's Away and Off say why themselves
  const reasons = resourceReasons(
    (machines.data?.machines ?? []).filter((m) => m.presence === null || m.state === 'constrained'),
  )
  return (
    <div className="grid min-w-0 content-start gap-3">
      <RowList
        title="Who does the work"
        info={LANGUAGE.resource}
        // the rows wait for both reads, and either one's failure is the card's
        phase={machines.data && !use.data ? use : machines}
        lines={2}
        bodyRows={Math.max(items.length, 3)}
        items={items}
      />
      {reasons.length > 0 ? <Facts rows={reasons} /> : null}
    </div>
  )
}

interface Point {
  at: Date
  cpu: Record<string, number>
  states: Record<string, 'there' | 'away' | 'unrecorded'>
}

const pointsOf = (model: MachineUseModel): Point[] =>
  model.series.points.map((p) => ({ at: new Date(p.at), cpu: p.cpuHours, states: p.states }))

const stamp = (at: Date, bucket: 'hour' | 'day') =>
  bucket === 'hour' ? format.dateTime(at, 'short') : format.date(at, 'day')

/** The strip of one machine: its own colour while it took steps, grey while it was away or off. */
const presenceStates = (color: ReturnType<typeof machineColor>) =>
  [
    { key: 'there', label: 'Takes steps', color },
    { key: 'away', label: 'Away, off or full', color: SERIES.quiet },
    { key: 'unrecorded', label: 'Not recorded', color: SERIES.blank },
  ] as const

/** How it moved: the CPU hours of every machine stacked over the window, and under them when each other one was away. */
export function WorkOverTime({ machines, use }: { machines: UseQueryResult<MachinesModel>; use: Use }) {
  const model = use.data
  const word = machineWords(machines.data?.machines)
  const names = model?.machines.map((m) => m.name) ?? []
  const bucket = model?.series.bucket ?? 'day'
  const total = model ? totalCpuHours(model) : 0
  const x = { value: (p: Point) => p.at, format: (at: Date | number | string) => stamp(new Date(at), bucket) }
  return (
    <div className="grid min-w-0 content-start gap-3">
      <ChartCard
        title="CPU hours by machine"
        height="short"
        // the names wait for the machines, so a settings name is not drawn first
        phase={machines.isPending ? machines : use}
        figure={{ value: hoursWords(total), period: model ? `over ${windowName(model.hours)}` : '' }}
        empty={{ cause: NO_STEP, when: () => total === 0 }}
        chart={(box) =>
          model && (
            <Bars
              label={`CPU hours by machine for each ${bucket}`}
              height={box.height}
              data={pointsOf(model)}
              table
              x={x}
              y={{ format: (v: number) => hoursWords(v) }}
              series={names.map((name, i) => ({
                mark: 'bar' as const,
                key: name,
                label: word(name),
                color: machineColor(i),
                y: (p: Point) => p.cpu[name] ?? 0,
              }))}
            />
          )
        }
      />
      {model &&
        names.map((name, i) =>
          name === 'mini' ? null : (
            <div key={name} data-testid={`away-${name}`} className="grid min-w-0 gap-1">
              <span className="text-sm text-muted-foreground">{word(name)}: when it took steps</span>
              <BandStrip
                label={`When ${word(name)} took steps or was away`}
                height={48}
                data={pointsOf(model)}
                x={x}
                states={presenceStates(machineColor(i))}
                absentState="unrecorded"
                tooltip={false}
                getBand={(p) => ({ state: p.states[name] ?? 'unrecorded' })}
              />
            </div>
          ),
        )}
    </div>
  )
}

/** Still on the mini: CPU hours by cause ranked, and the largest steps of each in a fold. */
export function StaysOnMini({ use }: { use: Use }) {
  const causes = use.data?.miniCauses ?? []
  const total = causes.reduce((sum, cause) => sum + cause.cpuHours, 0)
  return (
    <div className="grid min-w-0 content-start gap-3">
      <BarList
        title="Still on the mini"
        subtitle={use.data ? `${hoursWords(total)} CPU over ${windowName(use.data.hours)}` : ''}
        phase={use}
        empty={{ cause: 'No step ran on the mini in this window.', when: () => causes.length === 0 }}
        format={hoursWords}
        bodyRows={Math.max(causes.length, 3)}
        items={causes.map((cause) => ({ label: CAUSE_WORDS[cause.cause], value: cause.cpuHours }))}
      />
      {causes.length > 0 ? (
        <Fold title="Largest steps of each" quiet>
          <div className="grid gap-3 py-2">
            {causes.map((cause) => (
              <div key={cause.cause} className="grid min-w-0 gap-1">
                <span className="text-sm font-medium">{CAUSE_WORDS[cause.cause]}</span>
                <Facts
                  rows={cause.topSteps.map((step) => ({
                    label: step.name,
                    value: `${hoursWords(step.cpuHours)}, ${step.runs} ${step.runs === 1 ? 'run' : 'runs'}`,
                  }))}
                />
              </div>
            ))}
          </div>
        </Fold>
      ) : null}
    </div>
  )
}
