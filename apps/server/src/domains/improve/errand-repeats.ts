/**
 * A need that keeps reaching the owner. Errands of one shape that reached him in two episodes of `ERRAND_REPEAT_DAYS` days
 * are one group: the cause of the need, not the next answer, is the work. The friction pass hands each group to the retro.
 */

/** Errands are counted over this window. */
export const ERRAND_REPEAT_DAYS = 14

/** A group counts from this many episodes. */
const ERRAND_REPEAT_MIN = 2

/**
 * An Errand raised at most this long after the group's one before it is the same episode: a replacement for one turned
 * back, or raises answered together, are one need once.
 */
export const EPISODE_GAP_MS = 3_600_000

/** One Errand that reached the owner, as the finder reads it. */
export interface ReachedErrand {
  id: string
  summary: string
  /** `errands.match_key`; null for an Errand raised before it existed */
  matchKey: string | null
  /** the repo of the Issue that raised it; null for a request nobody's Issue raised */
  repo: string | null
  raisedAt: Date
  /**
   * Whether its words may be copied onto another Issue: its repo is a known project that is not a work repo. A work or
   * unknown repo's words stay there, and a request may be about one (`read/needs.ts` hides it from the read token too).
   */
  open: boolean
  reachedAt: Date
  /** `errands.request_key`; null or absent for an Errand no keyed request made */
  requestKey?: string | null
  /** closed as superseded by a newer request under its own key: a revision, not a raise */
  replaced?: boolean
  /** for a replacement, the first Errand it revised: the raise it still is */
  raiseId?: string
}

export interface ErrandGroup {
  /** the Errands' group key: a match key, or `same:<repo>:<ask>` for Errands with none */
  key: string
  /** oldest first */
  errands: ReachedErrand[]
  /** how many times the need came (`episodesOf`): what the group counts */
  episodes: number
}

/** The Errands counted by episode: one, and one more for each gap over `EPISODE_GAP_MS` between raises. */
function episodesOf(errands: readonly ReachedErrand[]): number {
  const raised = errands.map((e) => e.raisedAt.getTime()).toSorted((a, b) => a - b)
  return raised.filter((at, i) => i === 0 || at - (raised[i - 1] ?? at) > EPISODE_GAP_MS).length
}

/**
 * The raises among `errands`: a request and the revisions that replaced it under its key are one, the standing Errand,
 * dated at the first of them and naming it in `raiseId`. A replaced Errand whose replacement is not listed is dropped.
 */
export function oneRaisePerRequest(errands: readonly ReachedErrand[]): ReachedErrand[] {
  /** per request key, the first Errand of the revisions not yet ended by a standing one */
  const revised = new Map<string, ReachedErrand>()
  return errands
    .toSorted((a, b) => a.raisedAt.getTime() - b.raisedAt.getTime())
    .flatMap((errand) => {
      const requestKey = errand.requestKey ?? null
      if (requestKey === null) return [errand]
      const first = revised.get(requestKey)
      if (errand.replaced) {
        revised.set(requestKey, first ?? errand)
        return []
      }
      revised.delete(requestKey)
      return [first ? { ...errand, raisedAt: first.raisedAt, raiseId: first.id } : errand]
    })
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/**
 * The groups whose Errands that reached the owner in the `ERRAND_REPEAT_DAYS` days to `now` make two or more episodes:
 * the most episodes first, ties by key. A group's Errands are the whole of them, so a further Errand is the same group
 * with one more.
 */
export function errandGroups(
  errands: readonly ReachedErrand[],
  now: Date,
  groupKeyOf: (errand: ReachedErrand) => string | null,
  /** another window, or another floor of episodes, than the friction pass's */
  over: { days?: number; min?: number } = {},
): ErrandGroup[] {
  const from = now.getTime() - (over.days ?? ERRAND_REPEAT_DAYS) * 86_400_000
  const groups = new Map<string, ReachedErrand[]>()
  for (const errand of errands) {
    const at = errand.reachedAt.getTime()
    if (at < from || at > now.getTime()) continue
    const key = groupKeyOf(errand)
    if (key === null) continue
    groups.set(key, [...(groups.get(key) ?? []), errand])
  }
  return [...groups]
    .map(([key, found]) => ({ key, found, episodes: episodesOf(found) }))
    .filter(({ episodes }) => episodes >= (over.min ?? ERRAND_REPEAT_MIN))
    .map(({ key, found, episodes }) => {
      const sorted = found.toSorted(
        (a, b) => a.reachedAt.getTime() - b.reachedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      )
      return { key, errands: sorted, episodes }
    })
    .sort((a, b) => b.episodes - a.episodes || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/** The newest summary another Issue may carry: what the group is named after. */
export const newestSummary = (group: ErrandGroup): string =>
  oneLine(group.errands.findLast((e) => e.open)?.summary ?? '').slice(0, 200) ||
  'a need whose words stay where it was raised'
