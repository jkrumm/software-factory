import type { ResolvedBlock } from '@software-factory/contract'
import { Section } from 'basalt-ui/page'
import { RowsTable } from './rows-table'

/** The words of a binding's status, for the line under the title. */
const STATUS_WORDS = { no_such_path: 'the path gives nothing to draw', read_failed: 'the read failed' } as const

/**
 * A block with a binding that did not resolve: the plain table the server sent, only what was read, and which
 * bindings did not and why. A gap shows as a gap, never as a figure.
 */
export function DegradedBlock({ block }: { block: ResolvedBlock }) {
  const failed = block.bindings.filter((binding) => binding.status !== 'ok')
  const title = block.title ?? block.block
  const table = block.table
  return (
    <div data-block-status="degraded" className="flex flex-col gap-3">
      {table ? (
        <RowsTable id={`view-degraded-${title}`} title={title} columns={table.columns} rows={table.rows} />
      ) : (
        <Section title={title}>{null}</Section>
      )}
      <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
        {failed.map((binding) => (
          <li key={`${binding.label}:${binding.read}:${binding.path}`}>
            {binding.label} ({binding.read}
            {binding.path ? `, ${binding.path}` : ''}): {binding.status === 'ok' ? '' : STATUS_WORDS[binding.status]}
            {binding.detail ? ` — ${binding.detail}` : ''}
          </li>
        ))}
      </ul>
    </div>
  )
}
