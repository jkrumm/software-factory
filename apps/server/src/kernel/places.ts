/** What the places count of a pull-request project means (`domains/capacity/places.ts` moves it): shared with the reads. */

export const PLACES_START = 2

/** What a `claim` refusal says when the places count, not the file's `leads:`, is what binds: stored waits are told apart by it. */
export const PLACES_MARK = 'its places count'

export const landsByPr = (project: { ship: readonly { via: string }[] }): boolean =>
  project.ship.some((rule) => rule.via === 'pr')

/** The leads admission takes in the repo: the smaller of `leads:` and the count. Null: the repo has no count (it pushes). */
export function placesOf(
  project: { leads: number; ship: readonly { via: string }[] },
  stored: { count: number } | undefined,
): number | null {
  return landsByPr(project) ? Math.min(project.leads, stored?.count ?? PLACES_START) : null
}
