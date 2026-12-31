import { createHash } from 'node:crypto'
import { PLAN_SHIPPED_OUTCOMES, type PlanNow, type PlanGraphNode, holdKindOf } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { Thread, ThreadMessage, ToldMarks } from '../domains/threads/thread.ts'
import { projectOf } from '../kernel/project-of.ts'
import type { QueueReasons } from './flow.ts'
import type { SlateOf } from './horizon.ts'
import { readNeeds } from './needs.ts'
import { readPlanGraph, readPlanGraphShared } from './plan-graph.ts'
import { readLeadPlaces, readPlanRoadmap } from './plan-roadmap.ts'
import { type Products, productOfStored, productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'
import type { SeatTable } from './seats.ts'
import { isUnstarted, readReadySince, stepHoldWords, waitsOf } from './step-waits.ts'
import { plain } from './words.ts'

/**
 * What the agent of a chat is told before its messages: where the plans it holds stand, what waits for the owner there,
 * the other chats and plans, the newest ships. `readThreadState` reads it outside a request (the sources are the roadmap's
 * field `now`, the plan graphs and the needs; no work repo is in it); the rest is pure and makes lines with stable keys,
 * so a later take prints what changed.
 */

const DAY_MS = 86_400_000
/** a dropped row is told for this long */
const DROPPED_DAYS = 14
/** the newest ships told, over all plans of the chat */
const SHIPS = 8
/** everything a take prints but the open messages */
export const PACKET_MAX = 14_000
/** what a take prints of the settled messages */
export const PACKET_MESSAGES = 10
/** the queued Issues a product's queue line names */
const QUEUE_FIRST = 5
/** the things gone named on a later take; more are counted */
const GONE_MAX = 30

const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)

export interface OpenRow {
  /** the plan row's key, else the Issue's number */
  key: string
  issue: number | null
  title: string
  /** what it waits for, or that it is in work or free to start */
  waits: string
  /** it waits on something else: its title is cut before any line is */
  blocked: boolean
}

export interface PlanFact {
  ref: string
  name: string
  now: PlanNow
  /** since when the chat holds it */
  held: Date
  open: OpenRow[]
  dropped: { key: string; title: string; at: Date }[]
}

export interface ThreadFacts {
  at: Date
  plans: PlanFact[]
  needs: {
    id: string
    kind: string
    issue: number | null
    repo: string | null
    title: string
    /** the whole words, for an ask no Issue raised */
    full: string | null
    since: string
    defaultAt: string | null
  }[]
  /** the other plans of the chat's products; `inWork` and `waiting` only for those being built */
  others: {
    ref: string
    name: string
    sentence: string
    inWork?: readonly { key: string; issue: number | null; title: string }[]
    waiting?: number
    free?: number
  }[]
  ships: { ref: string; key: string; issue: number | null; title: string; at: Date }[]
  /** the queue of each of the chat's products */
  queue?: QueueFact[]
  /** the repos of the chat's products by who can read them */
  repos?: { public: string[]; private: string[] }
}

export interface QueueFact {
  product: string
  places: number
  atWork: number
  queued: number
  /** the first in queue order, with what holds each */
  first: { issue: number; holds: string }[]
}

export interface ThreadStateInput {
  now: Date
  /** whether a product (by its name) is one of the chat's */
  inProducts: (product: string) => boolean
  held: readonly { ref: string; since: Date }[]
  /** the products file as parsed JSON */
  productsFile: unknown
  slate: SlateOf
  seatTable?: SeatTable | undefined
  /** why each queued Issue stays queued; null: unread */
  queue: QueueReasons | null
  /** the queued Issues in queue order; null: unread */
  order: readonly string[] | null
  /** whether a checkout is private, from what is known now; unread or undefined counts as public */
  isPrivate?: ((repo: string) => boolean | undefined) | undefined
}

const PlanRow = z.object({ id: z.string(), project: z.string(), name: z.string().nullable(), about: z.unknown() })
const CloseRow = z.object({ issue_id: z.string(), at: z.date() })
const ErrandText = z.object({ id: z.string(), summary: z.string(), detail: z.string().nullable() })

