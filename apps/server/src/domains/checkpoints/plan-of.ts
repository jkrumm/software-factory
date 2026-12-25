/**
 * The plans a document belongs to (`<project>/<plan>`), and how that was found. Rules in order, the first that finds one
 * wins; no model decides. A document no rule places belongs to the product of its repo.
 */

export type PlanHow = 'stated' | 'issue' | 'named' | 'session' | 'title'

/** Past this a session's landing says nothing about a document it wrote: a long session does not collect every one. */
const LANDING_REACH_MS = 24 * 3_600_000

export interface PlacedDocument {
  id: string
  title: string
  createdAt: Date
  /** the project it is filed under, or its Issue's */
  repo: string | null
  /** the plans its writer stated (`artifact new --plan`) */
  stated: readonly string[]
  /** its own Issue and the linked ones */
  issues: readonly string[]
  /** the session that wrote its first revision */
  session: string | null
}

export interface PlanOfFacts {
  /** the plan of each Issue that has one */
  issuePlans: ReadonlyMap<string, string>
  /** per document id, the plans whose `plan.md` or row facts name it */
  named: ReadonlyMap<string, readonly string[]>
  /** which session landed a row of which plan, and when */
  landings: readonly { plan: string; session: string; at: Date }[]
  plans: readonly { id: string; name: string | null; title: string | null }[]
}

export interface Placement {
  plans: { plan: string; how: PlanHow }[]
  /** the product of its repo, for a document with no plan; null when it has one, or no repo */
  product: string | null
}

const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

/** Whether a name of at least two words stands in the title, whole words in order. */
const stands = (name: string | null, title: string): boolean => {
  const words = wordsOf(name ?? '')
  return words.length >= 2 && ` ${title} `.includes(` ${words.join(' ')} `)
}

function landed(document: PlacedDocument, landings: PlanOfFacts['landings']): string[] {
  const written = document.createdAt.getTime()
  let last: { plan: string; at: number } | null = null
  for (const landing of landings) {
    const at = landing.at.getTime()
    if (landing.session !== document.session || at > written || written - at > LANDING_REACH_MS) continue
    if (!last || at > last.at) last = { plan: landing.plan, at }
  }
  return last ? [last.plan] : []
}

function titled(document: PlacedDocument, plans: PlanOfFacts['plans']): string[] {
  const title = wordsOf(document.title).join(' ')
  const found = plans.filter((plan) => stands(plan.name, title) || stands(plan.title, title))
  return found.length === 1 ? found.map((plan) => plan.id) : []
}

export function planOf(document: PlacedDocument, facts: PlanOfFacts, productOf: (repo: string) => string): Placement {
  const rules: [PlanHow, () => readonly string[]][] = [
    ['stated', () => document.stated],
    ['issue', () => document.issues.flatMap((issue) => facts.issuePlans.get(issue) ?? [])],
    ['named', () => facts.named.get(document.id) ?? []],
    ['session', () => landed(document, facts.landings)],
    ['title', () => titled(document, facts.plans)],
  ]
  for (const [how, find] of rules) {
    const found = [...new Set(find())].sort()
    if (found.length > 0) return { plans: found.map((plan) => ({ plan, how })), product: null }
  }
  return { plans: [], product: document.repo === null ? null : productOf(document.repo) }
}
