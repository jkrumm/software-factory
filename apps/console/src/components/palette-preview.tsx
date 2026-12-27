import { Marked, type PaletteRow } from 'basalt-ui/shell'
import { format } from '@/lib/format'
import { linesAround, type PreviewFacts } from '@/lib/palette-preview'
import { useArtifact, useIssue } from '@/queries/detail'

/** The highlighted row beside the list: its title, product, plan, age and the lines around the word. */
export function PalettePreview({
  row,
  query,
  facts,
}: {
  row: Pick<PaletteRow, 'title' | 'detail'>
  query: string
  facts: PreviewFacts
}) {
  const found = useArtifact(facts.artifact ?? '', undefined, facts.artifact !== undefined)
  const document = found.data
  const read = useIssue(facts.issue ?? '', facts.issue !== undefined)
  const filed = read.data?.triage.map((signal) => signal.text).join('\n\n') ?? ''
  const title = facts.title ?? document?.artifact.title ?? row.title
  const at = facts.at ?? document?.artifact.latestRevisionAt ?? document?.artifact.createdAt
  const meta = [
    facts.product,
    facts.plan ?? read.data?.plan?.split('/').at(-1),
    at === undefined ? undefined : format.relative(new Date(at)),
  ]
    .filter(Boolean)
    .join(' · ')
  // the heading repeats the title above
  const text = document
    ? linesAround(document.content, document.artifact.format, query)
    : linesAround(filed, 'markdown', query)
  const around = text.filter((line) => line !== title)
  const fallback = facts.words ?? row.detail
  const lines = around.length > 0 ? around : fallback ? [fallback] : []
  return (
    <div className="flex flex-col gap-2 pb-2">
      <p className="font-medium text-foreground">
        <Marked text={title} query={query} />
      </p>
      {meta === '' ? null : <p className="text-xs text-muted-foreground">{meta}</p>}
      {facts.comment === undefined ? null : (
        <p className="text-foreground">
          <Marked text={facts.comment} query={query} />
        </p>
      )}
      {lines.map((line, index) => (
        // the lines of one document never reorder
        <p key={index} className="text-muted-foreground">
          <Marked text={line} query={query} />
        </p>
      ))}
      {found.isError || read.isError ? <p className="text-xs text-muted-foreground">The text did not load.</p> : null}
    </div>
  )
}