const about = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)
const nameOfKey = (node: Pick<PlanGraphNode, 'key' | 'issue' | 'id'>): string =>
  node.key ?? (node.issue === null ? node.id : `#${node.issue}`)

const QueuedRow = z.object({ id: z.string(), repo: z.string(), state: z.string() })

/** Which repos of the chat's products strangers read; a work project is in neither list. */
function reposOf(
  input: ThreadStateInput,
  projects: Awaited<ReturnType<typeof loadProjects>>,
  products: Products,
): NonNullable<ThreadFacts['repos']> {
  const mine = projects.filter((project) => !project.work && input.inProducts(products.productOf(project.name)))
  const [hidden, open] = [true, false].map((wanted) =>
    mine.filter((project) => (input.isPrivate?.(project.repo) === true) === wanted).map((project) => project.name),
  )
  return { public: open ?? [], private: hidden ?? [] }
}

/** One line's facts for each of the chat's products; a work project is in none. */
async function readQueues(
  sql: SQL,
  input: ThreadStateInput,
  projects: Awaited<ReturnType<typeof loadProjects>>,
  products: Products,
): Promise<QueueFact[]> {
  const mine = projects.filter((project) => !project.work && input.inProducts(products.productOf(project.name)))
  if (mine.length === 0) return []
  const [places, raw] = await Promise.all([
    readLeadPlaces(sql, mine, input.now),
    sql`SELECT id, repo, state FROM factory.issues
      WHERE state IN ('queued', 'settling', 'working') ORDER BY length(id), id` as Promise<unknown[]>,
  ])
  // an Issue of a `name~hash` project stores its path, so its project is resolved, never compared by name
  const issues = raw.map((row) => {
    const issue = QueuedRow.parse(row)
    return { ...issue, project: projectOf(projects, issue.repo)?.name }
  })
  const order = new Map((input.order ?? []).map((id, at) => [id, at] as const))
  const holds = (id: string): string => {
    if (input.queue === null) return 'reason unread'
    const kind = holdKindOf(input.queue.get(id))
    return kind === null ? 'next in line' : stepHoldWords(kind)
  }
  return [...Map.groupBy(mine, (project) => products.productOf(project.name))].map(([product, own]) => {
    const names = new Set<string | undefined>(own.map((project) => project.name))
    const here = issues.filter((issue) => names.has(issue.project))
    const queued = here
      .filter((issue) => issue.state !== 'working')
      .toSorted((a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size))
    return {
      product,
      places: own.reduce((sum, project) => sum + (places.get(project.name) ?? 0), 0),
      atWork: here.length - queued.length,
      queued: queued.length,
      first: queued
        .slice(0, QUEUE_FIRST)
        .map((issue) => ({ issue: Number(issue.id.replace('issue_', '')), holds: holds(issue.id) })),
    }
  })
}

