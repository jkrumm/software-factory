import type { NeedDefaulted } from '@software-factory/contract'
import { linkOptions } from '@tanstack/react-router'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { infoOf } from '@/components/kit'
import { issueNumber } from '@/lib/needs'

/** The defaults the factory took on a gate of an open Issue: nothing is asked, but each can be overruled. */
export function DefaultedList({ lines }: { lines: readonly NeedDefaulted[] }) {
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
          href: navTarget(linkOptions({ to: '/issues/$id', params: { id: issueNumber(line.issue) } })),
        }))}
      />
    </section>
  )
}
