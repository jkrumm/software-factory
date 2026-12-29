/**
 * What `GET /v1/find` answers beside the chats (`app/threads.ts` finds those): changes, products, plans, documents and
 * agents at work whose words start with every word asked for. Read-only SQL, one transaction.
 */
import { FIND_PER_KIND, type FindHit } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { findWords, passageOf } from '../kernel/find-words.ts'
import { boundedRead } from './bounded.ts'
import { productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'
import { changeTitle } from './plain.ts'
import { leadKeyOf } from './sessions.ts'
import { shortOf, storedPlanName } from './short-name.ts'

const TIMEOUT_MS = 2_000

/** A change's number alone, with or without `issue_`, names that change. */
const CHANGE_REF = /^(?:issue_|#)?(\d{1,9})$/
const DOCUMENT_REF = /^artifact_[A-Za-z0-9-]+$/

const date = z.coerce.date()
const ChangeRow = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.string(),
  outcome: z.string().nullable(),
  title: z.string(),
  name: z.string().nullable(),
  at: date.nullable(),
  result: z.string().nullable(),
  in_title: z.boolean(),
})
const DocumentRow = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.string(),
  repo: z.string().nullable(),
  at: date,
  tier: z.coerce.number().int(),
  comment: z.string().nullable(),
  quote: z.string().nullable(),
  path: z.string().nullable(),
  body: z.string().nullable(),
})
const PlanRow = z.object({
  id: z.string(),
  project: z.string(),
  name: z.string().nullable(),
  title: z.string().nullable(),
  outcome: z.string().nullable(),
  open: z.boolean(),
  at: date,
})
const CountRow = z.object({ repo: z.string(), open: z.coerce.number().int() })
const AgentRow = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.string(),
  attempt: z.coerce.number().int(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  at: date.nullable(),
})

/** Whether every word starts a word of `text`; words are letters and digits only. */
function holdsWords(text: string, words: readonly string[]): boolean {
  return words.every((word) => new RegExp(`(?<![\\p{L}\\p{N}])${word}`, 'iu').test(text))
}

const numberOf = (id: string): string => id.slice('issue_'.length)

/** A change's state in the words the screens use (`scripts/vocabulary.ts`): the stored state words stay off them. */
const STATE_SAID: Record<string, string> = {
  settling: 'not started',
  queued: 'not started',
  working: 'in work',
  waiting: 'set aside',
  watching: 'checking',
}
const CLOSED_SAID: Record<string, string> = { done: 'shipped' }
const changeState = (state: string, outcome: string | null): string =>
  state === 'closed' ? (CLOSED_SAID[outcome ?? ''] ?? outcome ?? 'closed') : (STATE_SAID[state] ?? state)

/** The words his comment hangs on, to open its document there; a comment on the whole or on a picture has none. */
const quoteOf = ({ tier, quote, path }: { tier: number; quote: string | null; path: string | null }): string | null =>
  tier !== 2 || !quote || path === 'global' || /^Image \d+($|:| ·)/.test(quote) ? null : quote.slice(0, 500)

/** The title that begins with the first word goes before one that only holds it. */
const leads = (title: string, words: readonly string[]): boolean =>
  title.toLowerCase().startsWith(words[0]?.toLowerCase() ?? '')

export interface FindFacts {
  /** `config/products.json` as read (`readProductsFile`) */
  productsFile: unknown
}