export async function readThreadState(sql: SQL, input: ThreadStateInput): Promise<ThreadFacts> {
  const { now, productsFile, seatTable, inProducts, queue } = input
  const projects = await loadProjects(sql)
  const work = new Set(projects.filter((p) => p.work).map((p) => p.name))
  const open = new Set(projects.filter((p) => !p.work).map((p) => p.name))
  const products = productsOf(productsFile, { order: [], of: () => 'Other' }, projects)
  // a plan of a work project is in no packet, held or not
  const held = input.held.filter((one) => open.has(one.ref.split('/')[0] ?? ''))
  const heldRefs = new Set(held.map((one) => one.ref))

  const planRows: unknown[] = await sql`SELECT id, project, name, about FROM factory.plans`
  const plans = planRows.map((raw) => PlanRow.parse(raw)).filter((row) => open.has(row.project))
  const ofProducts = plans
    .filter((row) => inProducts(productOfStored(products, { about: about(row.about), project: row.project, open })))
    .map((row) => row.id)

  const graphOptions = {
    now,
    queue,
    productsFile,
    seatTable,
    groups: { order: [], of: () => 'Other' },
    redact: true,
  }
  // read beside the roadmap's own reads, which wait for it only where a graph is built
  const shared = readPlanGraphShared(sql, graphOptions)
  const [roadmap, graphs, needs] = await Promise.all([
    readPlanRoadmap(sql, {
      now,
      queue,
      productsFile,
      seatTable,
      slate: input.slate,
      only: new Set([...ofProducts, ...heldRefs]),
      shared,
    }),
    shared.then((read) =>
      Promise.all(held.map(({ ref }) => readPlanGraph(sql, { ...graphOptions, id: ref, shared: read }))),
    ),
    readNeeds(sql, now, { productsFile, seatTable }),
  ])

  const shown = (node: PlanGraphNode): boolean => !work.has(node.repo) && !products.isWork(node.repo)
  const closedIds = graphs.flatMap((graph) =>
    (graph?.nodes ?? []).flatMap((node) => (node.closed && node.id.startsWith('issue_') ? [node.id] : [])),
  )
  const closeRows: unknown[] =
    closedIds.length === 0
      ? []
      : await sql`
          SELECT issue_id, max(at) AS at FROM factory.issue_events
          WHERE result = 'applied' AND to_state = 'closed' AND issue_id IN ${sql(closedIds)} GROUP BY issue_id`
  const closedAt = new Map(closeRows.map((raw) => CloseRow.parse(raw)).map((row) => [row.issue_id, row.at] as const))

  const planned = [...roadmap.entries, ...roadmap.recent, ...roadmap.later]
  const others = [...roadmap.entries, ...roadmap.later].filter(
    (plan) => !heldRefs.has(plan.plan) && inProducts(plan.product),
  )
  // a status question is answered from these: without their rows the agent read every plan and Issue itself
  const otherRows = new Map(
    await shared.then((read) =>
      Promise.all(
        others
          .filter((plan) => plan.now.state === 'building' || plan.now.state === 'waiting')
          .map(async (plan) => {
            const graph = await readPlanGraph(sql, { ...graphOptions, id: plan.plan, shared: read })
            return [plan.plan, (graph?.nodes ?? []).filter((node) => shown(node) && !node.closed)] as const
          }),
      ),
    ),
  )
  // one reading for every step a queue reason may name, the held plans' and the others'
  const unstarted = [...graphs.flatMap((graph) => graph?.nodes ?? []), ...[...otherRows.values()].flat()].filter(
    (node) => isUnstarted(node),
  )
  const [since, queues] = await Promise.all([
    readReadySince(sql, [...new Set(unstarted.map((node) => node.id))]),
    readQueues(sql, input, projects, products),
  ])
  const facts: PlanFact[] = []
  const ships: ThreadFacts['ships'] = []
  for (const [index, one] of held.entries()) {
    const nodes = (graphs[index]?.nodes ?? []).filter(shown)
    const listed = planned.find((plan) => plan.plan === one.ref)
    const stored = plans.find((plan) => plan.id === one.ref)
    for (const node of nodes) {
      const at = closedAt.get(node.id)
      if (at && SHIPPED.has(node.outcome ?? ''))
        ships.push({ ref: one.ref, key: nameOfKey(node), issue: node.issue, title: node.title, at })
    }
    facts.push({
      ref: one.ref,
      name: listed?.name ?? stored?.name ?? one.ref,
      held: one.since,
      now: listed?.now ?? { state: 'over', holder: null, since: null, until: null, sentence: 'No row is open.' },
      open: nodes
        .filter((node) => !node.closed)
        .map((node) => {
          const { waits, blocked } = waitsOf(node, queue, since)
          return { key: nameOfKey(node), issue: node.issue, title: node.title, waits, blocked }
        }),
      dropped: nodes.flatMap((node) => {
        const at = closedAt.get(node.id)
        return at && !SHIPPED.has(node.outcome ?? '') && now.getTime() - at.getTime() <= DROPPED_DAYS * DAY_MS
          ? [{ key: nameOfKey(node), title: node.title, at }]
          : []
      }),
    })
  }

  // a request no Issue raised names no repo of its own, so the needs count it as possibly a work repo's: here the repo or plan
  // its asker named decides, and one that names neither is in no product
  const asked = needs.items.filter(
    (item) =>
      (!item.work || item.repo === null) &&
      !item.productWork &&
      ((item.plan !== null && heldRefs.has(item.plan)) || (item.product !== null && inProducts(item.product))),
  )
  const loose = asked.filter((item) => item.kind === 'errand' && item.issue === null).map((item) => item.id)
  const textRows: unknown[] =
    loose.length === 0 ? [] : await sql`SELECT id, summary, detail FROM factory.errands WHERE id IN ${sql(loose)}`
  const texts = new Map(textRows.map((raw) => ErrandText.parse(raw)).map((row) => [row.id, row] as const))

  return {
    at: now,
    plans: facts,
    needs: asked.map((item) => {
      const text = texts.get(item.id)
      return {
        id: item.id,
        kind: item.kind,
        issue: item.issue === null ? null : Number(item.issue.replace('issue_', '')),
        repo: item.repo,
        title: item.title,
        full: text ? [text.summary, text.detail].filter(Boolean).join('\n') : null,
        since: item.since,
        defaultAt: item.defaultAt,
      }
    }),
    others: others.map((plan) => {
      const open = (otherRows.get(plan.plan) ?? []).map((node) => ({ node, ...waitsOf(node, queue, since) }))
      return {
        ref: plan.plan,
        name: plan.name,
        sentence: plan.now.sentence,
        inWork: open
          .filter((row) => row.waits === 'in work')
          .map(({ node }) => ({ key: nameOfKey(node), issue: node.issue, title: node.title })),
        waiting: open.filter((row) => row.blocked).length,
        free: open.filter((row) => row.free).length,
      }
    }),
    ships: ships.toSorted((a, b) => b.at.getTime() - a.at.getTime()).slice(0, SHIPS),
    queue: queues,
    repos: reposOf(input, projects, products),
  }
}

