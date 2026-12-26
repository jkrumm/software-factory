import type { InsightPlan, StandingInsight } from './worth.ts'

/** The insights table (`factory.insights`) as the pass and the owner's "not useful" write it. */
export interface InsightStore {
  standing(): Promise<StandingInsight[]>
  /** by rule and product (`keyOf`): the figure of the newest ended insight, where it was called not useful */
  dismissed(): Promise<ReadonlyMap<string, number>>
  apply(plan: InsightPlan, at: Date): Promise<void>
  /** ends an open insight as not useful; `ended`: it had ended so already; null: no such insight open */
  notUseful(id: number, at: Date): Promise<'ended' | 'already' | null>
}
