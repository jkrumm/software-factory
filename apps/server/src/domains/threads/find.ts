/**
 * What Find reads of the words asked for and shows of a text it found. A word is letters and digits, matched from its
 * start, so a word still being typed and a German compound are found.
 */

/** The most chats one search answers. */
export const FIND_MAX = 30
const WORDS_MAX = 8
const WORD_CUT = 40
/** How much of a line stands before the word, so that a narrow row still shows it. */
const LEAD = 30
const PASSAGE_CUT = 160

export const findWords = (query: string): string[] =>
  (query.match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, WORDS_MAX).map((word) => word.slice(0, WORD_CUT))

/** The text around the first place a word starts, on one line. */
export function passageOf(text: string, words: readonly string[]): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  // words are letters and digits only: nothing to escape
  const at = words.length === 0 ? -1 : flat.search(new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.join('|')})`, 'iu'))
  const space = at > LEAD ? flat.indexOf(' ', at - LEAD) : -1
  const from = at <= LEAD ? 0 : space !== -1 && space < at ? space + 1 : at
  const chars = Array.from(flat.slice(from))
  const cut = chars.length > PASSAGE_CUT ? `${chars.slice(0, PASSAGE_CUT).join('').trimEnd()}…` : chars.join('')
  return from > 0 ? `…${cut}` : cut
}
