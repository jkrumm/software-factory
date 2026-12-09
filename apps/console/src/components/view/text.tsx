import { DegradedBlock } from './degraded'
import type { BlockOf } from '@/lib/view'

/** Prose, as paragraphs: a blank line starts the next. */
export function TextBlock({ block }: { block: BlockOf<'Text'> }) {
  if (block.text === undefined) return <DegradedBlock block={block} />
  const paragraphs = block.text.split(/\n{2,}/).filter((part) => part.trim() !== '')
  return (
    <div className="flex max-w-prose flex-col gap-3 text-sm text-pretty">
      {paragraphs.map((paragraph) => (
        <p key={paragraph}>{paragraph}</p>
      ))}
    </div>
  )
}
