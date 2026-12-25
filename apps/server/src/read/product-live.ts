import { ProductsLiveModel, type RepoLive } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { plain } from './words.ts'
import { REDACTED_TITLE } from './work.ts'
import { productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'

const Row = z.object({
  repo: z.string(),
  ref: z.string().nullable(),
  commit: z.string().nullable(),
  issue_id: z.string().nullable(),
  title: z.string().nullable(),
  issue_repo: z.string().nullable(),
  since: z.date().nullable(),
  behind: z.number().int().nullable(),
  bumps: z.number().int().nullable(),
  checked_at: z.date(),
  problem: z.string().nullable(),
})

const notChecked = (repo: string): RepoLive => ({
  repo,
  known: false,
  ref: null,
  commit: null,
  change: null,
  since: null,
  behind: null,
  bumps: null,
  checkedAt: null,
  problem: 'not checked yet',
})

/**
 * Per product, what the product-live loop stored of each of its repos. A work repo is left out, as on the board. Products in
 * the file's order, then every repo no product lists.
 */
export async function readProductsLive(sql: SQL, productsFile: unknown): Promise<ProductsLiveModel> {
  const projects = await loadProjects(sql)
  const products = productsOf(productsFile, { order: [], of: () => 'Other' }, projects)
  const open = projects.filter((p) => !products.isWork(p.name))
  const rows: unknown[] = await sql`
    SELECT l.repo, l.ref, l.commit, l.issue_id, l.since, l.behind, l.bumps, l.checked_at, l.problem,
      (SELECT e.payload->>'title' FROM factory.issue_events e
        WHERE e.issue_id = l.issue_id AND e.kind = 'filed' LIMIT 1) AS title,
      (SELECT i.repo FROM factory.issues i WHERE i.id = l.issue_id) AS issue_repo
    FROM factory.product_live l`
  const stored = new Map(
    rows.map((raw) => {
      const row = Row.parse(raw)
      const live: RepoLive = {
        repo: row.repo,
        known: row.behind !== null,
        ref: row.ref,
        commit: row.commit,
        // an Issue of a work repo can ship into an open one: its words stay private
        change:
          row.issue_id === null
            ? null
            : {
                issue: row.issue_id,
                title: products.isWork(row.issue_repo ?? '') ? REDACTED_TITLE : plain(row.title ?? '', 120),
              },
        since: row.since?.toISOString() ?? null,
        behind: row.behind,
        bumps: row.bumps,
        checkedAt: row.checked_at.toISOString(),
        problem: row.problem,
      }
      return [row.repo, live] as const
    }),
  )
  const listed = z.object({ products: z.array(z.object({ name: z.string() })) }).safeParse(productsFile)
  const names = new Set([
    ...(listed.success ? listed.data.products.map((p) => p.name) : []),
    ...open.map((p) => products.productOf(p.name)),
  ])
  const openNames = new Set(open.map((p) => p.name))
  return ProductsLiveModel.parse({
    products: [...names].flatMap((product) => {
      const repos = products
        .reposOf(product)
        .filter((repo) => openNames.has(repo))
        .map((repo) => stored.get(repo) ?? notChecked(repo))
      return repos.length === 0 ? [] : [{ product, repos }]
    }),
  })
}
