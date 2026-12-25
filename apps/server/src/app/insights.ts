import type { InsightStore } from '../domains/improve/insight-store.ts'
import type { Clock } from '../kernel/clock.ts'
import { ok } from '../kernel/result.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** The one verb on an insight: not useful. */
export const insightVerbs = ({ uow, clock }: { uow: UnitOfWork<{ insights: InsightStore }>; clock: Clock }) => ({
  notUseful: (id: number) => uow.run(async ({ insights }) => ok(await insights.notUseful(id, clock.now()))),
})

export type InsightVerbs = ReturnType<typeof insightVerbs>
