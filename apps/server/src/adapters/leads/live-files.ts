import { open, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { LiveFiles } from '../../domains/leads/ports.ts'
import { err, ok, portError } from '../../kernel/result.ts'

const SUFFIX = '.jsonl'

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'

/** A session's name as a file in the directory: a name that could leave it has none. */
const fileOf = (dir: string, session: string): string | null =>
  /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(session) ? join(dir, `${session}${SUFFIX}`) : null

/** The live files of a directory (`defaultLiveDir`). */
export function liveFiles(dir: string): LiveFiles {
  const failed = (action: string, cause: unknown) =>
    err(portError('gone', `live file ${action} failed: ${cause instanceof Error ? cause.message : String(cause)}`))
  return {
    async tail(session, bytes) {
      const path = fileOf(dir, session)
      if (!path) return ok('')
      try {
        const file = await open(path, 'r')
        try {
          const { size } = await file.stat()
          // One byte more than asked: it says whether the window begins at the start of a line.
          const from = Math.max(0, size - bytes - 1)
          const buffer = new Uint8Array(size - from)
          const { bytesRead } = await file.read(buffer, 0, buffer.length, from)
          const read = buffer.subarray(0, bytesRead)
          const start = from === 0 ? 0 : read.indexOf(0x0a) + 1
          return ok(from > 0 && start === 0 ? '' : new TextDecoder().decode(read.subarray(start)))
        } finally {
          await file.close()
        }
      } catch (error) {
        return isMissing(error) ? ok('') : failed('read', error)
      }
    },
    async piece(session, after, bytes) {
      const path = fileOf(dir, session)
      if (!path) return ok(null)
      try {
        const file = await open(path, 'r')
        try {
          const { size, ino, mtimeMs } = await file.stat()
          const same = after !== null && after.file === String(ino) && after.readTo <= size
          const from = same ? after.readTo : 0
          // A line longer than the piece is read with a larger one: what follows it would never be reached.
          for (let length = Math.min(bytes, size - from); ; length = Math.min(length * 4, size - from)) {
            const buffer = new Uint8Array(length)
            const { bytesRead } = length === 0 ? { bytesRead: 0 } : await file.read(buffer, 0, length, from)
            const end = buffer.subarray(0, bytesRead).lastIndexOf(0x0a) + 1
            if (end === 0 && bytesRead === length && from + length < size) continue
            return ok({
              file: String(ino),
              from,
              to: from + end,
              text: new TextDecoder().decode(buffer.subarray(0, end)),
              writtenAt: mtimeMs,
              more: end > 0 && from + length < size,
            })
          }
        } finally {
          await file.close()
        }
      } catch (error) {
        return isMissing(error) ? ok(null) : failed('read', error)
      }
    },
    async sessions() {
      try {
        const names = await readdir(dir)
        return ok(names.filter((name) => name.endsWith(SUFFIX)).map((name) => name.slice(0, -SUFFIX.length)))
      } catch (error) {
        return isMissing(error) ? ok([]) : failed('list', error)
      }
    },
    async remove(session) {
      const path = fileOf(dir, session)
      if (!path) return ok(undefined)
      try {
        // With it the staged inputs of hooks that were killed before they removed their own.
        const staged = (await readdir(dir)).filter((name) => name.startsWith(`${session}${SUFFIX}.`))
        for (const file of [path, ...staged.map((name) => join(dir, name))]) {
          await unlink(file).catch((error: unknown) => {
            if (!isMissing(error)) throw error
          })
        }
      } catch (error) {
        if (!isMissing(error)) return failed('removal', error)
      }
      return ok(undefined)
    },
  }
}
