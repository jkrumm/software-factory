/**
 * The one figure a chat measures, with its series by day (`ThreadView.figure`): the chat's rhythm says it, else an open
 * measure row of a plan it holds. Only figures the factory already counts are drawn; words that name none draw none.
 */
import type { ThreadFigureView } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { countedFrom } from '../kernel/epoch.ts'
import { readMiniWaits } from './packet-throughput-manager.ts'
import { countedShipped } from './ship-split.ts'

type Key = ThreadFigureView['key']

/** The words that name a figure in a rhythm or a row's `measures`; the earliest named one of a text wins. */
const FIGURES = {
  step_wait: { name: 'Step wait on the mini', unit: 'minutes', better: 'down', words: /\bstep[ -]waits?\b/i },
  shipped: {
    name: 'Changes shipped',
    unit: 'changes',
    better: 'up',
    // a count or a rate, never the bare verb: "what shipped since the last look" measures nothing
    words: /\b(changes shipped|shipped (a|an|per|each) (hour|day|week)|closed issues|issues closed)\b/i,
  },
} as const satisfies Record<Key, Pick<ThreadFigureView, 'name' | 'unit' | 'better'> & { words: RegExp }>

export function figureNamed(texts: readonly string[]): Key | null {
  for (const text of texts) {
    const named = (Object.keys(FIGURES) as Key[])
      .map((key) => ({ key, at: text.search(FIGURES[key].words) }))
      .filter((one) => one.at >= 0)
      .toSorted((a, b) => a.at - b.at)[0]
    if (named) return named.key
  }
  return null
}

const DAY_MS = 86_400_000
/** The most days drawn. */
const DAYS = 14
/** The days before the chat began that the figure is held against. */
const USUAL_DAYS = 7

const dayStart = (at: Date): number => Math.floor(at.getTime() / DAY_MS) * DAY_MS

/** The full UTC days drawn and the ones the usual figure is the mean of. */
export function figureDays(input: { madeAt: Date; now: Date; epoch: Date | null }): {
  shown: string[]
  usual: string[]
} {
  const counted = countedFrom(new Date(0), input.epoch)
  // a day the counting began in is not a whole one
  const first = Math.ceil(counted.getTime() / DAY_MS) * DAY_MS
  const today = dayStart(input.now)
  const made = dayStart(input.madeAt)
  const days = (from: number, to: number): string[] => {
    const out: string[] = []
    for (let at = Math.max(from, first); at < Math.min(to, today); at += DAY_MS)
      out.push(new Date(at).toISOString().slice(0, 10))
    return out
  }
  const before = made - USUAL_DAYS * DAY_MS
  return { shown: days(Math.max(before, today - DAYS * DAY_MS), today), usual: days(before, made) }
}

/** What each day came to, from the moments and amounts counted; a day with none is 0. */
export function figureSeries(
  key: Key,
  days: { shown: readonly string[]; usual: readonly string[] },
  counted: readonly { at: Date; amount: number }[],
): ThreadFigureView | null {
  if (days.shown.length === 0) return null
  const sums = new Map<string, number>()
  for (const { at, amount } of counted) {
    const day = at.toISOString().slice(0, 10)
    sums.set(day, (sums.get(day) ?? 0) + amount)
  }
  const of = (day: string): number => Math.round(sums.get(day) ?? 0)
  const { name, unit, better } = FIGURES[key]
  return {
    key,
    name,
    unit,
    better,
    days: days.shown.map((day) => ({ day, value: of(day) })),
    usual:
      days.usual.length === 0
        ? null
        : Math.round(days.usual.reduce((sum, day) => sum + of(day), 0) / days.usual.length),
  }
}

const Measures = z.object({ plan: z.string(), measures: z.string() })

/** The `measures` of the open measure rows of these plans, the plans in the order given. */
async function openMeasures(sql: SQL, plans: readonly string[]): Promise<string[]> {
  if (plans.length === 0) return []
  const rows: unknown[] = await sql`
    SELECT project || '/' || plan AS plan, head->>'measures' AS measures FROM factory.plan_rows
    WHERE open AND head->>'measures' IS NOT NULL AND project || '/' || plan IN ${sql(plans)}
    ORDER BY key`
  const found = rows.map((row) => Measures.parse(row))
  return plans.flatMap((plan) => found.filter((row) => row.plan === plan).map((row) => row.measures))
}

export async function figureOfChat(
  sql: SQL,
  chat: { rhythm: string | null; plans: readonly string[] },
): Promise<Key | null> {
  return figureNamed([...(chat.rhythm === null ? [] : [chat.rhythm]), ...(await openMeasures(sql, chat.plans))])
}

export async function readFigure(
  sql: SQL,
  key: Key,
  input: { madeAt: Date; now: Date; epoch: Date | null },
): Promise<ThreadFigureView | null> {
  const days = figureDays(input)
  const firstDay = [...days.usual, ...days.shown].toSorted()[0]
  if (firstDay === undefined) return null
  const from = new Date(`${firstDay}T00:00:00Z`)
  const counted =
    key === 'shipped'
      ? (await countedShipped(sql, from)).map(({ at }) => ({ at, amount: 1 }))
      : (await readMiniWaits(sql, input.now, input.now.getTime() - from.getTime())).map(({ at, split }) => ({
          at,
          amount: Object.values(split).reduce((sum, ms) => sum + ms, 0) / 60_000,
        }))
  return figureSeries(key, days, counted)
}