// -- the lines -------------------------------------------------------------------------------------------------------

export type PacketSection = 'repos' | 'plans' | 'queue' | 'needs' | 'chats' | 'others' | 'ships' | 'messages' | 'files'

const HEADINGS: Readonly<Record<PacketSection, string>> = {
  repos: 'The repos of these products',
  plans: 'The plans of this chat',
  queue: 'The queue of these products',
  needs: 'Waiting for him, in these plans and products',
  chats: 'The other open chats',
  others: 'The other plans of these products',
  ships: 'Newest ships of these plans',
  messages: 'The last messages, all settled',
  files: 'Your drafts',
}

export interface PacketLine {
  /** what the line is about, stable from one reading to the next */
  key: string
  section: PacketSection
  text: string
  /** a shorter form, taken when the page is too long (a blocked row without its title) */
  short?: string
  /** a row in work under another plan: the first to go when the page is too long */
  ofOther?: true
}

const day = (at: Date | string): string => new Date(at).toISOString().slice(0, 10)
const minute = (at: Date | string): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')
/** a text of many lines, held under its first: no line of it can pass as a line of the page */
const held = (text: string): string => text.trim().replaceAll('\n', '\n    ')

const AUTHOR: Readonly<Record<ThreadMessage['author'], string>> = {
  owner: 'the owner',
  host: 'sent on the host, not his word',
  factory: 'the factory',
  probe: 'a probe, a fixed text of the factory',
  thread: 'the agent',
}

function planLines(plan: PlanFact): PacketLine[] {
  const { now } = plan
  const facts = [
    now.state,
    ...(now.holder === null ? [] : [`held up by ${now.holder}`]),
    ...(now.since === null ? [] : [`since ${day(now.since)}`]),
    ...(now.until === null ? [] : [`until ${day(now.until)}`]),
    `yours since ${day(plan.held)}`,
  ]
  return [
    {
      key: `plan:${plan.ref}`,
      section: 'plans',
      text: `- ${plan.ref} "${plan.name}": ${facts.join(', ')}. ${now.sentence}`,
    },
    ...plan.open.map((row): PacketLine => {
      const head = `  - ${row.key}${row.issue === null || row.key === `#${row.issue}` ? '' : ` #${row.issue}`}: ${row.waits}`
      return {
        key: `row:${plan.ref}:${row.key}`,
        section: 'plans',
        text: `${head} · ${row.title}`,
        ...(row.blocked ? { short: head } : {}),
      }
    }),
    ...plan.dropped.map((row): PacketLine => ({
      key: `dropped:${plan.ref}:${row.key}`,
      section: 'plans',
      text: `  - dropped ${day(row.at)}: ${row.key} · ${row.title}`,
    })),
  ]
}

