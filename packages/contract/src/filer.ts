import * as z from 'zod'

/**
 * Who filed, noted or cancelled an Issue, as the event keeps it. A command-line write names its session and the base name
 * of its working directory; an Issue filed from a plan row names the row (`<project>:<key>`), one made from a signal the
 * signal's source. Never a path, a user or a host: the repo is public and a filer is read back by `issue show`.
 */
export const Filer = z
  .object({
    session: z.string().optional(),
    folder: z.string().optional(),
    plan: z.string().optional(),
    source: z.string().optional(),
    /** the owner's message a chat's agent says this follows (`FACTORY_MESSAGE`) */
    message: z.number().int().positive().optional(),
    /** the owner's spoken memo a write of Hermes names (`FACTORY_MEMO`) */
    memo: z.string().optional(),
    /** which of its sentences, `3` or `3-5` (`--sentences`) */
    sentences: z.string().optional(),
  })
  .meta({ id: 'Filer' })
export type Filer = z.infer<typeof Filer>

/** The request header a write says its caller in: `session`, `folder`, `message`, `memo` and `sentences`, form-encoded so any folder name fits a header. */
export const FILER_HEADER = 'x-factory-filer'

const SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/
/** a base name: no separator and no control character */
const FOLDER_NAME = /^[^/\\\p{Cc}]{1,128}$/u

const MEMO_ID = /^[\w-]{1,64}$/
export const SENTENCE_RANGE = /^[0-9]{1,4}(?:-[0-9]{1,4})?$/

type Caller = Pick<Filer, 'session' | 'folder' | 'message' | 'memo' | 'sentences'>

const MESSAGE_NUMBER = /^[1-9][0-9]{0,14}$/

/** Only the parts that are what they claim to be; nothing left is no caller. */
function callerParts(
  session: string | null | undefined,
  folder: string | null | undefined,
  message: string | null | undefined,
  memo: string | null | undefined,
  sentences: string | null | undefined,
): Caller | undefined {
  const caller: Caller = {
    ...(session && SESSION_ID.test(session) ? { session } : {}),
    ...(folder && FOLDER_NAME.test(folder) ? { folder } : {}),
    ...(message && MESSAGE_NUMBER.test(message) ? { message: Number(message) } : {}),
    ...(memo && MEMO_ID.test(memo) ? { memo } : {}),
    ...(sentences && SENTENCE_RANGE.test(sentences) ? { sentences } : {}),
  }
  return Object.keys(caller).length > 0 ? caller : undefined
}

/** The header's value; undefined when there is nothing to say, and then no header is sent. */
export function filerHeader(caller: Caller): string | undefined {
  const parts = callerParts(caller.session, caller.folder, caller.message?.toString(), caller.memo, caller.sentences)
  if (!parts) return undefined
  const { message: number, ...words } = parts
  return new URLSearchParams({ ...words, ...(number === undefined ? {} : { message: String(number) }) }).toString()
}

/** A request's caller; a missing or unreadable header is no caller, never a refusal. */
export function filerOfHeader(value: string | null): Caller | undefined {
  if (!value || value.length > 2_000) return undefined
  const fields = new URLSearchParams(value)
  return callerParts(
    fields.get('session'),
    fields.get('folder'),
    fields.get('message'),
    fields.get('memo'),
    fields.get('sentences'),
  )
}
