/**
 * What the agent of a chat may file and steer (`docs/architecture.md` "Chats"): the Issues, plans and Reports of every
 * repo that is no work repo, whatever products the chat began with. A repo of a product the chat does not touch yet adds
 * it, so the owner sees it. A work repo is refused, always.
 */

/** A repo a write of the agent concerns. */
export interface RightsRepo {
  repo: string
  /** a work repo (`read/work.ts` `isWorkRepo`: a repo nobody listed is one) */
  work: boolean
  /** its product's slug */
  product: string
  /** some repo of that product is a work repo: a chat that touched it would be off (`app/threads.ts`) */
  productHasWork: boolean
}

export type Rights = { allowed: true; joins: string[] } | { allowed: false; repo: string }

/** Whether the agent may write on these repos, and which products its chat gains by it. */
export function rightsOf(repos: readonly RightsRepo[], products: readonly string[]): Rights {
  const work = repos.find((repo) => repo.work)
  if (work) return { allowed: false, repo: work.repo }
  const joins = repos.filter((r) => !r.productHasWork && !products.includes(r.product)).map((r) => r.product)
  return { allowed: true, joins: [...new Set(joins)] }
}
