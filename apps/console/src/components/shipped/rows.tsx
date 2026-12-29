import type { ShippedLine } from '@software-factory/contract'
import { linkOptions } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { agoWords } from '@/lib/issue'
import { webAddress } from '@/lib/shipped'

/** One change: its title, which opens it in the panel, its picture, when, and the address to look at. */
function rowOf(line: ShippedLine, now: number): NonNullable<RowListProps['items']>[number] {
  const number = line.issue.replace('issue_', '')
  const address = webAddress(line.look)
  return {
    key: line.issue,
    label: line.title,
    detail: [line.product, line.plan].filter(Boolean).join(' · '),
    value: agoWords(line.at, now),
    href: navTarget(linkOptions({ to: '/issues/$id', params: { id: number } })),
    ...(line.picture ? { picture: `/v1/issues/${number}/picture` } : {}),
    ...(address
      ? { act: { label: 'Look', onClick: () => window.open(address, '_blank', 'noopener,noreferrer') } }
      : {}),
  }
}

/** The changes as rows, newest first; `label` names the list under a heading that exists. */
export function ShippedRows({ lines, label }: { lines: readonly ShippedLine[]; label: string }) {
  const now = useNow(60_000)
  return (
    <RowList
      size={lines.some((line) => line.picture) ? 72 : 48}
      label={label}
      items={lines.map((line) => rowOf(line, now))}
    />
  )
}
