/**
 * The standing word "do it yourself" (`docs/language.md`): turned back with `self`, an Errand leaves one for its need and
 * its matter, and the next raise of the same is answered with it before anything is stored. It offers a try and never a
 * wall: with `--under <id>` and what was tried, the ask reaches him.
 */
import { anyRepoKeyOf } from './match.ts'

/** The needs that take a word. A `secret` and an `approval` are his alone: security, never a standing word. */
const STANDING_NEEDS = ['hands', 'place'] as const

export const takesStandingWord = (need: string | null): need is (typeof STANDING_NEEDS)[number] =>
  STANDING_NEEDS.some((name) => name === need)

interface Matter {
  thing: string | null
  /** the key of its `--about` words (`aboutKeyOf`) */
  about: string | null
  matchKey: string | null
}

const keyMatter = (matchKey: string | null): string | null =>
  matchKey === null ? null : `key:${anyRepoKeyOf(matchKey) ?? matchKey}`

/** Every way an Errand can be matched, the first the one a word is stored under: its thing, its `--about` words, its match key. */
export function mattersOf({ thing, about, matchKey }: Matter): string[] {
  return [
    thing === null ? null : `thing:${thing}`,
    about === null ? null : `about:${about}`,
    keyMatter(matchKey),
  ].filter((matter): matter is string => matter !== null)
}

export function refuseStanding(word: { id: string; on: string; words: string }): string {
  return `He said on ${word.on}: do it yourself. ${JSON.stringify(word.words.slice(0, 600))}. Try it. If it cannot be done, raise it again with \`--under ${word.id} --tried "<what you ran and what it said>"\`. Nothing was raised.`
}

export function refuseUnderWord(id: string): string {
  return `${id} is no standing word for this need and matter (it was taken back, he has done it himself since, or it is of another thing). Raise without --under. Nothing was raised.`
}

export const UNDER_NEEDS_TRIED = 'with --under, say what you ran and what it said: --tried "...". Nothing was raised.'
