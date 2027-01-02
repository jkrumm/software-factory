import { createHash } from 'node:crypto'
import { typeOf } from '../../kernel/picture.ts'
import { err, ok, type Result } from '../../kernel/result.ts'

/** A picture a ship carries: what a lead looked at, kept on this host and never on a public address. */
const MAX_PICTURE_BYTES = 2 * 1024 * 1024

export interface Picture {
  name: string
  bytes: Uint8Array
}

const overLimit = (size: number): string | undefined =>
  size > MAX_PICTURE_BYTES
    ? `the picture is ${size} bytes and the limit is 2 MB (${MAX_PICTURE_BYTES} bytes)`
    : undefined

/** Why a ship with this picture is refused before anything is stored: it is over the limit, and the lead can shrink it. */
export const oversizedPicture = (base64: string): string | undefined => overLimit(Buffer.from(base64, 'base64').length)

/** The picture a ship's base64 text is, or why it is none. */
export function readPicture(base64: string): Result<Picture, string> {
  const bytes = Buffer.from(base64, 'base64')
  const over = overLimit(bytes.length)
  if (over) return err(over)
  const type = typeOf(bytes)
  if (!type) return err('the picture is no png, jpeg or webp: its first bytes say so, not its name')
  return ok({ name: `${createHash('sha256').update(bytes).digest('hex')}.${type}`, bytes })
}
