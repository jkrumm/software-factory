import type { NowModel, PlanRoadmapModel } from '@software-factory/contract'
import { format } from './format.ts'
import type { Clock } from './now.ts'
import { planCount, standsWords } from './plan-roadmap.ts'
import { hoursWords } from './runway.ts'
import { FAILED, isOld, type Reading, seal } from './sealed.ts'

// The products under the Overview's clock: one row each on the clock's own buckets, as pure functions over `GET /v1/now`.

const count = (n: number): string => format.number(n)

/** The rows of products the table shows before the rest fold into one line. */
const PRODUCT_ROWS = 16
/** With this few products each row shows its open plans. */
const PLANS_UNDER = 4
/** "Lasts" is drawn as an outline up to this many hours. */
const LASTS_DRAWN_HOURS = 48

export interface ProductRow {
  key: string
  name: string
  /** what the row opens; null: the row is no product */
  project: string | null
  /** shipped per bucket of the clock, in its order */
  bars: number[]
  /** shipped in the last 24 hours */
  day: string
  /** a dash: not read */
  atWork: string
  queued: string
  /** `share`: of the 48 hours drawn; null: the words alone */
  lasts: { words: string; share: number | null }
  /** what holds this product back where that is not what holds the factory back */
  own: string | null
}

export interface ProductsTable {
  rows: ProductRow[]
  /** the quiet ones and those past the sixteenth; null: none */
  folded: { label: string; day: string; atWork: string; queued: string; rows: ProductRow[] } | null
  /** the work repos and the Issues of no known project, in one */
  other: ProductRow | null
  /** the top of every row's bars: the most one product shipped in one bucket */
  most: number
  bucket: NowModel['bucket']
  /** the columns the clock's axis holds past the last bucket: more than 0 once the reading is old */
  gaps: number
  /** the clock's buckets, the items the focus steps through */
  points: Clock['points']
  plans: boolean
  /** the rows count this stretch and not the last 24 hours */
  hours: { from: string; to: string } | null
}

type Figures = NonNullable<NowModel['other']>
type Product = NowModel['products'][number]

const dash = (n: number | null): string => (n === null ? '–' : count(n))
const lastsOf = ({ lastsHours: hours, queued, atWork }: Product, read: boolean): ProductRow['lasts'] => {
  if (!read) return { words: '–', share: null }
  // no figure to say it by: without a ship to measure the pace, or with nothing filed
  const filed = queued !== 0 || atWork !== 0
  if (hours === null || (hours === 0 && !filed)) return { words: filed ? 'no pace' : 'no work', share: null }
  // said as the runway says the same hours
  return { words: hoursWords(hours), share: hours <= LASTS_DRAWN_HOURS ? hours / LASTS_DRAWN_HOURS : null }
}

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
  const lastsRead = model.parts.lasts.state !== 'failed'
  const hours = model.stretch ? { from: model.stretch.from, to: model.stretch.to } : null
  const row = (product: Product): ProductRow => ({
    key: product.product,
    name: product.product,
    project: product.project,
    ...rowOf(product),
    // how long the work lasts is only known of now
    lasts: hours ? { words: '', share: null } : lastsOf(product, lastsRead),
    own: product.own && product.own.kind !== model.limit?.kind ? product.own.words : null,
  })
  const other = model.other && {
    key: '',
    name: 'Other work',
    project: null,
    ...rowOf(model.other),
    // the runway leaves the work repos out
    lasts: { words: hours ? '' : 'not counted', share: null },
    own: null,
  }
  const all = [...model.products.map((product) => product.shippedPerBucket), model.other?.shippedPerBucket ?? []]
  const [last] = clock.points.slice(-1)
  return {
    rows: shown.map(row),
    folded:
      folded.length === 0
        ? null
        : {
            label: `${count(folded.length)} more, ${dash(sum(folded, (p) => p.shipped))} shipped`,
            day: dash(sum(folded, (p) => p.shipped24h)),
            atWork: dash(sum(folded, (p) => p.atWork)),
            queued: dash(sum(folded, (p) => p.queued)),
            rows: folded.map(row),
          },
    other,
    most: Math.max(1, ...all.flat()),
    bucket: model.bucket,
    gaps: last ? Math.max(0, Math.round((+clock.end - +last.to) / (+last.to - +last.from))) : 0,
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
