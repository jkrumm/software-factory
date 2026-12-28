import {
  DECISION_RESULTS_DAYS,
  type DecisionPlan,
  type DecisionResultsModel,
  type FindersModel,
  type FixFollowModel,
  type Insight,
  type InsightRule,
  type SeenCounts,
  type ShipSplitModel,
  THRESHOLDS,
  type ThreadsView,
  type WeekSpendModel,
} from '@software-factory/contract'
import { format } from './format.ts'

// What the Impact page says (`docs/design/impact.md`): every word and number of it comes from a read, by the code here.

const DAY_MS = 86_400_000

/** Under this many changes a share is a count. */
const COUNTS_BELOW = 30

export const IMPACT_WINDOWS = ['7d', '28d'] as const
export type ImpactWindow = (typeof IMPACT_WINDOWS)[number]
export const WINDOW_DAYS_OF: Readonly<Record<ImpactWindow, number>> = { '7d': 7, '28d': 28 }
/** The window of the address, for the read made before the router has parsed it. */
export const bootImpactWindow = (search: string): ImpactWindow => {
  const asked = new URLSearchParams(search).get('window')
  return IMPACT_WINDOWS.find((window) => window === asked) ?? '7d'
}
export const IMPACT_WINDOW_LABELS: Readonly<Record<ImpactWindow, string>> = { '7d': '7 days', '28d': '4 weeks' }

/** The start of a window, on the hour, so one answer is kept for the hour. */
export const windowStart = (window: ImpactWindow, now: number): string => {
  const hour = Math.floor(now / 3_600_000) * 3_600_000
  return new Date(hour - WINDOW_DAYS_OF[window] * DAY_MS).toISOString()
}

export const count = (n: number): string => format.number(n)
const changes = (n: number): string => `${count(n)} ${n === 1 ? 'change' : 'changes'}`
const percentOf = (share: number, digits = 0): string =>
  `${format.number(share * 100, { maximumFractionDigits: digits })} %`

/** A share of `whole`: under `COUNTS_BELOW` the two counts. */
export const shareWords = (part: number, whole: number, digits = 0): string =>
  whole < COUNTS_BELOW ? `${count(part)} of ${count(whole)}` : percentOf(part / whole, digits)

export type SeenPart = keyof SeenCounts

/** In the bar's order. The first three are what a person can see, as the Shipped list has it. */
export const SEEN_PARTS = [
  'others',
  'him',
  'library',
  'agents',
  'nobody',
  'notSaid',
] as const satisfies readonly SeenPart[]
export const SEEN_PART_WORDS: Readonly<Record<SeenPart, string>> = {
  others: 'Others',
  him: 'You',
  library: 'A library',
  agents: 'Agents',
  nobody: 'Nobody',
  notSaid: 'Not said',
}

export interface Head {
  sentence: string
  under: string
  total: number
  parts: { key: SeenPart; word: string; count: number; fraction: number; share: string }[]
}

const NUMBER_WORDS = ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
/** From this share of unsaid words on, the sentence says "at least". */
const UNSAID_MARK = 0.25

function headSentence(seen: number, total: number, unsaid: number): string {
  if (total === 0) return 'Nothing shipped in this time'
  if (total < COUNTS_BELOW) return `A person can see ${count(seen)} of ${changes(total)}`
  if (seen === 0) return 'A person can see none of the changes'
  const n = Math.round(total / seen)
  const least = unsaid / total >= UNSAID_MARK
  if (n <= 1) return least ? 'A person can see most changes, or more' : 'A person can see most changes'
  const one = `one change in ${NUMBER_WORDS[n - 2] ?? count(n)}`
  return least ? `A person can see at least ${one}` : `A person can see about ${one}`
}

export function headOf(counts: SeenCounts, otherWork: number, window: ImpactWindow): Head {
  const total = SEEN_PARTS.reduce((sum, key) => sum + counts[key], 0)
  const seen = counts.others + counts.him + counts.library
  return {
    sentence: headSentence(seen, total, counts.notSaid),
    under: [
      `${changes(total)} shipped in ${IMPACT_WINDOW_LABELS[window]}`,
      ...(otherWork > 0 ? [`${count(otherWork)} more in other work`] : []),
    ].join(', '),
    total,
    parts: SEEN_PARTS.map((key) => ({
      key,
      word: SEEN_PART_WORDS[key],
      count: counts[key],
      fraction: total === 0 ? 0 : counts[key] / total,
      share: total === 0 ? '0' : shareWords(counts[key], total),
    })),
  }
}

