// What the nine rules of `domains/improve/worth.ts` are judged by, read from the record. Work repos are in none of it.

import type { SQL } from 'bun'
import * as z from 'zod'
import type { ReachedErrand } from '../domains/improve/errand-repeats.ts'
import type { FinderIssue, FindingLoop } from '../domains/improve/finders.ts'
import type { UseWindows, WorthFacts } from '../domains/improve/worth.ts'
import { readDecisionResults } from './decision-results.ts'
import { readReachedErrands } from './errand-repeats.ts'
import { followFigures, readFollowShips } from './fix-follow.ts'
import { loopReads } from './loops.ts'
import { projectOf } from '../kernel/project-of.ts'
import { readIssues } from './planning.ts'
import { productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'
import { readUseFacts } from './use-facts.ts'

const DAY_MS = 86_400_000
/** further back than the read's 90 days: a figure still unread does not stop being due by growing old */
const RULE_DECISION_DAYS = 365
/** the project the refusals and the chats are about */
const SELF_REPO = 'software-factory'

const Live = z.object({
  repo: z.string(),
  ref: z.string().nullable(),
  behind: z.number().int().nullable(),
  waiting_since: z.date().nullable(),
})
const Paused = z.object({ project: z.string(), set_at: z.date() })
const Since = z.object({ id: z.string(), repo: z.string(), at: z.date() })

/** The facts, the errands and finder records the caller groups and judges, and `productOf` for them. */
export interface WorthReading {
  facts: Omit<WorthFacts, 'causes' | 'finders'>
  errands: ReachedErrand[]
  finders: { loop: FindingLoop; finder: string; issues: FinderIssue[] }[]
  /** null: a work repo or a repo of no project */
  productOf: (repo: string | null) => string | null
}

/** `days`: how far back the rules look, the figures of the domain. */
export async function readWorthFacts(
  sql: SQL,
  input: { now: Date; productsFile: unknown; days: { redone: number; causes: number; use: UseWindows } },
): Promise<WorthReading> {
  const { now } = input
  const projects = await loadProjects(sql)
  const products = productsOf(input.productsFile, { order: [], of: () => 'Other' }, projects)
  const open = new Set(projects.filter((p) => !products.isWork(p.name)).map((p) => p.name))
  // an Issue's repo is a project name, or a path below one
  const projectNameOf = (repo: string) => {
    const name = projectOf(projects, repo)?.name
    return name !== undefined && open.has(name) ? name : null
  }
  const productOf = (repo: string) => {
    const name = projectNameOf(repo)
    return name === null ? null : products.productOf(name)
  }

  const live = ((await sql`SELECT repo, ref, behind, waiting_since FROM factory.product_live`) as unknown[]).flatMap(
    (raw) => {
      const row = Live.parse(raw)
      const product = productOf(row.repo)
      return product === null
        ? []
        : [
            {
              product,
              repo: row.repo,
              behind: row.behind,
              waitingSince: row.waiting_since,
              unread: row.behind === null && row.ref !== null,
            },
          ]
    },
  )

  const pausedRows = (
    (await sql`
      SELECT project, set_at FROM factory.capacity_queue_states
      WHERE paused AND state = 'drain' AND until IS NULL`) as unknown[]
  ).map((raw) => Paused.parse(raw))
  const earliest = Math.min(...pausedRows.map((row) => row.set_at.getTime()))
  // a shipped change: an accepted ship with its commits, as `ProductLiveStore.ships` reads one; a close alone changes nothing
  const shippedSince = (
    pausedRows.length === 0
      ? []
      : ((await sql`
          SELECT i.id, coalesce(e.payload->>'repo', i.repo) AS repo, max(s.at) AS at FROM factory.quality_ships s
          JOIN factory.quality_evidence e ON e.source_key = s.event_key AND e.issue_id = s.issue_id AND e.kind = 'commits'
          JOIN factory.issues i ON i.id = s.issue_id
          WHERE s.result = 'accepted' AND s.at > ${new Date(earliest)}
          GROUP BY i.id, 2`) as unknown[])
  ).map((raw) => Since.parse(raw))
  // what the pause itself lets through: every finding of the Issue is security
  const securityFixes = new Set<string>(await readIssues(sql).securityFixIssues())
  const paused = new Map<string, { product: string; since: Date; changed: number }>()
  for (const row of pausedRows) {
    const product = productOf(row.project)
    if (product === null) continue
    const changed = shippedSince.filter(
      (ship) => ship.at > row.set_at && !securityFixes.has(ship.id) && projectNameOf(ship.repo) === row.project,
    ).length
    const before = paused.get(product)
    paused.set(product, {
      product,
      since: before && before.since < row.set_at ? before.since : row.set_at,
      changed: (before?.changed ?? 0) + changed,
    })
  }

  const results = await readDecisionResults(sql, { now, days: RULE_DECISION_DAYS, productsFile: input.productsFile })
  const today = now.toISOString().slice(0, 10)
  const decisions = results.plans.flatMap((plan) =>
    plan.measures.flatMap((measure): WorthFacts['decisions'][number][] => {
      const base = { product: plan.product, plan: plan.plan, title: plan.title }
      const date = measure.due ?? plan.date ?? today
      const missed = measure.figures.filter((figure) => figure.verdict === 'missed')
      if (missed.length > 0) return missed.map(() => ({ ...base, why: 'missed', date }))
      const late = measure.state === 'never_read' || (measure.state === 'due' && date <= today)
      return late ? [{ ...base, why: 'due', date }] : []
    }),
  )

  const ships = await readFollowShips(sql, { from: new Date(now.getTime() - input.days.redone * DAY_MS), to: now })
  const shipsOf = new Map<string, typeof ships>()
  for (const ship of ships) {
    const product = productOf(ship.repo)
    if (product !== null) shipsOf.set(product, [...(shipsOf.get(product) ?? []), ship])
  }
  const redone = [...shipsOf].map(([product, own]) => {
    const figures = followFigures(own, now)
    return { product, due: figures.due72h, followed: figures.followed72h }
  })

  const use = { product: productOf(SELF_REPO), ...(await readUseFacts(sql, now, input.days.use)) }

  return {
    facts: { live, paused: [...paused.values()], decisions, redone, use },
    errands: (await readReachedErrands(sql, { now, days: input.days.causes })).filter((errand) => errand.open),
    finders: (await loopReads(sql).allClassIssues()).map((entry) => ({
      loop: entry.loop,
      finder: entry.class,
      issues: entry.issues,
    })),
    productOf: (repo) => (repo === null ? null : productOf(repo)),
  }
}
