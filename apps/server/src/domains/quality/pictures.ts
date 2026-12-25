import { createHash } from 'node:crypto'
import { err, ok, type Result } from '../../kernel/result.ts'

/** A picture a ship carries: what a lead looked at, kept on this host and never on a public address. */
const PICTURE_TYPES = ['png', 'jpeg', 'webp'] as const
export type PictureType = (typeof PICTURE_TYPES)[number]

const MAX_PICTURE_BYTES = 2 * 1024 * 1024

/** `<sha256>.<type>`: what a stored picture is named, and all a shipped event holds of it. */
export const PICTURE_NAME = /^[0-9a-f]{64}\.(png|jpeg|webp)$/

export interface Picture {
  name: string
  bytes: Uint8Array
}

const starts = (bytes: Uint8Array, at: number, magic: readonly number[]): boolean =>
  magic.every((byte, i) => bytes[at + i] === byte)

/** The type the first bytes say, whatever the file was called. */
function typeOf(bytes: Uint8Array): PictureType | null {
  if (starts(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (starts(bytes, 0, [0xff, 0xd8, 0xff])) return 'jpeg'
  if (starts(bytes, 0, [0x52, 0x49, 0x46, 0x46]) && starts(bytes, 8, [0x57, 0x45, 0x42, 0x50])) return 'webp'
  return null
}

export const pictureTypeOfName = (name: string): PictureType | null =>
  PICTURE_TYPES.find((type) => name.endsWith(`.${type}`)) ?? null

/** The picture a ship's base64 text is, or why it is none. */
export function readPicture(base64: string): Result<Picture, string> {
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length > MAX_PICTURE_BYTES)
    return err(`the picture is ${(bytes.length / 1024 / 1024).toFixed(1)} MB and the limit is 2 MB`)
  const type = typeOf(bytes)
  if (!type) return err('the picture is no png, jpeg or webp: its first bytes say so, not its name')
  return ok({ name: `${createHash('sha256').update(bytes).digest('hex')}.${type}`, bytes })
}