export const INSIGHTS_SHOWN = 3

/** Where each rule's figure comes from, in a person's words, and the part of the page or list that holds the changes. */
const RULE_SOURCE: Readonly<Record<InsightRule, string>> = {
  'not-live': 'What each product has live, against what shipped (read products-live).',
  'paused-changing': 'The changes shipped since the pause (read shipped).',
  'decision-due': 'Plan files and the figures their ships stated (read decision-results).',
  'need-again': 'The errands that reached you (read errand-repeats).',
  redone: 'The fixes that followed a shipped change (read fix-follow).',
  'finder-noise': 'What each helper filed and what it moved (read finders).',
}

export interface InsightCard {
  /** done twice only: the changes it counted */
  pairs?: FixFollowModel['pairs']
  id: number
  rule: InsightRule
  product: string
  claim: string
  /** null: the claim says it */
  figure: string | null
  window: string
  /** the act as a sentence; null: the factory did it already */
  act: string | null
  done: string | null
  counted: string
  source: string
  couldBeWrong: string
  nextReading: string
}

/**
 * The figure in words, or null where the claim already says it: every rule writes its figure into its sentence, and a
 * number stands once. A share is stored as a fraction of one, and the server names its units in the plural.
 */
const figureWords = ({ rule, figure: { value, unit }, claim }: Insight): string | null => {
  // its figure is the rest of the two numbers the claim says
  if (rule === 'finder-noise') return null
  const said = unit === 'share' ? `${Math.round(value * 100)}%` : `${value}`
  if (new RegExp(`(^|[^0-9.])${said}([^0-9]|$)`).test(claim)) return null
  if (unit === 'share') return `${percentOf(value)} done twice`
  return `${count(value)} ${value === 1 ? unit.replace(/^(\w+)s\b/, '$1') : unit}`
}

export const insightCard = (one: Insight): InsightCard => ({
  ...(one.pairs && one.pairs.length > 0 ? { pairs: one.pairs } : {}),
  id: one.id,
  rule: one.rule,
  product: one.product,
  claim: one.claim,
  figure: figureWords(one),
  // "28 days" alone does not say whether something waited that long or was counted over it
  window: /^\d+ days$/.test(one.window) ? `counted over ${one.window}` : one.window,
  act: one.done === null ? one.act : null,
  done: one.done,
  counted: one.counted,
  source: RULE_SOURCE[one.rule],
  couldBeWrong: one.couldBeWrong,
  nextReading: format.date(new Date(one.nextReading), 'day'),
})

