/** The most characters of the sentence a ship states of what there is now. */
export const RESULT_MAX = 140

/** What a ship that names no sentence of the result answers. */
export const NO_RESULT_NOTICE = `result: this ship says no sentence of what there is now, so the reads show the name. Give --result "<what he or another user has now, at most ${RESULT_MAX} characters>" with the next ship (a stored event takes none later)`

export const CUT_RESULT_NOTICE = `result: longer than ${RESULT_MAX} characters, so it is stored cut at a word`

/** The sentence as it is stored: one line, at most `RESULT_MAX` characters, cut at a word; null: nothing was said. */
export function resultSentence(given: string | undefined): { text: string; cut: boolean } | null {
  const text = given?.replace(/\s+/g, ' ').trim()
  if (!text) return null
  if (text.length <= RESULT_MAX) return { text, cut: false }
  const head = text.slice(0, RESULT_MAX - 1)
  const space = head.lastIndexOf(' ')
  return { text: `${(space > 0 ? head.slice(0, space) : head).trimEnd()}…`, cut: true }
}
