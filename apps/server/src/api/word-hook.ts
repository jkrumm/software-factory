import { ErrorBody, WORD_HEADER } from '@software-factory/contract'
import type { Words } from '../app/words.ts'
import type { Word } from '../domains/words/word.ts'
import { callerFilerOf } from './filer.ts'

const found = new WeakMap<Request, Word>()

/** The owner's word behind this write of Hermes, for a handler; null without one. */
export const wordCallOf = (request: Request): Word | null => found.get(request) ?? null

/**
 * Looks up the memo a write of Hermes names. Nothing is held back for a missing or uncounted memo: the answer says why in
 * `x-factory-word` (bodies are parsed strictly). Only a range that is not in a memo that counts is refused.
 */
export async function admitWord(
  words: Words,
  request: Request,
  headers: Record<string, string | number | undefined>,
): Promise<Response | undefined> {
  const filer = callerFilerOf(request)
  if (!filer?.memo) return
  const said = await words.say({ memo: filer.memo, sentences: filer.sentences })
  if (said.kind === 'outside')
    return Response.json(ErrorBody.parse({ error: said.why, code: 'invalid_request' }), { status: 422 })
  if (said.kind === 'word') found.set(request, said.word)
  headers[WORD_HEADER] = said.kind === 'word' ? said.note : said.why
}
