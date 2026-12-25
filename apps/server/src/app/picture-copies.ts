import { srcHash } from '@software-factory/contract'
import { linkedPictures, withCopies } from '../domains/checkpoints/pictures.ts'
import type { PictureCopies } from '../domains/checkpoints/ports.ts'
import { reportLine } from '../kernel/telemetry.ts'

const AT_ONCE = 6
/** A document's pictures beyond this many are not copied. */
const MOST = 200

/**
 * Copies every picture `content` links from a listed host, before the hand-over's transaction: the addresses now held. A
 * picture that cannot be had never refuses here; it is logged and left out.
 */
export async function keepPictures(copies: PictureCopies | undefined, content: string): Promise<Set<string>> {
  const held = new Set<string>()
  if (!copies) return held
  const sources = linkedPictures(content, copies.hosts).slice(0, MOST)
  for (let at = 0; at < sources.length; at += AT_ONCE) {
    await Promise.all(
      sources.slice(at, at + AT_ONCE).map(async (src) => {
        const kept = await copies.keep(src)
        if (kept.ok) held.add(src)
        else reportLine('warn', `no copy of a picture: ${kept.error.detail}`, 'picture.copy_failed')
      }),
    )
  }
  return held
}

/** Each linked picture of `content` by the hash of its address, with where its copy is served (null: none). */
export async function picturesOf(
  copies: PictureCopies | undefined,
  content: string,
): Promise<{ hash: string; path: string | null }[]> {
  if (!copies) return []
  return Promise.all(
    linkedPictures(content, copies.hosts).map(async (src) => {
      const name = await copies.held(src)
      return { hash: srcHash(src), path: name ? `/v1/artifact-pictures/${name}` : null }
    }),
  )
}

/** An HTML artifact as the Console's frame can show it: every listed picture inlined from its copy. */
export async function inlinedHtml(copies: PictureCopies | undefined, content: string): Promise<string> {
  if (!copies) return content
  const data = new Map<string, string>()
  await Promise.all(
    linkedPictures(content, copies.hosts).map(async (src) => {
      const name = await copies.held(src)
      if (!name) return
      const bytes = await copies.read(name)
      if (!bytes.ok) {
        reportLine('warn', `a held picture could not be read: ${bytes.error.detail}`, 'picture.copy_unread')
        return
      }
      const type = name.slice(name.lastIndexOf('.') + 1)
      data.set(src, `data:image/${type};base64,${Buffer.from(bytes.value).toString('base64')}`)
    }),
  )
  return withCopies(content, data, copies.hosts)
}
