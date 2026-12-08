import type { SQL } from 'bun'
import * as z from 'zod'

/** Every project with its stored `docs/plan.yaml` rows (key, adopted Issue); none where it has no file or it does not parse. */

const Stored = z.object({ name: z.string(), plan: z.unknown() })
const Plan = z.object({
  rows: z.array(z.object({ key: z.string().optional(), issue: z.number().int().min(1).optional() })),
})

export async function readStoredPlanFiles(sql: SQL) {
  const stored = (await sql`SELECT name, plan FROM factory.planning_projects`) as unknown[]
  return stored.map((raw) => {
    const { name, plan } = Stored.parse(raw)
    const parsed = Plan.safeParse(typeof plan === 'string' ? JSON.parse(plan) : plan)
    return { project: name, rows: parsed.success ? parsed.data.rows : [] }
  })
}
