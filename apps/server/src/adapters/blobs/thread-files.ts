import { join } from 'node:path'
import type { ThreadFileStore } from '../../app/thread-files.ts'
import { filePictures } from './pictures.ts'

/** The pictures of messages under the data directory, apart from the blobs, which are backed up. */
export function threadFileStore(dataDir: string): ThreadFileStore {
  const dir = join(dataDir, 'thread-files')
  return { files: filePictures(dir), dir }
}
