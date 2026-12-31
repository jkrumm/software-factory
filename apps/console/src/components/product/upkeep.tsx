import { Link } from '@tanstack/react-router'
import { DividedItem, DividedList, Section } from 'basalt-ui/page'
import { Status } from 'basalt-ui/ui/status'
import { issueNumber, kpiLabel, kpiValue, STATUS } from '@/lib/throughput'
import { useThroughput } from '@/queries/figures'

/** The findings are the loop's ledger whatever the window; the read asks for one. */
const HOURS = 336

/** What the upkeep loop filed for this repo, with the figure before and after. Nothing filed: nothing drawn. */
export function Upkeep({ repo }: { repo: string }) {
  const query = useThroughput(HOURS)
  if (query.isError && !query.data)
    return <p className="text-sm text-muted-foreground">The upkeep findings could not be read.</p>
  const found = query.data?.improvements.filter((finding) => finding.project === repo) ?? []
  if (found.length === 0) return null
  return (
    <Section title="Upkeep findings">
      <DividedList>
        {found.map((finding) => {
          const status = STATUS[finding.status]
          const measures =
            finding.subject === '*' ? kpiLabel(finding.kpi) : `${kpiLabel(finding.kpi)}, ${finding.subject}`
          const after = finding.after === null ? null : kpiValue(finding.kpi, finding.after)
          return (
            <DividedItem key={finding.id}>
              <div className="flex min-w-0 flex-col gap-0.5 text-sm">
                <span className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2">
                  <span className="min-w-0 font-medium break-words">{measures}</span>
                  <Status tone={status?.tone ?? 'neutral'}>{status?.label ?? finding.status}</Status>
                </span>
                <span className="text-muted-foreground tabular-nums">
                  {kpiValue(finding.kpi, finding.before)} before, target {kpiValue(finding.kpi, finding.target)}
                  {after === null ? '' : `, ${after} after`}
                </span>
                {finding.issue === null ? null : (
                  <Link
                    to="/issues/$id"
                    params={{ id: issueNumber(finding.issue) }}
                    className="self-start rounded-sm underline focus-ring"
                  >
                    Change #{issueNumber(finding.issue)}
                  </Link>
                )}
              </div>
            </DividedItem>
          )
        })}
      </DividedList>
    </Section>
  )
}
