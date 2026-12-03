import { QUEUE_REASONS } from '@software-factory/contract'
import { type Attributes, metrics } from 'basalt-server/telemetry'
import { LEGACY_HOST, MINI, MINI_PLACEMENT_REASONS } from '../../kernel/step-hosts.ts'
import type { CapacityGauges } from '../../read/capacity-gauges.ts'
import { quietly } from './console.ts'

/** The instrumentation scope of the capacity figures. */
const SCOPE = 'factory.capacity'

/** One data point of a gauge: a value and the attributes that tell its series apart. */
export interface GaugePoint {
  value: number
  attributes?: Record<string, string>
}

export interface Gauge {
  name: string
  unit: string
  points: GaugePoint[]
}

/** Where a step its project declared remote ran and why (`PlacementReason`): a placement is rare, so every pair is a series, 0 until one happens. */
const placementSeries = (stepHosts: readonly string[]): readonly (readonly [host: string, reason: string])[] => [
  ...stepHosts.map((host) => [host, host] as const),
  ...MINI_PLACEMENT_REASONS.map((reason) => [MINI, reason] as const),
]

/** The series, named under the `factory.` prefix the telemetry contract asks for (the product's namespace). */
export function gaugesOf(figures: CapacityGauges, stepHosts: readonly string[] = [LEGACY_HOST]): Gauge[] {
  const series = placementSeries(stepHosts)
  // every queue kind is a series, 0 when nothing waits for it, so a chart falls to 0 instead of leaving a gap
  const kinds = [...new Set<string>([...QUEUE_REASONS, ...figures.queue.map((q) => q.reason)])]
  const queued = new Map(figures.queue.map((q) => [q.reason, q.issues]))
  const placed = new Map(figures.placements.map((p) => [`${p.host}/${p.reason}`, p.steps]))
  const placementPairs = [
    ...series,
    ...figures.placements
      .map((p) => [p.host, p.reason] as const)
      .filter(([host, reason]) => !series.some(([h, r]) => h === host && r === reason)),
  ]
  return [
    {
      name: 'factory.queue.issues',
      unit: '{issue}',
      points: kinds.map((reason) => ({ value: queued.get(reason) ?? 0, attributes: { reason } })),
    },
    {
      name: 'factory.slot.waits',
      unit: '{wait}',
      points: figures.slotWaits.map((w) => ({ value: w.waits, attributes: { reason: w.reason, repo: w.repo } })),
    },
    {
      name: 'factory.slot.wait.ms',
      unit: 'ms',
      points: figures.slotWaits.map((w) => ({ value: w.totalMs, attributes: { reason: w.reason, repo: w.repo } })),
    },
    {
      name: 'factory.slot.wait.p90.ms',
      unit: 'ms',
      points: figures.slotWaitP90.map((w) => ({ value: w.p90Ms, attributes: { reason: w.reason } })),
    },
    {
      name: 'factory.step.placements',
      unit: '{step}',
      points: placementPairs.map(([host, reason]) => ({
        value: placed.get(`${host}/${reason}`) ?? 0,
        attributes: { host, reason },
      })),
    },
    {
      name: 'factory.seats.used',
      unit: '{lead}',
      points: figures.seats.map((s) => ({ value: s.used, attributes: { account: s.account } })),
    },
    {
      name: 'factory.host.load',
      unit: '1',
      points: figures.host ? [{ value: figures.host.load }] : [],
    },
    {
      name: 'factory.host.load.ceiling',
      unit: '1',
      points: figures.host?.loadCeiling != null ? [{ value: figures.host.loadCeiling }] : [],
    },
  ]
}

/**
 * An observable gauge keeps reporting the last value of every series it was ever given, so a series this reading leaves
 * out would stand at its old count for good. Each series seen since the start is therefore reported again, as 0: a chart
 * falls to 0 instead of holding the last figure.
 */
export function seriesMemory(): (gauges: readonly Gauge[]) => Gauge[] {
  const seen = new Map<string, Map<string, Record<string, string> | undefined>>()
  return (gauges) =>
    gauges.map((gauge) => {
      const known = seen.get(gauge.name) ?? new Map<string, Record<string, string> | undefined>()
      seen.set(gauge.name, known)
      const now = new Set<string>()
      for (const point of gauge.points) {
        const key = JSON.stringify(point.attributes ?? {})
        known.set(key, point.attributes)
        now.add(key)
      }
      const gone = [...known].filter(([key]) => !now.has(key))
      return {
        ...gauge,
        points: [
          ...gauge.points,
          ...gone.map(([, attributes]) => (attributes ? { value: 0, attributes } : { value: 0 })),
        ],
      }
    })
}

export interface CapacityGaugeDeps {
  read: () => Promise<CapacityGauges>
  /** the step hosts by name: each has its placement series */
  stepHosts?: readonly string[]
  /** true once the server drains: the database may be closed, so nothing more is read */
  closing: () => boolean
  log?: (line: string) => void
}

/**
 * The capacity figures as observable gauges: each collection of `startTelemetry`'s reader asks the database once. Call it
 * after `startTelemetry`: an instrument made earlier records nothing. A read that fails leaves that collection empty of new
 * figures and never reaches a loop: one local line when it starts failing and one when it works again.
 */
export function registerCapacityGauges(deps: CapacityGaugeDeps): void {
  const meter = metrics.getMeter(SCOPE)
  const log = deps.log ?? ((line: string) => quietly(() => console.error(line)))
  const remember = seriesMemory()
  const none: CapacityGauges = { queue: [], slotWaits: [], slotWaitP90: [], placements: [], seats: [], host: null }
  const instruments = new Map(
    gaugesOf(none, deps.stepHosts).map(({ name, unit }) => [name, meter.createObservableGauge(name, { unit })]),
  )
  let failing = false
  meter.addBatchObservableCallback(
    async (observer) => {
      if (deps.closing()) return
      try {
        for (const gauge of remember(gaugesOf(await deps.read(), deps.stepHosts))) {
          const instrument = instruments.get(gauge.name)
          if (!instrument) continue
          for (const point of gauge.points)
            observer.observe(instrument, point.value, point.attributes satisfies Attributes | undefined)
        }
        if (failing) log('capacity gauges: read again')
        failing = false
      } catch (error) {
        if (!failing) log(`capacity gauges: ${error instanceof Error ? error.message : String(error)}`)
        failing = true
      }
    },
    [...instruments.values()],
  )
}
