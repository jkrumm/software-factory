import { REDONE_DAYS } from '@software-factory/contract'
import { errandGroups, newestSummary } from '../../domains/improve/errand-repeats.ts'
import { oneRaisePerRequest } from '../../kernel/errand-raises.ts'
import type { FinderIssue } from '../../domains/improve/finders.ts'
import type { InsightStore } from '../../domains/improve/insight-store.ts'
import {
  CAUSE_DAYS,
  FINDER_DAYS,
  findings,
  planInsights,
  USE_WINDOWS,
  type UseWindows,
  type WorthFacts,
} from '../../domains/improve/worth.ts'
import { groupKeyOf } from '../../domains/errands/match.ts'
import type { Clock } from '../../kernel/clock.ts'
import { err, ok, portError } from '../../kernel/result.ts'
import type { WorthReading } from '../../read/worth-facts.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { finderExists, statusOf } from './finders.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

export interface WorthWiring {
  uow: UnitOfWork<{ insights: InsightStore }>
  clock: Clock
  /** the record the rules are judged by (`read/worth-facts.ts`) */
  read: (now: Date, days: { redone: number; causes: number; use: UseWindows }) => Promise<WorthReading>
}

interface WorthPass {
  opened: number
  standing: number
  ended: number
}

/** The needs of each product, one group of errands per need, counted over `CAUSE_DAYS` days. */
function causesOf({ errands, productOf }: WorthReading, now: Date): WorthFacts['causes'] {
  return errandGroups(oneRaisePerRequest(errands), now, groupKeyOf, { days: CAUSE_DAYS, min: 1 }).flatMap((group) => {
    const product = productOf(group.errands.at(-1)?.repo ?? null)
    return product === null ? [] : [{ product, summary: newestSummary(group), episodes: group.episodes }]
  })
}

/** Each finder that still files, per product its findings of `FINDER_DAYS` days with a verdict are about. */
function findersOf({ finders, productOf }: WorthReading, now: Date): WorthFacts['finders'] {
  const since = now.getTime() - FINDER_DAYS * 86_400_000
  return finders
    .filter((entry) => finderExists(entry.loop, entry.finder))
    .flatMap((entry) => {
      const verdict = statusOf({ loop: entry.loop, class: entry.finder, issues: entry.issues }, now)
      const perProduct = new Map<string, FinderIssue[]>()
      for (const issue of entry.issues) {
        const product = productOf(issue.repo)
        if (product === null || issue.verdict === null || issue.filedAt.getTime() < since) continue
        perProduct.set(product, [...(perProduct.get(product) ?? []), issue])
      }
      return [...perProduct].map(([product, judged]) => ({
        product,
        finder: entry.finder,
        judged: judged.length,
        moved: judged.filter((issue) => issue.verdict === 'moved').length,
        mutedUntil: verdict.status === 'muted' ? verdict.mutedUntil : null,
      }))
    })
}

/** One look: the record is read, the nine rules judge it, and the insights are opened, confirmed or ended. */
export async function worthPass({ uow, clock, read }: WorthWiring) {
  const now = clock.now()
  let reading: WorthReading
  try {
    reading = await read(now, { redone: REDONE_DAYS, causes: CAUSE_DAYS, use: USE_WINDOWS })
  } catch (error) {
    return err(portError('unreadable', `the record could not be read: ${String(error).slice(0, 300)}`))
  }
  const found = findings({ ...reading.facts, causes: causesOf(reading, now), finders: findersOf(reading, now) }, now)
  return uow.run(async ({ insights }) => {
    const plan = planInsights(found, await insights.standing(), await insights.dismissed())
    await insights.apply(plan, now)
    return ok<WorthPass>({ opened: plan.open.length, standing: plan.still.length, ended: plan.end.length })
  })
}

/** Once a day: what is worth an act. */
export const WORTH_LOOP = declareLoop({ name: 'worth', fixedMs: 86_400_000, hangMs: 5 * 60_000 })

export const worthLoop = (wiring: LoopWiring, deps: WorthWiring): LoopSpec =>
  passLoop(wiring, {
    loop: WORTH_LOOP,
    active: (pass) => pass.opened + pass.ended > 0,
    pass: () => worthPass(deps),
    summary: (pass) => `${pass.opened} found, ${pass.standing} still true, ${pass.ended} ended`,
  })
