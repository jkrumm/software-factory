import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { SLOT_HOME_MARKER, slotHomeOf } from '@software-factory/contract'
import type { SlotHome } from '../../domains/capacity/ports.ts'

/** The switch `factory slot home` writes, read from the deploy-lock directory at each call; no file: not set. */
export const slotHomeReader = (dir: string, now: () => Date) => async (): Promise<SlotHome> => {
  const path = join(dir, SLOT_HOME_MARKER)
  try {
    const [text, { mtime }] = await Promise.all([readFile(path, 'utf8'), stat(path)])
    const read = slotHomeOf(text, now())
    return read !== null && 'until' in read ? { ...read, since: mtime } : read
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    return { unread: error instanceof Error ? error.message : String(error) }
  }
}
