import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ReadingStore } from '../../kernel/stored-readings.ts'

/** The stored readings, one file a name under `<data dir>/readings`; each is written whole beside and moved over. */
export function readingFiles(dataDir: string): ReadingStore {
  const dir = join(dataDir, 'readings')
  const fileOf = (name: string) => join(dir, `${name}.json`)
  return {
    async load(name) {
      try {
        return await readFile(fileOf(name), 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
    },
    async save(name, text) {
      await mkdir(dir, { recursive: true })
      await writeFile(`${fileOf(name)}.tmp`, text)
      await rename(`${fileOf(name)}.tmp`, fileOf(name))
    },
  }
}
