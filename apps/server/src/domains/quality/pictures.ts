import { createHash } from 'node:crypto'
import { typeOf } from '../../kernel/picture.ts'
import { err, ok, type Result } from '../../kernel/result.ts'

/** A picture a ship carries: what a lead looked at, kept on this host and never on a public address. */
const MAX_PICTURE_BYTES = 2 * 1024 * 1024

export interface Picture {
  name: string
  bytes: Uint8Array
}

/** The picture a ship's base64 text is, or why it is none. */
export function readPicture(base64: string): Result<Picture, string> {
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length > MAX_PICTURE_BYTES)
    return err(`the picture is ${(bytes.length / 1024 / 1024).toFixed(1)} MB and the limit is 2 MB`)
  const type = typeOf(bytes)
  if (!type) return err('the picture is no png, jpeg or webp: its first bytes say so, not its name')
  return ok({ name: `${createHash('sha256').update(bytes).digest('hex')}.${type}`, bytes })
}
