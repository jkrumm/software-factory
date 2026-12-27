import { readdir, realpath, stat } from 'node:fs/promises'
import { sep } from 'node:path'
import { err, ok, type Result } from '../../kernel/result.ts'

/** The names in a chat's folder, sorted; a chat that never wrote has none. Null: the folder could not be read. */
export async function threadFiles(dir: string): Promise<string[] | null> {
  try {
    return (await readdir(dir)).toSorted()
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null
  }
}

/** A folder's real path; one that is not there holds nothing. */
const real = (path: string): Promise<string | null> => realpath(path).catch(() => null)

/**
 * The bytes of a file that lies inside one of `roots` once every link is followed, and is at most `maxBytes`; else why
 * it is not read, in words.
 */
export async function readWithin(
  path: string,
  roots: readonly string[],
  maxBytes: number,
): Promise<Result<Uint8Array, string>> {
  const found = await real(path)
  if (found === null) return err('there is no such file')
  const inside = await Promise.all(roots.map(real))
  if (!inside.some((root) => root !== null && found.startsWith(`${root}${sep}`)))
    return err("the file is outside your checkout and your chat's folder (FACTORY_THREAD_DIR)")
  const info = await stat(found)
  if (!info.isFile()) return err('it is no file')
  if (info.size > maxBytes) return err(`the file is larger than ${Math.round(maxBytes / (1024 * 1024))} MB`)
  return ok(await Bun.file(found).bytes())
}
