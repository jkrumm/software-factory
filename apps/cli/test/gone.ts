import { lstat } from 'node:fs/promises'

/** True when nothing stands at the path. A lock is a symlink to a pid, so `Bun.file().exists()` is false for a held one too. */
export const gone = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => false,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return true
      throw error
    },
  )
