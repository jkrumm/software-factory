// fallow-ignore-file unused-file -- unmounted from the Pulse; row wv-pulse-clean deletes it
import type { FlowModel, PulseModel } from '@software-factory/contract'
import { linkOptions } from '@tanstack/react-router'
import { RowList, type QueryStateLike } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { ageShort, oldestRows } from '@/lib/pulse-page'

/** The three oldest waits and holds; a drain is one row however many Issues it holds. */
export function OldestCard({
  pulse,
  flow,
  query,
  now,
}: {
  pulse?: PulseModel
  flow?: FlowModel
  query: QueryStateLike
  now: number
}) {
  const rows = pulse && flow ? oldestRows(pulse, flow) : []
  return (
    <div data-testid="pulse-oldest" className="grid min-w-0">
      <RowList
        title="Oldest waits"
        headingLevel={2}
        phase={query}
        lines={2}
        bodyRows={3}
        separator="hairline"
        empty={{ cause: 'No started Issue waits and nothing is held.', when: () => rows.length === 0 }}
        items={rows.map((row) => ({
          key: row.key,
          label: row.number === null ? row.title : `#${row.number} ${row.title}`,
          ...(row.repo ? { meta: row.noSetter ? `${row.repo}, set by no one on record` : row.repo } : {}),
          // a drain nobody set says so beside its project; the line under it is what ends it
          detail: row.noSetter && row.release ? `To release: ${row.release}` : row.detail,
          value: ageShort(row.since, now),
          href:
            row.number === null
              ? navTarget(linkOptions({ to: '/work', search: { state: 'held' } as never }))
              : navTarget(linkOptions({ to: '/issues/$id', params: { id: String(row.number) } })),
        }))}
      />
    </div>
  )
}
