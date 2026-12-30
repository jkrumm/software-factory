import type { NowModel, PlanRoadmapModel } from '@software-factory/contract'
import { format } from './format.ts'
import type { Clock } from './now.ts'
import { planCount, standsWords } from './plan-roadmap.ts'
import { hoursWords } from './runway.ts'
import { FAILED, isOld, type Reading, seal } from './sealed.ts'

// The products under the Overview's clock: one row each on the clock's own buckets, as pure functions over `GET /v1/now`.

const count = (n: number): string => format.number(n)

/** The rows of products the table shows before the rest fold into one line. */
const PRODUCT_ROWS = 6
/** With this few products each row shows its open plans. */
const PLANS_UNDER = 4

export interface ProductRow {
  key: string
  name: string
  /** its first repo's page; null: the row is no product */
  project: string | null
  /** the product's key, what its page stands under; null: none was said, so the row opens its project */
  page: string | null
  /** shipped per bucket of the clock, in its order */
  bars: number[]
  /** shipped in the last 24 hours */
  day: string
  /** a dash: not read */
  atWork: string
  queued: string
  /** said over the queued figure: how long it lasts, and what holds this product back where that is not the factory's limit; '': nothing */
  note: string
}

export interface ProductsTable {
  rows: ProductRow[]
  /** the quiet ones and those past the sixth; null: none */
  folded: {
    label: string
    /** what they shipped together in each bucket */
    bars: number[]
    day: string
    atWork: string
    queued: string
    rows: ProductRow[]
  } | null
  /** the work repos and the Issues of no known project, in one */
  other: ProductRow | null
  /** the top of every row's bars: the most one product shipped in one bucket */
  most: number
  bucket: NowModel['bucket']
  /** the clock's time axis, so the rows stand on its hours */
  domain: readonly [Date, Date]
  /** the clock's buckets, the items the focus steps through */
  points: Clock['points']
  plans: boolean
  /** the rows count this stretch and not the last 24 hours */
  hours: { from: string; to: string } | null
}

type Figures = NonNullable<NowModel['other']>
type Product = NowModel['products'][number]

const dash = (n: number | null): string => (n === null ? '–' : count(n))

const noteOf = (
  { lastsHours: hours, queued, atWork, own }: Product,
  read: boolean,
  limit: string | undefined,
): string =>
  [
    // no figure to say it by: without a ship to measure the pace, or with nothing filed
    read && hours !== null && (hours > 0 || queued !== 0 || atWork !== 0)
      ? `Queued work lasts ${hoursWords(hours)}`
      : null,
    own && own.kind !== limit ? own.words : null,
  ]
    .filter((words) => words !== null)
    .join('. ')

const rowOf = (figures: Figures): Pick<ProductRow, 'bars' | 'day' | 'atWork' | 'queued'> => ({
  bars: figures.shippedPerBucket,
  day: dash(figures.shipped24h),
  atWork: dash(figures.atWork),
  queued: dash(figures.queued),
})

/** Unknown is not quiet: a figure that was not read keeps its row. */
const quiet = (product: Product): boolean => product.atWork === 0 && product.shipped === 0

const sum = (products: Product[], of: (product: Product) => number | null): number | null =>
  products.reduce<number | null>((total, product) => {
    const n = of(product)
    return total === null || n === null ? null : total + n
  }, 0)

export function productsTableOf(model: NowModel, clock: Clock): ProductsTable {
  const few = model.products.length <= PLANS_UNDER
  const ordered = model.products.toSorted(
    (a, b) => (b.shipped ?? 0) - (a.shipped ?? 0) || a.product.localeCompare(b.product),
  )
  const shown = few ? ordered : ordered.filter((product) => !quiet(product)).slice(0, PRODUCT_ROWS)
  const folded = ordered.filter((product) => !shown.includes(product))
  const hours = model.stretch ? { from: model.stretch.from, to: model.stretch.to } : null
  const lastsRead = model.parts.lasts.state !== 'failed'
  const row = (product: Product): ProductRow => ({
    key: product.product,
    name: product.product,
    project: product.project,
    page: product.key ?? null,
    ...rowOf(product),
    // how long work lasts is only known of now
    note: hours ? '' : noteOf(product, lastsRead, model.limit?.kind),
  })
  const other = model.other && {
    key: '',
    name: 'Other work',
    project: null,
    page: null,
    ...rowOf(model.other),
    note: '',
  }
  // the folded line draws on the same scale, so it counts to the top of it
  const together = clock.points.map((_, i) => folded.reduce((all, p) => all + (p.shippedPerBucket[i] ?? 0), 0))
  const all = [...shown.map((product) => product.shippedPerBucket), model.other?.shippedPerBucket ?? [], together]
  return {
    rows: shown.map(row),
    folded:
      folded.length === 0
        ? null
        : {
            label: `${count(folded.length)} more`,
            bars: together,
            day: dash(sum(folded, (p) => p.shipped24h)),
            atWork: dash(sum(folded, (p) => p.atWork)),
            queued: dash(sum(folded, (p) => p.queued)),
            rows: folded.map(row),
          },
    other,
    most: Math.max(1, ...all.flat()),
    bucket: model.bucket,
    domain: [clock.start, clock.end],
    points: clock.points,
    plans: few,
    hours,
  }
}

/** The table's reading, as old as the oldest part it draws from; without a clock it has no rows to order or draw. */
export function productsReading(model: NowModel, clock: Clock | null, now: number): Reading<ProductsTable> {
  if (model.parts.clock.state === 'failed' || clock === null) return FAILED
  const parts = [model.parts.clock, model.parts.work, model.parts.queue, model.parts.lasts]
  const [oldest] = parts.flatMap((part) => (part.readAt === null ? [] : [part.readAt])).toSorted()
  const at = oldest ?? model.at
  return seal(productsTableOf(model, clock), {
    at,
    old: parts.some((part) => part.state === 'old') || isOld(at, now, undefined, model.at),
  })
}

export interface PlanLine {
  plan: string
  project: string
  name: string
  words: string
}

/** The open plans of each product, in the read's order. */
export function plansByProduct({ entries }: Pick<PlanRoadmapModel, 'entries'>): Record<string, PlanLine[]> {
  const lines: Record<string, PlanLine[]> = {}
  for (const entry of entries) {
    if (entry.phase === 'done') continue
    const stands = standsWords(entry)
    ;(lines[entry.product] ??= []).push({
      plan: entry.plan,
      project: entry.plan.split('/')[0] ?? entry.plan,
      name: entry.name,
      words: `${planCount({ built: entry.built, total: entry.buildTotal })}. ${stands}`,
    })
  }
  return lines
}
