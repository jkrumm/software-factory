import {
  type FaultsModel,
  type LibraryModel,
  type NowModel,
  type PlanRoadmapModel,
  PRODUCT_HOURS,
  PRODUCT_LIST,
  type ProductBoard,
  type ProductModel,
  type ProductsLiveModel,
  productSentence,
  type ProjectIndexModel,
  type RepoLive,
  type ShippedLine,
  stoppedOf,
  type ThreadListItemView,
  type WayModel,
  type YoursModel,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import { z } from 'zod'
import { dependencyOnly } from './dependency-only.ts'
import { productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'
import { readProductRows } from './product-rows.ts'
import { readProductsFile } from './roadmap.ts'
import type { KeptPicture } from './ship-shown.ts'
import { seenOf, shippedSince } from './ship-split.ts'
import { readShipped } from './shipped.ts'

/**
 * Every product's page, assembled from the reads each figure already has, so a product's figures are theirs: counts from
 * `/v1/now`, ships from the shipped read, plans from the plan roadmap. Read-only. A product of work repos alone is in none.
 */

const DAY_MS = 86_400_000
/** How far back a ship is looked for. */
const SHIPPED_DAYS = 31
const SEEN_BY_A_PERSON: ReadonlySet<ShippedLine['seenBy']> = new Set(['others', 'him', 'library'])

/** The answers of the other reads the board is made of, all of one moment. */
export interface BoardSources {
  factory: NowModel
  roadmap: PlanRoadmapModel
  faults: FaultsModel
  yours: YoursModel
  library: LibraryModel
  index: ProjectIndexModel
  live: ProductsLiveModel
  way: WayModel
  /** the chats that are on, as `/v1/threads` lists them; a chat's `product` is a product's key */
  chats: readonly Omit<ThreadListItemView, 'seat'>[]
}

export interface BoardOptions {
  now: Date
  /** the products file (`config/products.json`) */
  productsFile: string
  keptPicture?: KeptPicture | undefined
  /** the owner's time zone; default: the host's */
  zone?: string | undefined
}

const AgentEndRow = z.object({ repo: z.string(), at: z.date() })

/** When an agent last stopped working in each repo: the newest time an Issue of it left `working`. */
async function readAgentEnds(sql: SQL, since: Date): Promise<ReadonlyMap<string, Date>> {
  const rows: unknown[] = await sql`
    SELECT i.repo, max(e.at) AS at FROM factory.issue_events e JOIN factory.issues i ON i.id = e.issue_id
    WHERE e.result = 'applied' AND e.at >= ${since} AND e.from_state = 'working' AND e.to_state <> 'working'
    GROUP BY i.repo`
  return new Map(rows.map((raw) => AgentEndRow.parse(raw)).map((row) => [row.repo, row.at]))
}

/** The products a page is read for: the file's and every open project's own, each once by key. */
async function listProducts(sql: SQL, productsPath: string) {
  const [projects, file] = await Promise.all([loadProjects(sql), readProductsFile(productsPath)])
  const products = productsOf(file, { order: [], of: () => 'Other' }, projects)
  const listed = (file as { products?: { name?: unknown }[] } | null)?.products ?? []
  const names = [
    ...listed.flatMap((one) => (typeof one.name === 'string' ? [one.name] : [])),
    ...projects.filter((project) => !project.work).map((project) => products.productOf(project.name)),
  ]
  const byKey = new Map<string, { key: string; name: string; repos: string[] }>()
  for (const name of names) {
    const key = products.keyOf(name)
    if (byKey.has(key)) continue
    const all = products.reposOf(name)
    const repos = all.filter((repo) => !products.isWork(repo))
    if (all.length > 0 && repos.length === 0) continue
    byKey.set(key, { key, name, repos })
  }
  return [...byKey.values()].toSorted((a, b) => a.name.localeCompare(b.name))
}

const newestOf = (times: readonly Date[]): string | null =>
  times.length === 0 ? null : new Date(Math.max(...times.map((time) => time.getTime()))).toISOString()

/** A day as a sentence says it: today or yesterday, a weekday within a week, else the date. */
const dayWords = (now: Date, zone: string | undefined) => (at: string) => {
  const calendar = new Intl.DateTimeFormat('en-GB', { timeZone: zone, dateStyle: 'short' })
  const day = calendar.format(new Date(at))
  if (day === calendar.format(now)) return 'today'
  if (day === calendar.format(new Date(now.getTime() - DAY_MS))) return 'yesterday'
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    ...(now.getTime() - Date.parse(at) < 6 * DAY_MS ? { weekday: 'long' } : { day: 'numeric', month: 'short' }),
  }).format(new Date(at))
}

