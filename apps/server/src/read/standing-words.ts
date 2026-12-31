import type { SQL } from 'bun'
import * as z from 'zod'
import { DECISION_CLASSES, type DecisionClass } from '@software-factory/contract'
import { liftOf } from './do-this.ts'
import { plain } from './words.ts'
import { productsOf, type Products } from './products.ts'
import type { ScopedSetting } from './set-by-you.ts'
import { projectOf } from '../kernel/project-of.ts'
import { repoNameOf } from '../kernel/repo-name.ts'
import { isWorkRepo, type OpenProject } from './work.ts'
import { loadProjects } from './project-page.ts'

/**
 * The owner's standing words as screens say them (`docs/language.md`, Standing word): what each covers, and what a
 * Decision's answer "from now on" would cover. A work project takes none.
 */

const TOPIC: Record<DecisionClass, string> = {
  spend: 'spend',
  direction: 'direction',
  irreversible: 'what cannot be undone',
  people: 'other people',
  security: 'security',
}

async function productsAndProjects(sql: SQL, productsFile: unknown) {
  const projects = (await loadProjects(sql)).map((p) => ({ name: p.name, repo: p.repo, work: p.work }))
  return { projects, products: productsOf(productsFile, { order: [], of: () => 'Other' }, projects) }
}

/** The product's name where the project is all of it; a product of several repos would claim more than the word holds. */
const nameOf = (products: Products, project: string): string => {
  const product = products.productOf(project)
  return products.reposOf(product).length > 1 ? project : product
}

const answerCovers = (decisionClass: DecisionClass, name: string): string =>
  `Questions about ${TOPIC[decisionClass]} in ${name}`

const CoversRow = z.object({ id: z.string(), repo: z.string(), class: z.string().nullable() })

/** By Decision id, what an answer "from now on" would cover; a Decision that takes no word is absent. */
export async function readCovers(
  sql: SQL,
  ids: readonly string[],
  productsFile: unknown,
  open: readonly OpenProject[],
): Promise<ReadonlyMap<string, string>> {
  if (ids.length === 0) return new Map()
  const rows: unknown[] = await sql`SELECT id, repo, class FROM factory.decisions WHERE id IN ${sql(ids)}`
  const { projects, products } = await productsAndProjects(sql, productsFile)
  return new Map(
    rows.flatMap((raw): [string, string][] => {
      const row = CoversRow.parse(raw)
      const decisionClass = DECISION_CLASSES.find((name) => name === row.class)
      if (!decisionClass || isWorkRepo(row.repo, open)) return []
      const project = projectOf(projects, row.repo)?.name ?? repoNameOf(row.repo)
      return [[row.id, answerCovers(decisionClass, nameOf(products, project))]]
    }),
  )
}

const MATTER_MAX = 72

/** The Errand's matter in one short line: its first sentence, cut at a word. A comma or colon may stand before the matter. */
function matterOf(question: string): string {
  const sentence = question.replace(/^[A-Z][a-z]+ act:\s*/, '').split(/(?<=\w{2})[.!?](?:\s|$)/)[0] ?? ''
  const line = plain(sentence, 1000)
  if (line.length <= MATTER_MAX) return line
  return `${line.slice(0, line.lastIndexOf(' ', MATTER_MAX))}…`
}

const WordRow = z.object({
  id: z.string(),
  kind: z.enum(['answer', 'hands']),
  project: z.string(),
  class: z.enum(DECISION_CLASSES).nullable(),
  question: z.string(),
  words: z.string(),
  given_at: z.coerce.date(),
  used: z.coerce.number().int(),
})

/**
 * Every word that stands, the newest first, with how often it settled a question (`answer`) or answered an ask
 * (`hands`, counted with the refusal it was).
 */
export async function readStandingWords(
  sql: SQL,
  productsFile: unknown,
  open: readonly OpenProject[],
): Promise<ScopedSetting[]> {
  const rows: unknown[] = await sql`
    SELECT p.id, p.kind, p.project, p.class, p.question, p.words, p.given_at,
      CASE p.kind
        WHEN 'answer' THEN (SELECT count(*) FROM factory.decisions d
          WHERE d.settled_by = 'permission' AND split_part(d.source, ' ', 1) = p.id)
        ELSE (SELECT count(*) FROM factory.errand_refusals r WHERE r.permission_id = p.id)
      END AS used
    FROM factory.permissions p WHERE p.withdrawn_at IS NULL ORDER BY p.given_at DESC, p.id DESC`
  if (rows.length === 0) return []
  const { products } = await productsAndProjects(sql, productsFile)
  return rows.map((raw): ScopedSetting => {
    const row = WordRow.parse(raw)
    const name = nameOf(products, row.project)
    // his answer, then the note beside it: a line each
    const said = row.words
      .split('\n')
      .map((line) => plain(line, 240))
      .join('\n')
    return {
      kind: 'permission',
      id: row.id,
      repo: row.project,
      issue: null,
      state: null,
      // a turned-back Errand under his whole note read as that Errand still open: the matter names it, the note is below
      ...(row.kind === 'answer' && row.class !== null
        ? { title: said, summary: answerCovers(row.class, name) }
        : { title: `Not asked again: ${matterOf(row.question)}`, summary: `Your note in ${name}: ${said}` }),
      since: row.given_at.toISOString(),
      until: null,
      used: row.used,
      doThis: liftOf({ kind: 'permission', repo: row.project, issue: null, until: null }, false),
      work: isWorkRepo(row.project, open),
    }
  })
}
