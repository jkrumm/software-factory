import { persisted, useControl } from 'basalt-ui'
import { z } from 'zod'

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

const readingSize = persisted<ReadingSize>('console-reading-size', {
  version: 1,
  initial: 'default',
  schema: z.enum(['smaller', 'default', 'larger']),
})

export function setReadingSize(size: ReadingSize) {
  if (size === 'default') readingSize.reset()
  else readingSize.set(size)
}

/** The reading size, live: a change in this tab or in another one reaches every artifact on the page. */
export function useReadingSize(): ReadingSize {
  const [size] = useControl(readingSize)
  return size
}