/** The page's lines in their order, the notes aside (they are printed whole above them). */
export function packetLines(input: {
  facts: ThreadFacts | null
  chats: readonly Pick<Thread, 'thread' | 'title' | 'products'>[]
  settled: readonly Pick<ThreadMessage, 'n' | 'author' | 'storedAt' | 'text'>[]
  /** null: the folder could not be read */
  files: readonly string[] | null
}): PacketLine[] {
  const { facts, chats, settled, files } = input
  const lines: PacketLine[] = []
  const repos = facts?.repos
  if (repos && repos.public.length + repos.private.length > 0) {
    const hidden = repos.private.length > 0 ? ` Private: ${repos.private.join(', ')}.` : ''
    lines.push({
      key: 'repos:products',
      section: 'repos',
      text: `- Public repos here: ${repos.public.join(', ') || 'none'}.${hidden}`,
    })
  }
  lines.push(...(facts?.plans ?? []).flatMap(planLines))
  for (const queue of facts?.queue ?? []) {
    const first = queue.first.map((one) => `#${one.issue} ${one.holds}`).join('; ')
    lines.push({
      key: `queue:${queue.product}`,
      section: 'queue',
      text: `- ${queue.product}: ${queue.places} places in force, ${queue.atWork} agents at work, ${queue.queued} queued${first ? `. First: ${first}` : ''}`,
    })
  }
  for (const need of facts?.needs ?? []) {
    const ends = need.defaultAt === null ? '' : `, decides itself ${day(need.defaultAt)}`
    const issue = need.issue === null ? '' : ` #${need.issue}`
    const words = need.full === null ? need.title : held(need.full)
    lines.push({
      key: `need:${need.id}`,
      section: 'needs',
      text: `- ${need.kind}${issue}${need.repo === null ? '' : ` (${need.repo})`}, since ${day(need.since)}${ends}: ${words}`,
    })
  }
  for (const chat of chats) {
    lines.push({
      key: `chat:${chat.thread}`,
      section: 'chats',
      text: `- chat ${chat.thread} "${plain(chat.title, 80)}" (${chat.products.join(', ') || 'no product'})`,
    })
  }
  for (const other of facts?.others ?? []) {
    const counts = [
      ...(other.waiting ? [`${other.waiting} steps wait`] : []),
      ...(other.free ? [`${other.free} free to start`] : []),
    ]
    lines.push({
      key: `other:${other.ref}`,
      section: 'others',
      text: `- ${other.ref} "${other.name}": ${other.sentence}${counts.length > 0 ? ` (${counts.join(', ')})` : ''}`,
    })
    for (const row of other.inWork ?? []) {
      const issue = row.issue === null || row.key === `#${row.issue}` ? '' : ` #${row.issue}`
      lines.push({
        key: `other:${other.ref}:${row.key}`,
        section: 'others',
        text: `  - ${row.key}${issue}: in work · ${row.title}`,
        ofOther: true,
      })
    }
  }
  for (const ship of facts?.ships ?? []) {
    lines.push({
      key: `ship:${ship.ref}:${ship.key}`,
      section: 'ships',
      text: `- ${day(ship.at)} ${ship.ref} ${ship.key}${ship.issue === null || ship.key === `#${ship.issue}` ? '' : ` #${ship.issue}`}: ${ship.title}`,
    })
  }
  for (const message of settled) {
    lines.push({
      key: `msg:${message.n}`,
      section: 'messages',
      text: `- #${message.n}, ${minute(message.storedAt)}, ${AUTHOR[message.author]}: ${held(message.text)}`,
    })
  }
  if (files === null)
    lines.push({ key: 'files', section: 'files', text: '- FACTORY_THREAD_DIR could not be read: list it yourself' })
  else if (files.length > 0)
    lines.push({ key: 'files', section: 'files', text: `- in FACTORY_THREAD_DIR: ${files.join(', ')}` })
  return lines
}

const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16)

