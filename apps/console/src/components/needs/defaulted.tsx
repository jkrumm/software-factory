import type { NeedDefaulted } from '@software-factory/contract'
import { linkOptions } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { infoOf } from '@/components/kit'
import { issueNumber } from '@/lib/needs'

/** What "Settled without you" reads back to; an older default is overruled at its Issue. */
const SETTLED_MS = 7 * 86_400_000

/**
 * The defaults the factory took on a gate of an open Issue: nothing is asked, but each can be overruled. A line leads to
 * "Settled without you", where its other answers are one press away.
 */
export function DefaultedList({ lines }: { lines: readonly NeedDefaulted[] }) {
  const now = useNow(60_000)
  if (lines.length === 0) return null
  return (
    <section aria-label="Taken by default" className="min-w-0">
      <RowList
        title="Taken by default"
        subtitle={String(lines.length)}
        info={infoOf('gate')}
        headingLevel={3}
        lines={2}
        separator="hairline"
        bodyRows={lines.length}
        items={lines.map((line): RowListProps['items'][number] => ({
          key: line.id,
          label: line.question,
          detail: `${line.answer} (${line.id})`,
          detailLines: 'all',
          href:
            now - Date.parse(line.at) < SETTLED_MS
              ? navTarget(linkOptions({ to: '/yours', hash: 'settled' }))
              : navTarget(linkOptions({ to: '/issues/$id', params: { id: issueNumber(line.issue) } })),
        }))}
      />
    </section>
  )
}
