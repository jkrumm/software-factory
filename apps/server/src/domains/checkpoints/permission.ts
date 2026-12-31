import type { DecisionClass } from '@software-factory/contract'
import type { Id } from '../../kernel/ids.ts'

/**
 * A standing word: what the owner answered and said holds from now on (`docs/language.md`, Standing word). An `answer` one
 * covers a project and a Decision class; a `hands` one ("do it yourself") one need and one matter.
 */
export type PermissionId = Id<'permission'>

export interface Permission {
  id: PermissionId
  kind: 'answer' | 'hands'
  project: string
  /** kind `answer` */
  class: DecisionClass | null
  /** kind `hands` */
  need: string | null
  matter: string | null
  question: string
  words: string
  /** the Decision or Errand he answered */
  sourceId: string
  givenAt: Date
  filer: string
  withdrawnAt: Date | null
  withdrawnFiler: string | null
}

export type NewPermission = Omit<Permission, 'withdrawnAt' | 'withdrawnFiler'>

export interface PermissionStore {
  /** false when this Decision or Errand gave a word already */
  insert(permission: NewPermission): Promise<boolean>
  get(id: string): Promise<Permission | null>
  /** a later Errand turned back in the same words is held by this word, not by one of its own */
  fold(id: string, sourceId: string): Promise<void>
  /** whether the word this Decision or Errand gave, or was folded into, has ended or was taken back */
  endedWord(sourceId: string): Promise<boolean>
  /** newest first */
  list(filter: { project?: string }): Promise<Permission[]>
  openAnswers(project: string, decisionClass: DecisionClass): Promise<Permission[]>
  /** the standing `hands` words of this need whose matter is one of these, that `joinerRepo` may see, newest first */
  openHands(need: string, matters: readonly string[], joinerRepo: string | null): Promise<Permission[]>
  withdraw(id: string, at: Date, filer: string): Promise<boolean>
  /** reopens a word taken back after `since`; false when it stands or was taken back before */
  restore(id: string, since: Date): Promise<boolean>
  /** the project a repo belongs to, and whether it is a work project, which takes no standing word */
  projectOf(repo: string): Promise<{ name: string; work: boolean }>
  /** the repo an Errand is about: its Issue's, the one its asker named, or the `agent:<repo>` source; null with none */
  errandRepo(errandId: string): Promise<string | null>
  /** the plan a request named (`<project>/<plan>`), which may name another project than its repo */
  errandPlan(errandId: string): Promise<string | null>
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

/** `23 December`, UTC. */
export const saidOn = (at: Date): string => `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`

export const OFFER_SAY =
  'He allowed this kind before. If his words cover your case, ask again with `--under <id>`; if not, with `--under none`.'

/** What the Decision he is asked now says of the words the lead found not to cover it. */
export const notFitting = (words: readonly Permission[]): string =>
  words
    .map(
      (word) =>
        `On ${saidOn(word.givenAt)} you answered "${word.question}" with "${word.words}", from then on (${word.id}). The lead says it does not cover this.`,
    )
    .join('\n\n')

/** Why `--under <id>` is refused, by name; null when that word covers a Decision of this project and class. */
export function refuseUnder(
  id: string,
  word: Permission | null,
  asked: { project: string; class: DecisionClass | null },
): string | null {
  const again = 'Ask again with `--under none` or with no --under. Nothing was raised.'
  if (word === null) return `${id} is no standing word. ${again}`
  if (word.kind !== 'answer')
    return `${id} is a "do it yourself" word of an Errand, not an answer to a Decision. ${again}`
  if (word.withdrawnAt) return `${id} was taken back on ${saidOn(word.withdrawnAt)}. ${again}`
  if (word.project !== asked.project)
    return `${id} is a word of the project ${word.project}, not ${asked.project}. ${again}`
  if (word.class !== asked.class) return `${id} covers the class ${word.class}, not ${asked.class}. ${again}`
  return null
}

/** What backs a Decision settled under a word: its id, date and words. */
export const underSource = (word: Permission): string =>
  `${word.id} of ${word.givenAt.toISOString().slice(0, 10)}: ${word.words}`
