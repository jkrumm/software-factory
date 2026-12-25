import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PictureCopies } from '../../domains/checkpoints/ports.ts'
import { PICTURE_NAME, typeOf } from '../../kernel/picture.ts'
import { err, ok, portError } from '../../kernel/result.ts'
import { filePictures } from './pictures.ts'

const MAX_BYTES = 10 * 1024 * 1024
const TIMEOUT_MS = 15_000

const sha256Of = (content: string | Uint8Array): string => createHash('sha256').update(content).digest('hex')
const why = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The body, read chunk by chunk and left as soon as it passes `most` bytes (null); a length header may be absent. */
async function bytesWithin(response: Response, most: number): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.length
    // leaving the loop cancels the body
    if (size > most) return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/**
 * The copies under `<data dir>/pictures`: each picture as `<sha256>.<type>`, and `by-src/<sha256 of its address>` naming
 * it. Nothing sweeps them. `keep` follows no redirect, so a listed host cannot send the server elsewhere.
 */
export function filePictureCopies(
  root: string,
  hosts: readonly string[],
  fetching: (url: string, init: RequestInit) => Promise<Response> = fetch,
): PictureCopies {
  const files = filePictures(root)
  const index = (src: string): string => join(root, 'by-src', sha256Of(src))

  const held = async (src: string): Promise<string | null> => {
    try {
      const name = await readFile(index(src), 'utf8')
      return PICTURE_NAME.test(name) ? name : null
    } catch (error) {
      // only a missing entry is "no copy"; a store that cannot be read says so
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
      throw error
    }
  }

  return {
    hosts,
    held,

    async keep(src) {
      try {
        const have = await held(src)
        if (have) return ok(have)
        const response = await fetching(src, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) })
        if (!response.ok) return err(portError('refused', `the picture answered ${response.status}`))
        const bytes = await bytesWithin(response, MAX_BYTES)
        if (!bytes) return err(portError('refused', 'the picture is over 10 MB'))
        const type = typeOf(bytes)
        if (!type) return err(portError('refused', 'the picture is no png, jpeg or webp'))
        const name = `${sha256Of(bytes)}.${type}`
        const put = await files.put({ name, bytes })
        if (!put.ok) return put
        await mkdir(join(root, 'by-src'), { recursive: true })
        const partial = `${index(src)}.${process.pid}.${Bun.randomUUIDv7()}.partial`
        await writeFile(partial, name)
        await rename(partial, index(src))
        return ok(name)
      } catch (error) {
        return err(portError('gone', `the picture could not be copied: ${why(error)}`))
      }
    },

    read: (name) => files.get(name),
  }
}