/** One single-quoted shell word. */
const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`

/** The command that says an insight's act in a new chat of its product. A product with no chats names none. */
export function actCommand(
  card: { id: number; product: string; act: string },
  products: ThreadsView['on'] | undefined,
): string {
  const slug = products?.find((one) => one.name === card.product || one.product === card.product)?.product
  return [
    'factory thread new',
    ...(slug ? [`--product ${slug}`] : []),
    `--id ${['insight', card.id].join('-')}`,
    `--text ${quoted(slug ? card.act : `${card.product}: ${card.act}`)}`,
  ].join(' ')
}

export const WENT_BY = ['product', 'undertaking'] as const
export type WentBy = (typeof WENT_BY)[number]
export const WENT_BY_LABELS: Readonly<Record<WentBy, string>> = { product: 'By product', undertaking: 'By undertaking' }

export const WENT_WEEKS = 4
const WENT_NAMED = 5
const REST_ROWS = 10

export interface WentRow {
  key: string
  name: string
  /** the project the row opens */
  project: string
  weeks: number[]
  total: number
  /** its share of last week's subscription week; null: not known or by undertaking */
  ofWeek: string | null
}

export interface Went {
  /** "from 27 Nov", oldest first */
  weeks: string[]
  /** the largest rows, then "Everything else" where there is one; the series of the bars */
  series: { key: string; name: string; weeks: number[] }[]
  /** the rows of the list: every named one, then the next largest, and how many more there are */
  rows: WentRow[]
  more: number
  total: number
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0)

function ofWeek(spend: WeekSpendModel | null, product: string): string | null {
  const last = spend?.weeks.find((week) => week.back === 1)
  const share = last?.byProduct.find((one) => one.key === product)?.percent
  if (share === undefined) return null
  return `${format.number(share, { maximumFractionDigits: share < 1 ? 1 : 0 })} % of last week\u2019s quota`
}

/**
 * What the product rows' quota shares owe their reader, read apart from the split: null while they are current or still
 * on their way; else that they are old, with their time, or not read.
 */
export function quotaNote(
  read: { at: string | null; old: boolean; failed: boolean },
  timeWords: (at: string) => string,
): string | null {
  if (read.at === null) return read.failed ? 'quota shares not read' : null
  return read.old || read.failed ? `quota shares read ${timeWords(read.at)}` : null
}

/** The last four times seven days of the split, ending with its last day. */
export function wentOf(model: ShipSplitModel, by: WentBy, spend: WeekSpendModel | null): Went {
  const days = model.days.slice(-WENT_WEEKS * 7)
  const offset = model.days.length - days.length
  const starts = Array.from({ length: WENT_WEEKS }, (_, week) => days[week * 7])
  const rows = new Map<string, WentRow>()
  for (const one of model.went) {
    const key = by === 'product' ? one.product : `${one.product}\u0000${one.plan ?? ''}`
    const row = rows.get(key) ?? {
      key,
      name: by === 'product' ? one.product : `${one.product}: ${one.plan ?? 'no undertaking'}`,
      project: one.project,
      weeks: Array<number>(WENT_WEEKS).fill(0),
      total: 0,
      ofWeek: by === 'product' ? ofWeek(spend, one.product) : null,
    }
    rows.set(key, row)
    for (let at = 0; at < days.length; at++) {
      const n = one.counts[offset + at] ?? 0
      const week = Math.floor(at / 7)
      row.weeks[week] = (row.weeks[week] ?? 0) + n
      row.total += n
    }
  }
  const all = [...rows.values()]
    .filter((row) => row.total > 0)
    .toSorted((a, b) => b.total - a.total || a.name.localeCompare(b.name))
  const rest = all.slice(WENT_NAMED)
  const series = all.slice(0, WENT_NAMED).map(({ key, name, weeks }) => ({ key, name, weeks }))
  if (rest.length > 0)
    series.push({
      key: 'rest',
      name: 'Everything else',
      weeks: Array.from({ length: WENT_WEEKS }, (_, week) => sum(rest.map((row) => row.weeks[week] ?? 0))),
    })
  return {
    weeks: starts.map((day) => (day ? `from ${format.date(new Date(day), 'day', { timeZone: 'UTC' })}` : '')),
    series,
    rows: all.slice(0, WENT_NAMED + REST_ROWS),
    more: Math.max(0, all.length - WENT_NAMED - REST_ROWS),
    total: sum(all.map((row) => row.total)),
  }
}

export type DecisionTone = 'good' | 'warn' | 'neutral'

export interface DecisionLine {
  key: string
  date: string
  words: string
  /** one per figure or per measurement without one */
  figures: { key: string; text: string; verdict: string; tone: DecisionTone }[]
  /** YYYY-MM-DD of the next figure still to be read; null: none */
  due: string | null
}

const VERDICTS = {
  met: { verdict: 'Met', tone: 'good' },
  missed: { verdict: 'Missed', tone: 'warn' },
  unclear: { verdict: 'Unclear', tone: 'neutral' },
} as const

const shortDay = (day: string): string => format.date(new Date(day), 'day', { timeZone: 'UTC' })

function figuresOf(plan: DecisionPlan): DecisionLine['figures'] {
  return plan.measures.flatMap((measure): DecisionLine['figures'] => {
    if (measure.figures.length > 0)
      return measure.figures.map((figure, at) => ({
        key: `${measure.row}-${at}`,
        text: [
          `${figure.figure}: ${figure.now}`,
          figure.before === undefined ? null : `before ${figure.before}`,
          figure.target === undefined ? null : `target ${figure.target}`,
        ]
          .filter(Boolean)
          .join(', '),
        ...VERDICTS[figure.verdict],
      }))
    const verdict =
      measure.state === 'never_read'
        ? 'Never read'
        : measure.due === null
          ? 'No date yet'
          : `Read on ${shortDay(measure.due)}`
    return [
      { key: measure.row, text: measure.title, verdict, tone: measure.state === 'never_read' ? 'warn' : 'neutral' },
    ]
  })
}

/** What is still to be read stands on top, the soonest first; then the newest decision. */
export function decisionLines(model: DecisionResultsModel): DecisionLine[] {
  const lines = model.plans.map((plan): DecisionLine => {
    const due = plan.measures
      .flatMap((measure) => (measure.state === 'due' && measure.due !== null ? [measure.due] : []))
      .toSorted()[0]
    const latest = plan.decided.toSorted((a, b) => a.date.localeCompare(b.date)).at(-1)
    return {
      key: plan.plan,
      date: plan.date === null ? '' : shortDay(plan.date),
      words: latest?.words ?? `${plan.title} (this plan's)`,
      figures: figuresOf(plan),
      due: due ?? null,
    }
  })
  const dated = lines.filter((line) => line.due !== null).toSorted((a, b) => (a.due ?? '').localeCompare(b.due ?? ''))
  return [...dated, ...lines.filter((line) => line.due === null)]
}

