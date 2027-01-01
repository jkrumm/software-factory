import { linkOptions } from '@tanstack/react-router'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { Section } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { issueNumber, kpiLabel, kpiValue, STATUS } from '@/lib/throughput'
import { useThroughput } from '@/queries/figures'

/** The findings are the loop's ledger whatever the window; the read asks for one. */
const HOURS = 336

type Row = NonNullable<RowListProps['items']>[number]

/** What the upkeep loop filed for this repo, with the figure before and after. Nothing filed: nothing drawn. */
export function Upkeep({ repo }: { repo: string }) {
  const query = useThroughput(HOURS)
  if (query.isError && !query.data)
    return <p className="text-sm text-muted-foreground">The upkeep findings could not be read.</p>
  const found = query.data?.improvements.filter((finding) => finding.project === repo) ?? []
  if (found.length === 0) return null
  return (
    <Section title="Upkeep findings">
      <RowList
        size={48}
        label="Upkeep findings"
        items={found.map((finding): Row => {
          const status = STATUS[finding.status]
          const measures =
            finding.subject === '*' ? kpiLabel(finding.kpi) : `${kpiLabel(finding.kpi)}, ${finding.subject}`
          const after = finding.after === null ? null : kpiValue(finding.kpi, finding.after)
          const figures = `${kpiValue(finding.kpi, finding.before)} before, target ${kpiValue(finding.kpi, finding.target)}`
          const number = finding.issue === null ? null : issueNumber(finding.issue)
          const item = {
            key: finding.id,
            label: measures,
            detail: `${status?.label ?? finding.status} · ${figures}${after === null ? '' : `, ${after} after`}`,
            ...(status?.tone === 'warn' || status?.tone === 'bad' ? { tone: status.tone } : {}),
          }
          return number === null
            ? item
            : {
                ...item,
                value: `#${number}`,
                href: navTarget(linkOptions({ to: '/issues/$id', params: { id: number } })),
              }
        })}
      />
    </Section>
  )
}
