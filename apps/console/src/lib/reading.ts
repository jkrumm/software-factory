import { persisted, useControl } from 'basalt-ui'
import { z } from 'zod'
import { adoptStored } from './adopt-stored.ts'

/**
 * The reading size of a rendered artifact, Markdown and HTML alike: smaller, default, larger, remembered per browser. The
 * body size is in px; the measure is the line length the document column is held to.
 */
export type ReadingSize = 'smaller' | 'default' | 'larger'

export const READING_SIZES: readonly ReadingSize[] = ['smaller', 'default', 'larger']
export const READING_PX: Record<ReadingSize, number> = { smaller: 16, default: 18, larger: 20 }
export const READING_LABEL: Record<ReadingSize, string> = {
  smaller: 'Smaller text',
  default: 'Default text size',
  larger: 'Larger text',
}

const isSize = (value: unknown): value is ReadingSize => READING_SIZES.includes(value as ReadingSize)

const readingSize = persisted<ReadingSize>('console-reading-size', {
  version: 1,
  initial: 'default',
  schema: z.enum(['smaller', 'default', 'larger']),
})
adoptStored(readingSize, 'console-reading-size', (raw) => (isSize(raw) ? raw : undefined))

/** The HTML pages he had fill the window, the last ones. */
const filled = persisted<string[]>('console-fill-window', { version: 1, initial: [], schema: z.array(z.string()) })

export function useFilled(id: string): [boolean, (on: boolean) => void] {
  const [ids] = useControl(filled)
  const rest = ids.filter((one) => one !== id)
  return [ids.includes(id), (on) => filled.set(on ? [...rest, id].slice(-100) : rest)]
}

/** The default is stored too, so a choice once made is never read again from the key it had before. */
export function setReadingSize(size: ReadingSize) {
  readingSize.set(size)
}

/** The reading size, live: a change in this tab or in another one reaches every artifact on the page. */
export function useReadingSize(): ReadingSize {
  const [size] = useControl(readingSize)
  return size
}
