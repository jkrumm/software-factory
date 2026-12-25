import { mkdir, readdir, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { PICTURE_NAME } from '../../kernel/picture.ts'
import type { Pictures } from '../../domains/quality/ports.ts'
import { err, ok, portError } from '../../kernel/result.ts'

const why = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const missing = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'ENOENT'

/**
 * The ships' pictures, under `<data dir>/ships`: apart from the blobs, which are backed up. A file is written beside its
 * name and renamed into place; a put of a picture already there renews its time, so the clean-up keeps it until a ship
 * names it.
 */
export function filePictures(root: string): Pictures {
  if (!isAbsolute(root)) throw new Error(`the pictures directory must be an absolute path: ${root}`)
  return {
    async put({ name, bytes }) {
      const file = join(root, name)
      try {
        const now = new Date()
        try {
          await utimes(file, now, now)
          return ok(undefined)
        } catch (error) {
          if (!missing(error)) throw error
        }
        await mkdir(root, { recursive: true })
        const partial = `${file}.${process.pid}.${Bun.randomUUIDv7()}.partial`
        await writeFile(partial, bytes)
        await rename(partial, file)
        return ok(undefined)
      } catch (error) {
        return err(portError('gone', `the picture could not be written: ${why(error)}`))
      }
    },

    async get(name) {
      if (!PICTURE_NAME.test(name)) return err(portError('refused', `not a picture name: ${name}`))
      try {
        return ok(await readFile(join(root, name)))
      } catch (error) {
        return err(portError(missing(error) ? 'gone' : 'unreadable', `picture ${name}: ${why(error)}`))
      }
    },

    async has(name) {
      if (!PICTURE_NAME.test(name)) return false
      try {
        await stat(join(root, name))
        return true
      } catch (error) {
        return !missing(error)
      }
    },

    async sweep({ keep, olderThan }) {
      try {
        let removed = 0
        for (const name of await readdir(root)) {
          if (keep.has(name)) continue
          const file = join(root, name)
          if ((await stat(file)).mtime >= olderThan) continue
          await unlink(file)
          removed++
        }
        return ok(removed)
      } catch (error) {
        // no ship has carried a picture yet
        if (missing(error)) return ok(0)
        return err(portError('unreadable', `the pictures could not be cleaned: ${why(error)}`))
      }
    },
  }
}