/** What a session is held to have been told, after a take that printed `lines`. */
export const marksOf = (lines: readonly PacketLine[]): ToldMarks =>
  Object.fromEntries(lines.map((line) => [line.key, { hash: hashOf(line.text), label: line.key }]))

/** The keys a reading of the state speaks for: without one, what was told of them stands. */
const STATE_KEYS = /^(?:repos|plan|row|dropped|need|other|ship|queue):/

/** The lines that are new or changed, those gone, and what the session holds after them. */
export function changesOf(
  lines: readonly PacketLine[],
  told: ToldMarks,
  stateRead: boolean,
): { changed: PacketLine[]; gone: string[]; marks: ToldMarks } {
  const marks = marksOf(lines)
  const kept = Object.fromEntries(Object.entries(told).filter(([key]) => !stateRead && STATE_KEYS.test(key)))
  return {
    changed: lines.filter((line) => told[line.key]?.hash !== marks[line.key]?.hash),
    // a message leaves the last ten by newer ones coming, which says nothing
    gone: Object.keys(told).filter((key) => !(key in marks) && !(key in kept) && !key.startsWith('msg:')),
    marks: { ...marks, ...kept },
  }
}

const count = (text: string): number => Array.from(text).length

/**
 * The page as text, at most `PACKET_MAX` characters: `head` and `notes` are never cut. Too long, it loses other plans first,
 * then the titles of blocked rows, then the oldest messages, then whole lines from the end; a last line says what went.
 */
export function renderPacket(input: {
  head: readonly string[]
  notes: string | null
  lines: readonly PacketLine[]
  gone?: readonly string[]
  max?: number
}): string {
  const { head, notes, gone = [], max = PACKET_MAX } = input
  const lines: (PacketLine | null)[] = [...input.lines]
  const left = { otherRows: 0, others: 0, titles: 0, messages: 0, more: 0 }

  const render = (): string => {
    const out = [...head, ...(notes === null ? [] : ['', notes])]
    let section: PacketSection | null = null
    for (const line of lines) {
      if (line === null) continue
      if (line.section !== section) {
        section = line.section
        out.push('', `${HEADINGS[section]}:`)
      }
      out.push(line.text)
    }
    const named = gone.slice(0, GONE_MAX).map((key) => `- gone: ${key.replace(/^(\w+):/, '$1 ')}`)
    if (gone.length > GONE_MAX) named.push(`- gone: ${gone.length - GONE_MAX} more`)
    if (named.length > 0) out.push('', ...named)
    const cut = [
      ...(left.otherRows ? [`${left.otherRows} rows in work of other plans (factory plan show <project>)`] : []),
      ...(left.others ? [`${left.others} other plans (factory plan list)`] : []),
      ...(left.titles ? [`the titles of ${left.titles} blocked rows`] : []),
      ...(left.messages ? [`the ${left.messages} oldest messages (factory thread show)`] : []),
      ...(left.more ? [`${left.more} more lines (factory plan show <project>, factory read needs)`] : []),
    ]
    if (cut.length > 0) out.push('', `Left out for length: ${cut.join('; ')}.`)
    return out.join('\n')
  }

  let text = render()
  /** takes one step over the lines at `order` until the page fits */
  const step = (order: readonly number[], take: (at: number) => void) => {
    for (const at of order) {
      if (count(text) <= max) return
      take(at)
      text = render()
    }
  }
  const at = (pick: (line: PacketLine) => boolean): number[] =>
    lines.flatMap((line, index) => (line && pick(line) ? [index] : []))

  step(at((line) => line.ofOther === true).reverse(), (index) => {
    lines[index] = null
    left.otherRows++
  })
  step(at((line) => line.section === 'others' && !line.ofOther).reverse(), (index) => {
    lines[index] = null
    left.others++
  })
  step(at((line) => line.short !== undefined).reverse(), (index) => {
    const line = lines[index]
    if (line?.short === undefined) return
    lines[index] = { ...line, text: line.short }
    left.titles++
  })
  step(
    at((line) => line.section === 'messages'),
    (index) => {
      lines[index] = null
      left.messages++
    },
  )
  step(at(() => true).reverse(), (index) => {
    lines[index] = null
    left.more++
  })
  return text
}
