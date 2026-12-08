import type { PulseModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import type { QueueReasons } from './flow.ts'
import { readHeadline } from './headline.ts'
import { readHorizon } from './horizon.ts'
import { readProjectGroups } from './project-groups.ts'
import { readPulse } from './pulse.ts'
import { readProductsFile, type RoadmapPlans } from './roadmap.ts'
import type { SeatTable } from './seats.ts'

type PulseOptions = Parameters<typeof readPulse>[1]

/** What the Pulse and its headline read besides the database; each part absent or failing is shown as unread. */
export interface PulseSources {
  sql: SQL
  queueReasons?: () => Promise<QueueReasons | null>
  machine?: () => Promise<PulseOptions['host']>
  slots?: () => Promise<PulseOptions['slots']>
  /** the plans with each row's state, for the headline's supply; absent, no plan is open */
  roadmapPlans?: RoadmapPlans
  projectGroupsFile?: string
  /** the planned seat of an unstarted Issue, which the horizon's critical path weighs */
  seatTable?: SeatTable | undefined
  /** the products file (`config/products.json`) */
  productsFile: string
}

/** The whole Pulse with its headline: what `GET /v1/pulse` answers and the daily letter reads its first line from. */
export async function readPulseModel(
  sources: PulseSources,
  options: { now: Date; redact: boolean },
): Promise<PulseModel> {
  const [queue, host, slots] = await Promise.all([
    sources.queueReasons?.().catch(() => null),
    sources.machine?.().catch(() => null),
    sources.slots?.().catch(() => null),
  ])
  const pulse = await readPulse(sources.sql, { ...options, queue, host, slots })
  const [groups, productsFile] = await Promise.all([
    readProjectGroups(sources.projectGroupsFile),
    readProductsFile(sources.productsFile),
  ])
  const { all, products } = await readHorizon(sources.sql, {
    now: options.now,
    queue,
    productsFile,
    seatTable: sources.seatTable,
  })
  const horizon = { all, products }
  const headline = await readHeadline(sources.sql, {
    horizon,
    now: options.now,
    limit: pulse.limit,
    plans: sources.roadmapPlans ?? (async () => []),
    queue,
    groups,
    productsFile,
  })
  return { ...pulse, headline, horizon }
}