export async function readFind(sql: SQL, query: string, facts: FindFacts): Promise<FindHit[]> {
  const asked = query.trim()
  const words = findWords(asked)
  if (words.length === 0) return []
  const changeRef = CHANGE_REF.exec(asked)?.[1]
  const documentRef = DOCUMENT_REF.test(asked) ? asked : null
  const tsquery = words.map((word) => `${word}:*`).join(' & ')

  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    // as for the chats (`thread-store.ts`): the planner's estimate passes the JIT threshold and compiling takes seconds
    await tx`SET LOCAL jit = off`
    const projects = await loadProjects(tx)
    const products = productsOf(
      facts.productsFile,
      { of: () => '', order: [] },
      projects.map((p) => ({ name: p.name, repo: p.repo, work: p.work })),
    )
    const productOf = (repo: string | null): string | null => (repo === null ? null : products.productOf(repo))

    const changeRows: unknown[] = await tx`
      WITH asked AS (SELECT to_tsquery('simple', ${tsquery}::text) AS q),
      found AS (
        SELECT i.id FROM factory.issues i, asked WHERE factory.find_words(i.title) @@ asked.q
        UNION
        SELECT e.issue_id FROM factory.issue_events e, asked
        WHERE e.kind = 'shipped' AND e.result = 'applied' AND factory.find_words(e.payload->>'result') @@ asked.q
        UNION
        SELECT i.id FROM factory.issues i WHERE i.id = ${changeRef === undefined ? null : `issue_${changeRef}`}::text)
      SELECT i.id, i.repo, i.state, i.outcome, COALESCE(i.title, '') AS title, i.name,
        COALESCE(i.closed_at, i.updated_at, i.filed_at) AS at,
        (SELECT e.payload->>'result' FROM factory.issue_events e
          WHERE e.issue_id = i.id AND e.kind = 'shipped' AND e.result = 'applied' AND e.payload->>'result' <> ''
          ORDER BY e.version DESC LIMIT 1) AS result,
        (factory.find_words(i.title) @@ asked.q OR i.id = ${changeRef === undefined ? null : `issue_${changeRef}`}::text)
          IS TRUE AS in_title
      FROM found f JOIN factory.issues i ON i.id = f.id CROSS JOIN asked
      ORDER BY (i.id = ${changeRef === undefined ? null : `issue_${changeRef}`}::text) DESC NULLS LAST,
        in_title DESC, (i.state = 'closed'), at DESC NULLS LAST, i.id DESC
      LIMIT ${FIND_PER_KIND}`
    const changes = changeRows
      .map((raw) => ChangeRow.parse(raw))
      .map((row): FindHit => ({
        kind: 'change',
        ref: numberOf(row.id),
        title: changeTitle(row.title),
        short: shortOf(row.name, row.title, row.repo),
        state: changeState(row.state, row.outcome),
        at: row.at?.toISOString() ?? null,
        product: productOf(row.repo),
        where: row.in_title ? 'title' : 'result',
        passage: row.in_title || row.result === null ? '' : passageOf(row.result, words),
        message: null,
        quote: null,
      }))

    const documentRows: unknown[] = await tx`
      WITH asked AS (SELECT to_tsquery('simple', ${tsquery}::text) AS q),
      hits AS (
        SELECT t.artifact_id AS id, CASE WHEN ts_filter(t.tsv, '{a}') @@ asked.q THEN 0 ELSE 1 END AS tier,
          NULL::text AS comment, NULL::text AS quote, NULL::text AS path
        FROM factory.artifact_texts t, asked WHERE t.tsv @@ asked.q
        UNION ALL
        SELECT n.artifact_id, 2, n.comment, n.quote, n.path FROM factory.annotations n, asked
        WHERE n.author IS DISTINCT FROM 'lead' AND factory.find_words(n.comment) @@ asked.q
        UNION ALL
        SELECT a.id, 0, NULL, NULL, NULL FROM factory.artifacts a WHERE a.id = ${documentRef}::text),
      best AS (SELECT DISTINCT ON (id) * FROM hits ORDER BY id, tier),
      top AS (
        SELECT a.id, a.title, a.kind, COALESCE(a.repo, (SELECT i.repo FROM factory.issues i WHERE i.id = a.issue_id)) AS repo,
          a.created_at AS at, b.tier, b.comment, b.quote, b.path
        FROM best b JOIN factory.artifacts a ON a.id = b.id
        LEFT JOIN factory.artifact_seen s ON s.subject_id = a.id
        WHERE a.retired_at IS NULL
        ORDER BY (a.id = ${documentRef}::text) DESC NULLS LAST, b.tier, (s.opened_at IS NULL), a.created_at DESC, a.id DESC
        LIMIT ${FIND_PER_KIND})
      SELECT top.*, CASE WHEN top.tier = 1 THEN t.body END AS body
      FROM top LEFT JOIN factory.artifact_texts t ON t.artifact_id = top.id`
    const documents = documentRows
      .map((raw) => DocumentRow.parse(raw))
      .map((row): FindHit => ({
        kind: 'document',
        ref: row.id,
        title: row.title,
        state: row.kind,
        at: row.at.toISOString(),
        product: productOf(row.repo),
        where: row.tier === 0 ? 'title' : row.tier === 1 ? 'text' : 'comment',
        passage: row.tier === 0 ? '' : passageOf((row.tier === 1 ? row.body : row.comment) ?? '', words),
        message: null,
        quote: quoteOf(row),
      }))

    const planRows: unknown[] = await tx`
      SELECT p.id, p.project, p.name, p.title, p.outcome,
        EXISTS (SELECT 1 FROM factory.plan_rows r WHERE r.project = p.project AND r.plan = p.plan AND r.open) AS open,
        p.synced_at AS at
      FROM factory.plans p`
    const plans = planRows
      .map((raw) => PlanRow.parse(raw))
      .filter((row) => !products.isWork(row.project))
      .flatMap((row) => {
        const name = storedPlanName(row.id, row)
        const slug = row.id.slice(row.id.indexOf('/') + 1)
        const inTitle = holdsWords(`${name} ${slug}`, words)
        const text = [row.title, row.outcome].filter(Boolean).join(' · ')
        return inTitle || holdsWords(`${name} ${slug} ${text}`, words) ? [{ row, name, inTitle, text }] : []
      })
      .toSorted(
        (a, b) =>
          Number(b.inTitle) - Number(a.inTitle) ||
          Number(b.row.open) - Number(a.row.open) ||
          b.row.at.getTime() - a.row.at.getTime(),
      )
      .slice(0, FIND_PER_KIND)
      .map(({ row, name, inTitle, text }): FindHit => ({
        kind: 'plan',
        ref: row.id,
        title: name,
        state: row.open ? 'open' : 'done',
        at: row.at.toISOString(),
        product: productOf(row.project),
        where: inTitle ? 'title' : 'text',
        passage: inTitle ? '' : passageOf(text, words),
        message: null,
        quote: null,
      }))

    const openRows: unknown[] = await tx`
      SELECT repo, count(*)::int AS open FROM factory.issues WHERE state <> 'closed' GROUP BY repo`
    const open = new Map(openRows.map((raw) => CountRow.parse(raw)).map((row) => [row.repo, row.open]))
    const names = new Set(projects.filter((p) => !p.work).map((p) => products.productOf(p.name)))
    const productHits = [...names]
      .filter((name) => holdsWords(name, words))
      .toSorted((a, b) => Number(leads(b, words)) - Number(leads(a, words)) || a.localeCompare(b))
      .slice(0, FIND_PER_KIND)
      .map((name): FindHit => ({
        kind: 'product',
        ref: name,
        title: name,
        state: `${products.reposOf(name).reduce((sum, repo) => sum + (open.get(repo) ?? 0), 0)} open`,
        at: null,
        product: name,
        where: 'title',
        passage: '',
        message: null,
        quote: null,
      }))

    const agentRows: unknown[] = await tx`
      SELECT id, repo, state, attempt, title, name, updated_at AS at FROM factory.issues
      WHERE state = 'working' AND attempt IS NOT NULL ORDER BY updated_at DESC NULLS LAST`
    const agents = agentRows
      .map((raw) => AgentRow.parse(raw))
      .map((row) => ({ row, agent: leadKeyOf(row.id, row.attempt), title: changeTitle(row.title ?? '') }))
      .filter(({ agent, title }) => holdsWords(`${title} ${agent}`, words))
      .slice(0, FIND_PER_KIND)
      .map(({ row, agent, title }): FindHit => ({
        kind: 'agent',
        ref: agent,
        title,
        short: shortOf(row.name, row.title ?? '', row.repo),
        state: changeState(row.state, null),
        at: row.at?.toISOString() ?? null,
        product: productOf(row.repo),
        where: 'title',
        passage: '',
        message: null,
        quote: null,
      }))

    return [...changes, ...productHits, ...plans, ...documents, ...agents]
  })
}
