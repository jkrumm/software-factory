import type { PlanRoadmapInitiative, PlanRoadmapLater, PlanRoadmapWindow } from '@software-factory/contract'
import { LaterWindow, PlanLater } from '@software-factory/contract/plan-folder'
import type { SQL } from 'bun'
import * as z from 'zod'
import { planStateOf } from '../kernel/plan-state.ts'
import { readLater } from './plan-later.ts'
import { productOfStored, type Products } from './products.ts'
import { shortNameOf } from './short-name.ts'

/** What the roadmap by plan reads of the plans not being built yet and of the initiatives. Read-only SQL. */

/** A later plan before the roadmap places it in an initiative. */
export type LaterPlanFacts = Omit<PlanRoadmapLater, 'initiative'>
/** A stored initiative that parsed at least once: its plans as refs. */
export type InitiativeFacts = Pick<PlanRoadmapInitiative, 'id' | 'name' | 'outcome' | 'window'> & {
  project: string
  plans: readonly string[]
}

const windowOf = (value: unknown): PlanRoadmapWindow | null => {
  const parsed = LaterWindow.safeParse(value)
  return parsed.success ? { from: parsed.data.from, to: parsed.data.to ?? null } : null
}

/** The later plan a product takes up next: the earliest window, else the first by name. */
export function namedLater(plans: readonly LaterPlanFacts[]): LaterPlanFacts | undefined {
  const from = (plan: LaterPlanFacts): string => plan.window?.from ?? '9999'
  return plans.toSorted((a, b) => from(a).localeCompare(from(b)) || a.name.localeCompare(b.name, 'en'))[0]
}

/** The project of a plan ref `<project>/<plan>`. */
export const projectOfRef = (ref: string): string => ref.slice(0, ref.indexOf('/'))

const LaterRow = z.object({
  id: z.string(),
  project: z.string(),
  plan: z.string(),
  title: z.string(),
  name: z.string().nullable(),
  about: z.unknown(),
  outcome: z.string().nullable(),
  later: z.unknown(),
  rows: z.number().int(),
})

/** The plans in phase later (`kernel/plan-later.ts`); `open` are the projects that are no work repo. */
export async function readLaterPlans(
  sql: SQL,
  { now, products, open }: { now: Date; products: Products; open: ReadonlySet<string> },
): Promise<LaterPlanFacts[]> {
  const later = await readLater(sql)
  if (later.size === 0) return []
  const rows: unknown[] = await sql`
    SELECT p.id, p.project, p.plan, p.title, p.name, p.about, p.outcome, p.later,
      (SELECT count(*)::int FROM factory.plan_rows r WHERE r.project = p.project AND r.plan = p.plan AND r.open) AS rows
    FROM factory.plans p WHERE p.later IS NOT NULL`
  return rows
    .map((raw) => LaterRow.parse(raw))
    .filter((row) => later.has(row.id) && open.has(row.project))
    .map((row): LaterPlanFacts => {
      // a block that does not parse keeps its plan later and says nothing
      const block = PlanLater.safeParse(row.later).data ?? {}
      const about = z.array(z.string()).catch([]).parse(row.about)
      const built = about.filter((one) => open.has(one))
      const after = (block.after ?? []).filter((ref) => open.has(projectOfRef(ref)))
      const when = block.when ?? null
      return {
        now: planStateOf({ now, parked: { kind: 'later', after, when }, rows: [] }),
        plan: row.id,
        product: productOfStored(products, { about: row.about, project: row.project, open }),
        name: row.name ?? shortNameOf(row.title, row.plan),
        about: built.length > 0 ? built : [row.project],
        outcome: row.outcome,
        window: windowOf(block.window),
        when,
        after,
        releasedBy: block.after?.length ? 'after' : 'owner',
        rows: row.rows,
      }
    })
}

const InitiativeRow = z.object({
  id: z.string(),
  project: z.string(),
  name: z.string(),
  outcome: z.string(),
  window: z.unknown(),
  plans: z.array(z.string()),
})

/** The initiatives whose file has parsed once, by id. */
export async function readInitiatives(sql: SQL): Promise<InitiativeFacts[]> {
  const rows: unknown[] = await sql`
    SELECT id, project, name, outcome, "window", plans FROM factory.initiatives
    WHERE name IS NOT NULL AND outcome IS NOT NULL AND plans IS NOT NULL ORDER BY id`
  return rows.map((raw) => {
    const row = InitiativeRow.parse(raw)
    return { ...row, window: windowOf(row.window) }
  })
}

/** Later plans by their place in the initiatives, then window (none last), then name. */
export function laterOf(plans: readonly LaterPlanFacts[], initiatives: readonly InitiativeFacts[]): PlanRoadmapLater[] {
  const places = initiatives.flatMap((one) => one.plans.map((plan) => ({ plan, initiative: one.id })))
  const placeOf = (plan: string): number => {
    const found = places.findIndex((place) => place.plan === plan)
    return found === -1 ? places.length : found
  }
  return plans
    .map((plan) => ({ ...plan, initiative: places[placeOf(plan.plan)]?.initiative ?? null }))
    .sort(
      (a, b) =>
        placeOf(a.plan) - placeOf(b.plan) ||
        (a.window?.from ?? '9999').localeCompare(b.window?.from ?? '9999') ||
        a.name.localeCompare(b.name, 'en'),
    )
}