export async function readProductBoard(sql: SQL, sources: BoardSources, options: BoardOptions): Promise<ProductBoard> {
  const { now, productsFile } = options
  const { factory, roadmap, faults, yours, library, index, live, way, chats } = sources
  const since = new Date(now.getTime() - SHIPPED_DAYS * DAY_MS)
  const [products, rows, closed, agentEnds] = await Promise.all([
    listProducts(sql, productsFile),
    readProductRows(sql, productsFile),
    shippedSince(sql, since),
    readAgentEnds(sql, since),
  ])
  const weekFrom = now.getTime() - 7 * DAY_MS
  const week = new Map<string, number>()
  const month = new Set<string>()
  const seen = await seenOf(
    sql,
    closed.filter((issue) => issue.at.getTime() >= weekFrom).map((issue) => issue.id),
  )
  const seenWeek = new Map<string, number>()
  for (const issue of closed) {
    const name = rows.rowOf(issue.repo)
    if (!name) continue
    month.add(name)
    if (issue.at.getTime() < weekFrom) continue
    week.set(name, (week.get(name) ?? 0) + 1)
    const word = seen.get(issue.id)?.word
    if (word === 'others' || word === 'him') seenWeek.set(name, (seenWeek.get(name) ?? 0) + 1)
  }
  const buckets = factory.buckets.slice(-PRODUCT_HOURS)
  const at = now.toISOString()
  // the library puts a document under every plan it is current for
  const documentsOf = [
    ...new Map(library.current.flatMap((group) => group.documents).map((one) => [one.id, one])).values(),
  ]
  const day = dayWords(now, options.zone)

  const pages: ProductModel[] = []
  // one after another: a ship read a product, side by side, would hold the pool for as long as all of them
  for (const { key, name, repos } of products) {
    const shipped = month.has(name)
      ? await readShipped(sql, { now, from: since, product: name, productsFile, keptPicture: options.keptPicture })
      : null
    const seen = (shipped?.lines ?? []).filter((line) => SEEN_BY_A_PERSON.has(line.seenBy))
    // a fold is one version bump by its making; a dependency update stands there only when nothing else does
    const dependencies = await dependencyOnly(
      sql,
      seen.map((line) => ({ id: line.issue, title: line.title })),
    )
    const used = seen.filter((line) => !line.members && !dependencies.has(line.issue))
    const row = factory.products.find((one) => one.product === name)
    // a product with no project has no row: its figures are none where the part was read
    const figure = (value: number | null | undefined, part: 'work' | 'queue' | 'clock') =>
      row ? (value ?? null) : factory.parts[part].state === 'failed' ? null : 0
    const counts = {
      atWork: figure(row?.atWork, 'work'),
      proving: figure(row?.proving, 'work'),
      queued: figure(row?.queued, 'work'),
      canStart: figure(row?.canStart, 'queue'),
      cannotYet: figure(row?.cannotYet, 'queue'),
      shipped: figure(row?.shipped24h, 'clock'),
      shippedWeek: week.get(name) ?? 0,
      seenWeek: seenWeek.get(name) ?? 0,
    }
    const series = (values: readonly number[] | undefined) =>
      values ? values.slice(-PRODUCT_HOURS) : buckets.map(() => 0)
    const own = chats.filter((chat) => !chat.standing && chat.product === key && chat.state !== 'ended')
    const broken = faults.faults.filter(
      (fault) => fault.endedAt === null && fault.projects.some((repo) => repos.includes(repo)),
    )
    const matters = yours.matters.filter((matter) => matter.product === name)
    const fresh = documentsOf
      .flatMap((document) =>
        document.product === name && document.mark !== null ? [{ ...document, mark: document.mark }] : [],
      )
      .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at))
    const projects = index.projects.filter((project) => repos.includes(project.name))
    const open = roadmap.entries.filter((entry) => entry.product === name && entry.phase !== 'done')
    const unstarted = open.find((entry) => entry.built === 0 && entry.rows.inWork === 0 && entry.state !== 'paused')
    const next = unstarted ?? roadmap.later.find((entry) => entry.product === name)
    const stored = live.products.find((one) => one.product === name)?.repos ?? []
    const parts = repos.map((repo) => {
      const project = projects.find((one) => one.name === repo)
      const state: RepoLive = stored.find((one) => one.repo === repo) ?? {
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
      }
      return {
        repo,
        live: state,
        health: {
          findings: project?.hygiene.findings ?? 0,
          notRun: project?.hygiene.notRun ?? 0,
          incidents: project?.production.incidents ?? 0,
          regression: (project?.production.regressionAt ?? null) !== null,
        },
      }
    })
    const stopped = stoppedOf(repos, new Map(projects.map((project) => [project.name, project.queue] as const)))
    const limit = factory.limit
    pages.push({
      at,
      from: buckets[0]?.from ?? at,
      key,
      name,
      // laid over by the route at answer time: a kept board would answer the pin he just set as it was
      pinned: false,
      repos,
      sentence: productSentence(
        {
          broken: broken.length > 0,
          stopped,
          atWork: counts.atWork,
          queued: counts.queued,
          limit: typeof limit?.project === 'string' && repos.includes(limit.project) ? limit.words : null,
          own: row?.own?.words ?? null,
          mergeMinutes: way.products.find((one) => one.product === name)?.parts?.merge ?? null,
          lastShip: shipped?.newestAt ?? null,
        },
        day,
      ),
      broken: broken.length > 0,
      counts,
      hours: {
        shipped: series(row?.shippedPerBucket),
        atWork: series(row?.atWorkPerBucket),
        queued: series(row?.queuedPerBucket),
      },
      lastShippedAt: shipped?.newestAt ?? null,
      lastAgentEndedAt: newestOf(repos.flatMap((repo) => agentEnds.get(repo) ?? [])),
      lastsHours: row?.lastsHours ?? null,
      his: matters.length,
      chats: { open: own.length, new: own.filter((chat) => chat.new).length },
      newDocuments: fresh.length,
      faults: broken.length,
      findings: parts.reduce((sum, part) => sum + part.health.findings, 0),
      openPlans: open.length,
      nextPlan: next ? { plan: next.plan, name: next.name } : null,
      plans: open.map((entry) => ({
        plan: entry.plan,
        name: entry.name,
        built: entry.built,
        total: entry.buildTotal,
        standing: entry.now.sentence,
        end: entry.end,
        next: entry.next,
      })),
      cameOut: (used.length > 0 ? used : seen)
        .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at))
        .slice(0, PRODUCT_LIST)
        .map((line) => ({
          issue: line.issue,
          title: line.title,
          short: line.short,
          line: line.line,
          at: line.at,
          repo: line.project,
          picture: line.picture,
          look: line.look,
        })),
      chatList: own
        .toSorted((a, b) => Date.parse(b.since) - Date.parse(a.since))
        .slice(0, PRODUCT_LIST)
        .map((chat) => ({
          thread: chat.thread,
          title: chat.title,
          state: chat.state,
          sentence: chat.sentence,
          new: chat.new,
          since: chat.since,
        })),
      documents: fresh
        .slice(0, PRODUCT_LIST)
        .map((document) => ({ id: document.id, title: document.title, mark: document.mark, at: document.at })),
      faultList: broken.slice(0, PRODUCT_LIST).map((fault) => ({
        id: fault.id,
        what: fault.what,
        since: fault.since,
        issue: fault.onIt?.issue ?? null,
      })),
      matters: matters
        .slice(0, PRODUCT_LIST)
        .map((matter) => ({ id: matter.id, act: matter.act, minutes: matter.minutes })),
      parts,
    })
  }
  return { at, from: buckets[0]?.from ?? at, products: pages }
}
