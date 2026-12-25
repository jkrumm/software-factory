import { readdir } from 'node:fs/promises'

/** The names in a chat's folder, sorted; a chat that never wrote has none. Null: the folder could not be read. */
export async function threadFiles(dir: string): Promise<string[] | null> {
  try {
    return (await readdir(dir)).toSorted()
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null
  }
}
