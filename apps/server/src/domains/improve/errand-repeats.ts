/**
 * The friction loop's finder for a need that keeps reaching the owner. Two Errands of one shape that reached him in
 * `ERRAND_REPEAT_DAYS` days are one finding: the cause of the need, not the next answer, is the work.
 */

/** Errands are counted over this window; a closed finding is filed again only after the same time, so only Errands newer than its close count. */
export const ERRAND_REPEAT_DAYS = 14
export const ERRAND_REPEAT_MS = ERRAND_REPEAT_DAYS * 86_400_000

/** A group files from this many Errands that reached him. */
const ERRAND_REPEAT_MIN = 2

/** Where an Errand with no raising Issue belongs: the MacBook gate, the secret path and ask-human live here. */
export const NO_REPO_HOME = 'dotfiles'

/** One Errand that reached the owner, as the finder reads it. */
export interface ReachedErrand {
  id: string
  summary: string
  /** `errands.match_key`; null for an Errand raised before it existed */
  matchKey: string | null
  /** the repo of the Issue that raised it; null for a request nobody's Issue raised */
  repo: string | null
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
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/**
 * The repo a group is filed on, the same one every pass (intake's finding key carries it, so a repo that changed would file the
 * group twice). A `need:`, `ask:` or `same:` key names its repo: that repo when an Issue of it raised an Errand of the group.
 * The Errands of one such key all came from Issues of that repo or all from requests of that source (a request has no Issue, so
 * its group goes to `NO_REPO_HOME`), so the check is of the key's origin, not of which Errands are in the window.
 * A command is the same command in any repo, so a group of one files in `NO_REPO_HOME`, where the plumbing for what no one repo
 * owns lives: its repo cannot move as Errands age out of the window.
 */
function owningRepo(key: string, errands: readonly ReachedErrand[]): string {
  const named = /^(?:need|ask|same):([^:]*):/.exec(key)?.[1]
  return named !== undefined && errands.some((e) => e.repo === named) ? named : NO_REPO_HOME
}

/**
 * The groups of two or more Errands that reached the owner in the `ERRAND_REPEAT_DAYS` days to `now`: the largest
 * first, ties by key. A group's Errands are the whole of them, so a third Errand is the same group with one more.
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
    .filter(([, found]) => found.length >= ERRAND_REPEAT_MIN)
    .map(([key, found]) => {
      const sorted = found.toSorted(
        (a, b) => a.reachedAt.getTime() - b.reachedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      )
      return { key, repo: owningRepo(key, sorted), errands: sorted }
    })
    .sort((a, b) => b.errands.length - a.errands.length || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/**
 * Whose words the Issue may carry: its own repo's Errands and those no Issue raised. A command is the same command in any
 * repo, so a group can span repos, and one of them may hear the owner only.
 */
const ownWords = (group: ErrandGroup, e: ReachedErrand): boolean => e.repo === null || e.repo === group.repo

/** The newest summary the Issue may carry: what it is named after. */
export const newestSummary = (group: ErrandGroup): string =>
  oneLine(group.errands.findLast((e) => ownWords(group, e))?.summary ?? '') ||
  'the same command from more than one repo'

const closing = (e: ReachedErrand, words: boolean): string =>
  e.closedKind === null
    ? 'still open'
    : `closed ${e.closedKind.replace('_', ' ')}${e.closedBy ? ` by ${e.closedBy}` : ''}${words && e.doneNote ? `: ${oneLine(e.doneNote).slice(0, 160)}` : ''}`

/**
 * The signal's text: each Errand with its date, summary, how it closed and who closed it, and the ask. It holds nothing of
 * the pass (no window, no clock), so a pass that sees the same Errands says the same words and intake notes it once.
 * `redacted` is the text of a group a repo that hears the owner only raised, filed in dotfiles: no repo, key, summary or
 * note, only the dates, how each closed and the ask.
 */
export const REDACTED_TITLE = 'End the need for hands: a need of a repo that hears the owner only'

export function errandGroupText(group: ErrandGroup, options: { redacted?: boolean } = {}): string {
  if (options.redacted) {
    return [
      `Pattern: the same need of a repo that hears the owner only reached him ${group.errands.length} times in ${ERRAND_REPEAT_DAYS} days`,
      'Errands, oldest first:',
      ...group.errands.map((e) => `- ${e.reachedAt.toISOString().slice(0, 16)}Z (${closing(e, false)})`),
      'Ask: read the Errands with `factory errand list` in that repo, and make the change after which no person is needed for this. Another answer to the same Errand is not the work.',
    ].join('\n')
  }
  return [
    `Pattern: the same need reached the owner ${group.errands.length} times in ${ERRAND_REPEAT_DAYS} days (${group.key})`,
    `Repo: ${group.repo}${group.errands.some((e) => e.repo !== null) ? ', the repo of the Issue that raised them' : ', where the MacBook gate, the secret path and ask-human live: no Issue raised them'}`,
    'Errands, oldest first:',
    ...group.errands.map((e) =>
      ownWords(group, e)
        ? `- ${e.reachedAt.toISOString().slice(0, 16)}Z ${oneLine(e.summary).slice(0, 200)} (${closing(e, true)})`
        : `- ${e.reachedAt.toISOString().slice(0, 16)}Z from another repo (${closing(e, false)})`,
    ),
    'Ask: make the change after which no person is needed for this: a check that settles it itself, a command the factory runs, a path with no secret or file to hand over. Another answer to the same Errand is not the work.',
    'Reproduce: factory errand list',
  ].join('\n')
}
