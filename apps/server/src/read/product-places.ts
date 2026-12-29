import type { ProductPlacesModel, ProductPlaces, RepoPlaces } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { projectOf } from '../kernel/project-of.ts'
import { PlacesOverrideRow, placesFigure } from './bottleneck.ts'
import { boundedRead } from './bounded.ts'
import { readProductRows } from './product-rows.ts'
import { loadProjects } from './project-page.ts'

const TIMEOUT_MS = 5_000
const DAY_MS = 86_400_000
/** A look speaks for the time until the next one, at most this long: the samples are five minutes apart or more. */
const LOOK_MAX_MS = 10 * 60_000

const IssueRow = z.object({ id: z.string(), repo: z.string(), state: z.string() })
const ClaimRow = z.object({ issue_id: z.string(), repo: z.string(), lent: z.boolean() })
const CountRow = z.object({ project: z.string(), places: z.coerce.number().int() })
const OverrideRow = PlacesOverrideRow.extend({ project: z.string() })
const HeldRow = z.object({ project: z.string().nullable(), at: z.date() })

/** The time the looks at `held` speak for, of all the looks of the day. */
function hoursHeld(looks: readonly number[], held: ReadonlySet<number>, now: number): number {
  const ms = looks.reduce(
    (sum, at, i) => (held.has(at) ? sum + Math.min((looks[i + 1] ?? now) - at, LOOK_MAX_MS) : sum),
    0,
  )
  return Math.round(ms / 360_000) / 10
}

type Figure = 'places' | 'inUse' | 'lent' | 'stopped'
const total = (repos: readonly RepoPlaces[], key: Figure): number => repos.reduce((sum, repo) => sum + repo[key], 0)

/**
 * The places of every product (`GET /v1/places/repos`). In use are the agents at work, the Issues in `working` as the now
 * read counts them; a claim says which of them is lent, and which place a stopped agent keeps. A watched change holds
 * none. The work repos and the repos of no known project are one row without names. Read-only SQL.
 */
export async function readProductPlaces(sql: SQL, now: Date, productsFile: string): Promise<ProductPlacesModel> {
  const [rows, projects] = await Promise.all([readProductRows(sql, productsFile), loadProjects(sql)])
  const since = new Date(now.getTime() - DAY_MS)
  const facts = await boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const issues: unknown[] = await tx`SELECT id, repo, state FROM factory.issues WHERE state <> 'closed'`
    const claims: unknown[] = await tx`SELECT issue_id, repo, lent FROM factory.capacity_claims`
    const counts: unknown[] = await tx`SELECT project, places FROM factory.repo_places`
    const overrides: unknown[] =
      await tx`SELECT project, places, until, by FROM factory.queue_places WHERE until > ${now}`
    // one row without a project for every look, then one for each project a look found waiting for a place
    const looks: unknown[] = await tx`
      SELECT NULL AS project, at FROM factory.wait_samples WHERE at > ${since} AND at <= ${now} GROUP BY at
      UNION ALL
      SELECT project, at FROM factory.wait_samples
      WHERE at > ${since} AND at <= ${now} AND kind IN ('claim', 'lane') AND project <> ''
        AND (first_count > 0 OR any_count > 0)
      GROUP BY project, at
      ORDER BY at`
    return {
      issues: z.array(IssueRow).parse(issues),
      claims: z.array(ClaimRow).parse(claims),
      counts: z.array(CountRow).parse(counts),
      overrides: z.array(OverrideRow).parse(overrides),
      looks: z.array(HeldRow).parse(looks),
    }
  })

  const named = new Map(projects.filter((project) => !project.work).map((project) => [project.name, project]))
  /** The listed project a repo is one of; null: a work repo or an unknown one. */
  const listed = (repo: string): string | null => {
    const name = projectOf(projects, repo)?.name
    return name !== undefined && named.has(name) ? name : null
  }
  const issues = facts.issues.map((issue) => ({ ...issue, project: listed(issue.repo) }))
  const state = new Map(issues.map((issue) => [issue.id, issue.state]))
  const claims = facts.claims.map((claim) => ({
    project: listed(claim.repo),
    lent: claim.lent,
    state: state.get(claim.issue_id),
  }))
  const taken = (project: string | null) => {
    const own = claims.filter((claim) => claim.project === project)
    return {
      inUse: issues.filter((issue) => issue.project === project && issue.state === 'working').length,
      lent: own.filter((claim) => claim.lent && claim.state === 'working').length,
      stopped: own.filter((claim) => !claim.lent && claim.state === 'waiting').length,
    }
  }

  const all = facts.looks.filter((row) => row.project === null).map((row) => row.at.getTime())
  const held = new Map<string, Set<number>>()
  for (const { project, at } of facts.looks) {
    if (project === null) continue
    held.set(project, (held.get(project) ?? new Set()).add(at.getTime()))
  }

  const withWork = new Set(
    [...issues, ...claims]
      .map((row) => row.project)
      .concat(
        facts.overrides.map((row) => row.project),
        [...held.keys()],
      ),
  )
  const byProduct = Map.groupBy(
    [...named.values()].filter((project) => withWork.has(project.name)),
    (project) => rows.productOf(project.name),
  )
  const products: ProductPlaces[] = [...byProduct].map(([product, own]) => {
    const repos = own
      .map((project): RepoPlaces => {
        const override = facts.overrides.find((row) => row.project === project.name) ?? null
        const counted = facts.counts.find((row) => row.project === project.name)?.places
        return {
          repo: project.name,
          ...placesFigure(project.stored, counted, override),
          ...taken(project.name),
          until: override?.until.toISOString() ?? null,
          heldHours: hoursHeld(all, held.get(project.name) ?? new Set(), now.getTime()),
        }
      })
      .toSorted((a, b) => a.repo.localeCompare(b.repo))
    const together = new Set(own.flatMap((project) => [...(held.get(project.name) ?? [])]))
    return {
      product,
      places: total(repos, 'places'),
      inUse: total(repos, 'inUse'),
      lent: total(repos, 'lent'),
      stopped: total(repos, 'stopped'),
      heldHours: hoursHeld(all, together, now.getTime()),
      repos,
    }
  })
  products.sort((a, b) => b.inUse - a.inUse || (a.product ?? '').localeCompare(b.product ?? ''))
  const unnamed = taken(null)
  const unnamedHeld = new Set([...held].flatMap(([key, looks]) => (named.has(key) ? [] : [...looks])))
  const heldHours = hoursHeld(all, unnamedHeld, now.getTime())
  if (unnamed.inUse + unnamed.stopped > 0 || heldHours > 0)
    products.push({ product: null, places: null, ...unnamed, heldHours, repos: [] })

  return { at: now.toISOString(), inUse: products.reduce((sum, row) => sum + row.inUse, 0), products }
}