export const noFigureWords = (model: DecisionResultsModel): string | null => {
  const n = model.noFigureNamed.count
  return n === 0
    ? null
    : `${count(n)} ${n === 1 ? 'decision' : 'decisions'} of the last ${DECISION_RESULTS_DAYS} days named no figure.`
}

/** The share of changes done twice that the factory holds itself to. */
const TWICE_LIMIT = THRESHOLDS.kpis.fix_follow_72h.max ?? 0

export interface TwiceProduct {
  product: string
  share: string
  over: boolean
  pairs: FixFollowModel['pairs']
}

export interface Twice {
  /** null: no change is old enough to say */
  share: string | null
  counted: string
  limit: string
  over: boolean
  products: TwiceProduct[]
}

const isOver = (followed: number, due: number): boolean => due >= COUNTS_BELOW && followed / due > TWICE_LIMIT

export function twiceOf(model: FixFollowModel): Twice {
  const { due72h: due, followed72h: followed } = model.total
  return {
    share: due === 0 ? null : shareWords(followed, due, 1),
    counted: `Last ${count(model.days)} days: ${count(followed)} of ${changes(due)} at least 3 days old needed a fix within 3 days`,
    limit: `limit ${percentOf(TWICE_LIMIT, 1)}`,
    over: isOver(followed, due),
    products: model.products
      .filter((group) => group.followed72h > 0)
      .toSorted((a, b) => b.followed72h - a.followed72h || a.key.localeCompare(b.key))
      .map((group) => ({
        product: group.key,
        share: shareWords(group.followed72h, group.due72h, 1),
        over: isOver(group.followed72h, group.due72h),
        pairs: model.pairs.filter((pair) => pair.product === group.key),
      })),
  }
}

export interface Helpers {
  sentence: string
  loops: { loop: string; filed: number; measured: number; moved: number; worse: number; unmeasured: number }[]
}

export function helpersOf(model: FindersModel): Helpers {
  const loops = [...Map.groupBy(model.finders, (finder) => finder.loop)]
    .map(([loop, finders]) => ({
      loop,
      filed: sum(finders.map((f) => f.issues)),
      measured: sum(finders.map((f) => f.measured)),
      moved: sum(finders.map((f) => f.moved)),
      worse: sum(finders.map((f) => f.worse)),
      unmeasured: sum(finders.map((f) => f.unmeasured)),
    }))
    .toSorted((a, b) => b.filed - a.filed || a.loop.localeCompare(b.loop))
  const filed = sum(loops.map((l) => l.filed))
  const measured = sum(loops.map((l) => l.measured))
  const moved = sum(loops.map((l) => l.moved))
  return {
    sentence:
      filed === 0
        ? 'The helpers have filed nothing yet.'
        : measured === 0
          ? `The helpers filed ${changes(filed)} so far; none is measured yet.`
          : `The helpers filed ${changes(filed)} so far; ${count(moved)} of ${count(measured)} measured moved their figure.`,
    loops,
  }
}
