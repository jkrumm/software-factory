import { stat } from 'node:fs/promises'

/** Whether a path is a directory now; one that cannot be looked at is not there. */
export const directoryThere = (path: string): Promise<boolean> =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  )
