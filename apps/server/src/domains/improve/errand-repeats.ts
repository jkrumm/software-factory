/**
 * The friction loop's finder for a need that keeps reaching the owner. Errands of one shape that reached him in two
 * episodes of `ERRAND_REPEAT_DAYS` days are one finding: the cause of the need, not the next answer, is the work.
 */

/** Errands are counted over this window; a closed finding is filed again only after the same time, so only Errands newer than its close count. */
export const ERRAND_REPEAT_DAYS = 14
export const ERRAND_REPEAT_MS = ERRAND_REPEAT_DAYS * 86_400_000

/** A group files from this many episodes. */
const ERRAND_REPEAT_MIN = 2

/**
 * An Errand raised at most this long after the group's one before it is the same episode: a replacement for one turned
 * back, or raises answered together, are one need once.
 */
export const EPISODE_GAP_MS = 3_600_000

/** Where an Errand with no raising Issue belongs: the MacBook gate, the secret path and ask-human live here. */
const NO_REPO_HOME = 'dotfiles'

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
  closedKind: string | null
  closedBy: string | null
  doneNote: string | null
}

export interface ErrandGroup {
  /** the Errands' group key: a match key, or `same:<repo>:<ask>` for Errands with none */
  key: string
  /** the repo whose Issue the finding is filed on (`owningRepo`) */
  repo: string
  /** oldest first */
  errands: ReachedErrand[]
  /** how many times the need came (`episodesOf`): what a finding counts */
  episodes: number
}

/** The Errands counted by episode: one, and one more for each gap over `EPISODE_GAP_MS` between raises. */
function episodesOf(errands: readonly ReachedErrand[]): number {
  const raised = errands.map((e) => e.raisedAt.getTime()).toSorted((a, b) => a - b)
  return raised.filter((at, i) => i === 0 || at - (raised[i - 1] ?? at) > EPISODE_GAP_MS).length
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/**
 * The repo a group is filed on. A `need:`, `ask:` or `same:` key names its repo: that repo when it is open and an Issue of
 * it raised an Errand of the group. Everything else files in `NO_REPO_HOME`, where the plumbing for what no one repo owns
 * lives: a command, which is the same in any repo, a request, which has no Issue, and a repo whose words must stay there.
 * The answer comes from the key, so it does not move as Errands age out of the window (intake's finding key carries it).
 */
function owningRepo(key: string, errands: readonly ReachedErrand[]): string {
  const named = /^(?:need|ask|same):([^:]*):/.exec(key)?.[1]
  return named !== undefined && errands.some((e) => e.open && e.repo === named) ? named : NO_REPO_HOME
}

/**
 * The groups whose Errands that reached the owner in the `ERRAND_REPEAT_DAYS` days to `now` make two or more episodes:
 * the most episodes first, ties by key. A group's Errands are the whole of them, so a further Errand is the same group
 * with one more.
 */
export function errandGroups(
  errands: readonly ReachedErrand[],
  now: Date,
  groupKeyOf: (errand: ReachedErrand) => string | null,
): ErrandGroup[] {
  const from = now.getTime() - ERRAND_REPEAT_MS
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
    .filter(({ episodes }) => episodes >= ERRAND_REPEAT_MIN)
    .map(({ key, found, episodes }) => {
      const sorted = found.toSorted(
        (a, b) => a.reachedAt.getTime() - b.reachedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      )
      return { key, repo: owningRepo(key, sorted), errands: sorted, episodes }
    })
    .sort((a, b) => b.episodes - a.episodes || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/** The newest summary the Issue may carry: what it is named after. */
export const newestSummary = (group: ErrandGroup): string =>
  oneLine(group.errands.findLast((e) => e.open)?.summary ?? '') || 'a need whose words stay where it was raised'

const closing = (e: ReachedErrand): string =>
  e.closedKind === null
    ? 'still open'
    : `closed ${e.closedKind.replace('_', ' ')}${e.closedBy ? ` by ${e.closedBy}` : ''}${e.open && e.doneNote ? `: ${oneLine(e.doneNote).slice(0, 160)}` : ''}`

const line = (e: ReachedErrand): string =>
  `- ${e.reachedAt.toISOString().slice(0, 16)}Z ${e.id}${e.open ? ` ${oneLine(e.summary).slice(0, 200)}` : ''} (${closing(e)})`

/**
 * The signal's text: the ask, then each Errand, newest first, so the new one survives the cut of a repeat's note. Only an
 * open Errand's words are in it; the others are named by id and date. It holds nothing of the pass (no window, no clock),
 * so a pass that sees the same Errands says the same words and intake notes it once.
 */
export function errandGroupText(group: ErrandGroup): string {
  return [
    `Pattern: the same need reached the owner ${group.episodes} times in ${ERRAND_REPEAT_DAYS} days`,
    ...(group.episodes === group.errands.length
      ? []
      : ['An Errand raised within an hour of the one before it counts with it as one time.']),
    'Ask: make the change after which no person is needed for this: a check that settles it itself, a command the factory runs, a path with no secret or file to hand over. Another answer to the same Errand is not the work.',
    ...(group.errands.every((e) => e.open)
      ? []
      : ['A line with no summary is a request or an Errand of a work or unknown repo: its words are not copied here.']),
    'Errands, newest first:',
    ...group.errands.toReversed().map(line),
    'Reproduce: factory errand list',
  ].join('\n')
}
