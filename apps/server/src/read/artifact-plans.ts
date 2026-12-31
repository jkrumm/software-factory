import { type ArtifactPlanLine, type PlanRoadmapModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { dayOf, planOver } from '../kernel/plan-state.ts'
import type { HorizonOptions, SlateOf } from './horizon.ts'
import { readPlanStates } from './library.ts'
import { readPlanRoadmap } from './plan-roadmap.ts'

/**
 * How the plans of one document stand today, for the line above its text: the roadmap's sentence where the roadmap carries
 * the plan, else the library's state of it (a later, closed or long finished one). Beside them the newest
 * document of the same kind written later for one of them. A plan that cannot be read stays on the answer with no state.
 */

export interface ArtifactPlans {
  plans: ArtifactPlanLine[]
  newer: { id: string; title: string } | null
}

export type ArtifactPlanOptions = HorizonOptions & { slate: SlateOf }

const Own = z.object({
  plan: z.string(),
  how: z.enum(['stated', 'issue', 'named', 'session', 'title']),
  plan_steps: z.number().int().nullable(),
})
const Newer = z.object({ id: z.string(), title: z.string() })

type Standing = Pick<ArtifactPlanLine, 'name' | 'state' | 'holder' | 'sentence' | 'built' | 'total'>
type Done = PlanRoadmapModel['recent'][number]

/** "both figures met": what the closing card says of its measurement rows; empty where it has none. */
function figureWords({ card }: Done): string {
  const count = card.figures.length
  if (count === 0) return ''
  if (card.verdict === 'met')
    return count === 1 ? 'its figure met' : count === 2 ? 'both figures met' : `all ${count} figures met`
  return card.verdict === 'missed' ? 'a figure missed' : ''
}

/** "Over since 21 December: all shipped, both figures met." */
function overSentence(now: Date, at: Date | null, built: number, total: number, figures = ''): string {
  if (at === null) return planOver({ now, at, built }).sentence
  const rows = total === 0 ? '' : built === total ? 'all shipped' : `${built} of ${total} shipped`
  const tail = [rows, figures].filter(Boolean).join(', ')
  return `Over since ${dayOf(at, now)}${tail ? `: ${tail}` : ''}.`
}

/**
 * The roadmap's sentence, without the two that carry the factory's own words: a stopped row's recorded reason, and the
 * plan paths a later plan starts after. The page is read by the owner, and the plan's own page says the rest.
 */
export function plainSentence({
  now,
  built,
  buildTotal,
}: Pick<PlanRoadmapModel['entries'][number], 'now' | 'built' | 'buildTotal'>): string {
  const counted = `${built} of ${buildTotal} shipped.`
  if (now.state === 'waiting' && now.holder === 'stopped') return `${counted} The rest is stopped.`
  if (now.state === 'later' && now.holder === 'plan') return `Later, after another plan. ${counted}`
  return now.sentence
}

async function standings(
  sql: SQL,
  refs: readonly string[],
  options: ArtifactPlanOptions,
): Promise<Map<string, Standing>> {
  const { now } = options
  const [model, states] = await Promise.all([
    readPlanRoadmap(sql, { ...options, only: new Set(refs) }),
    readPlanStates(sql, refs, { now, productsFile: options.productsFile }),
  ])
  const found = new Map<string, Standing>()
  for (const [plan, facts] of states) {
    const parked = facts.built < facts.total ? `${facts.built} of ${facts.total} shipped.` : ''
    found.set(plan, {
      name: facts.name,
      state: facts.state,
      holder: null,
      sentence:
        facts.state === 'over'
          ? overSentence(now, facts.overSince, facts.built, facts.total)
          : facts.state === 'later'
            ? ['Later.', parked].filter(Boolean).join(' ')
            : `${facts.built} of ${facts.total} shipped.`,
      built: facts.built,
      total: facts.total,
    })
  }
  for (const entry of model.entries)
    found.set(entry.plan, {
      name: entry.name,
      state: entry.now.state,
      holder: entry.now.holder,
      sentence: plainSentence(entry),
      built: entry.built,
      total: entry.buildTotal,
    })
  for (const done of model.recent) {
    const facts = states.get(done.plan)
    // the count its chat row gives, its build rows; a plan with none counts what it shipped
    const rows = done.total > 0 ? done : { built: done.shipped, total: done.shipped }
    const built = facts?.built ?? rows.built
    const total = facts?.total ?? rows.total
    found.set(done.plan, {
      name: done.name,
      state: 'over',
      holder: null,
      sentence: overSentence(now, new Date(done.at), built, total, figureWords(done)),
      built,
      total,
    })
  }
  return found
}

export async function readArtifactPlans(
  sql: SQL,
  artifactId: string,
  options: () => Promise<ArtifactPlanOptions>,
  unread: (error: unknown) => void,
): Promise<ArtifactPlans> {
  const rows: unknown[] = await sql`
    SELECT p.plan, p.how, t.plan_steps FROM factory.artifact_plans p
    LEFT JOIN factory.artifact_texts t ON t.artifact_id = p.artifact_id
    WHERE p.artifact_id = ${artifactId} ORDER BY p.at, p.plan`
  const own = rows.map((row) => Own.parse(row))
  if (own.length === 0) return { plans: [], newer: null }
  const refs = own.map((row) => row.plan)
  const newer: unknown[] = await sql`
    SELECT b.id, b.title FROM factory.artifacts a
    JOIN factory.artifacts b ON b.kind = a.kind AND b.created_at > a.created_at AND b.retired_at IS NULL
      AND (a.collection_id IS NULL OR b.collection_id IS DISTINCT FROM a.collection_id)
    WHERE a.id = ${artifactId} AND a.kind <> 'decision'
      AND EXISTS (SELECT 1 FROM factory.artifact_plans q WHERE q.artifact_id = b.id AND q.plan IN ${sql(refs)})
    ORDER BY b.created_at DESC, b.id DESC LIMIT 1`
  let found = new Map<string, Standing>()
  try {
    found = await standings(sql, refs, await options())
  } catch (error) {
    // the document is still served; each line says that its state is not known
    unread(error)
  }
  return {
    plans: own.map((row) => ({
      plan: row.plan,
      how: row.how,
      // one count is stored per document: with several plans it is none of theirs
      writtenFor: own.length === 1 ? row.plan_steps : null,
      ...(found.get(row.plan) ?? {
        name: row.plan.slice(row.plan.indexOf('/') + 1),
        state: null,
        holder: null,
        sentence: null,
        built: 0,
        total: 0,
      }),
    })),
    newer: newer[0] ? Newer.parse(newer[0]) : null,
  }
}
