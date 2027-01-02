/**
 * What the agent of a chat may file and steer (`docs/architecture.md` "Chats"): the Issues, plans and Reports of every
 * repo the factory knows, a work repo's too, whatever products the chat began with. A repo of a product the chat does
 * not touch yet adds it, so the owner sees it. A repo that is no project is refused, always.
 */

/** A repo a write of the agent concerns. */
export interface RightsRepo {
  repo: string
  /** some project has it, by its name, its path or a folder below it */
  known: boolean
  /** its product's slug */
  product: string
}

export type Rights = { allowed: true; joins: string[] } | { allowed: false; repo: string }

/** Whether the agent may write on these repos, and which products its chat gains by it. */
export function rightsOf(repos: readonly RightsRepo[], products: readonly string[]): Rights {
  const unknown = repos.find((repo) => !repo.known)
  if (unknown) return { allowed: false, repo: unknown.repo }
  const joins = repos.filter((r) => !products.includes(r.product)).map((r) => r.product)
  return { allowed: true, joins: [...new Set(joins)] }
}
