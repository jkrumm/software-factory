import type { PulseModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import type { QueueReasons } from './flow.ts'
import { readHeadline } from './headline.ts'
import { readHorizon, readStanding } from './horizon.ts'
import { readProductRows } from './product-rows.ts'
import { readPulse } from './pulse.ts'
import { readProductsFile } from './roadmap.ts'
import { readRunway } from './runway.ts'
import type { SeatTable } from './seats.ts'

type PulseOptions = Parameters<typeof readPulse>[1]

/** What the Pulse and its headline read besides the database; each part absent or failing is shown as unread. */
export interface PulseSources {
  sql: SQL
  queueReasons?: () => Promise<QueueReasons | null>
  machine?: () => Promise<PulseOptions['host']>
  slots?: () => Promise<PulseOptions['slots']>
  /** the planned seat of an unstarted Issue, which the horizon's critical path and the runway weigh */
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
  // the limit names a product as `GET /v1/limit` does: a work repo and an unknown one have no row
  const rows = await readProductRows(sources.sql, sources.productsFile)
  const named = { productOf: (project: string) => rows.rowOf(project) || null }
  const pulse = await readPulse(sources.sql, { ...options, queue, host, slots, products: named })
  const productsFile = await readProductsFile(sources.productsFile)
  const figures = { now: options.now, queue, productsFile, seatTable: sources.seatTable }
  // one standing for both, redacted as the caller is: the runway repeats a root's words
  const standing = await readStanding(sources.sql, { ...figures, redact: options.redact })
  const [{ all, products }, runway] = await Promise.all([
    readHorizon(sources.sql, { ...figures, standing }),
    readRunway(sources.sql, { ...figures, standing }),
  ])
  const headline = await readHeadline(sources.sql, { ...figures, products, runway })
  return { ...pulse, headline, horizon: { all, products }, runway }
}
