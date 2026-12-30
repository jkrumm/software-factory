import { EmptyState } from 'basalt-ui/page'
import type { WayLost, WayModel } from '@software-factory/contract'
import { linkOptions } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { causeWords, minuteWords, nothingLost, productName, repairWords, restWords, shipWords } from '@/lib/delivery'

function lostRow(line: WayLost, now: number): NonNullable<RowListProps['items']>[number] {
  return {
    key: `${line.cause} ${line.product}`,
    label: causeWords(line),
    detail: `${productName(line.product)}, ${shipWords(line.ships)}`,
    value: minuteWords(line.minutes),
    ...(line.repair
      ? {
          act: {
            label: repairWords(line.repair, now),
            href: navTarget(
              linkOptions({ to: '/issues/$id', params: { id: line.repair.issue.replace('issue_', '') } }),
            ),
          },
        }
      : {}),
    data: { 'data-testid': 'way-lost-line' },
  }
}

/** The minutes that were for nothing, by cause and product, each with the repair filed against it. */
export function Lost({ lost }: { lost: WayModel['lost'] }) {
  const now = useNow(60_000)
  if (nothingLost(lost)) return <EmptyState tier="line" cause="No cause cost a product more than 30 minutes." />
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <RowList size={48} label="Where time was lost" items={lost.lines.map((line) => lostRow(line, now))} />
      {lost.rest.lines > 0 ? (
        <p className="text-xs text-muted-foreground tabular-nums">{restWords(lost.rest)}</p>
      ) : null}
    </div>
  )
}
