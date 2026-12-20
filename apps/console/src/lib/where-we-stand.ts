import type { ArtifactList } from '@software-factory/contract'

/** The view the factory files for the owner (the long form of the Pulse's plans) is found by this title, not by a stored id. */
export const WHERE_WE_STAND = 'Where we stand'
const TITLE = WHERE_WE_STAND

/** The id of the newest live view of that title; null while none is filed. */
export function whereWeStandOf(list: ArtifactList): string | null {
  const views = list.artifacts.filter((a) => a.format === 'view' && a.title === TITLE && a.retiredAt === null)
  const newest = views.toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]
  return newest?.id ?? null
}
