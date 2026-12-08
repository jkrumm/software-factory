import { type OwnerLoad, THRESHOLDS } from '@software-factory/contract'
import { loadWords } from '@/lib/needs'

/** The owner's own load, the two figures of the KPIs behind his list, one line above it. */
export function OwnerLoadLine({ load }: { load: OwnerLoad }) {
  const words = loadWords(load)
  return (
    // oxlint-disable-next-line basalt/primitive-bypass -- one quiet line of two figures, each running on into its target; Facts sets label and value in grid columns and StatGroup draws figure cards; upstream:5798
    <dl aria-label={`Your load, last ${load.days} days`} className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <dt className="text-muted-foreground">Last {load.days} days: your acts per 100 shipped Issues</dt>
        <dd className="font-medium tabular-nums">{words.acts}</dd>
        <dd className="text-muted-foreground">target {THRESHOLDS.kpis.owner_acts.max}</dd>
        <dd className="text-muted-foreground">
          · {words.neededHim}, target {THRESHOLDS.ownerNeededHimShare * 100}%
        </dd>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <dt className="text-muted-foreground">Errands per day</dt>
        <dd className="font-medium tabular-nums">{words.errands}</dd>
        <dd className="text-muted-foreground">target {THRESHOLDS.kpis.errands_reached.max}</dd>
      </div>
    </dl>
  )
}
