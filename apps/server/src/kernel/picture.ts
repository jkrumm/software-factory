/** What a stored picture is, by its bytes and its name. */
export const PICTURE_TYPES = ['png', 'jpeg', 'webp'] as const
export type PictureType = (typeof PICTURE_TYPES)[number]

/** `<sha256>.<type>`: what a stored picture is named, and all a shipped event holds of it. */
export const PICTURE_NAME = /^[0-9a-f]{64}\.(png|jpeg|webp)$/

const starts = (bytes: Uint8Array, at: number, magic: readonly number[]): boolean =>
  magic.every((byte, i) => bytes[at + i] === byte)

/** The type the first bytes say, whatever the file was called. */
export function typeOf(bytes: Uint8Array): PictureType | null {
  if (starts(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (starts(bytes, 0, [0xff, 0xd8, 0xff])) return 'jpeg'
  if (starts(bytes, 0, [0x52, 0x49, 0x46, 0x46]) && starts(bytes, 8, [0x57, 0x45, 0x42, 0x50])) return 'webp'
  return null
}

export const pictureTypeOfName = (name: string): PictureType | null =>
  PICTURE_TYPES.find((type) => name.endsWith(`.${type}`)) ?? null
