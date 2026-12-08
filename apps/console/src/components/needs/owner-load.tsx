import { type OwnerLoad, THRESHOLDS } from '@software-factory/contract'
import { Facts } from 'basalt-ui/page'
import { loadWords } from '@/lib/needs'

/** A figure with the words of its target running on from it. */
const figure = (value: string, target: string) => (
  <>
    {value} <span className="font-normal text-muted-foreground">{target}</span>
  </>
)

/** The owner's own load, the two figures of the KPIs behind his list, one line above it. */
export function OwnerLoadLine({ load }: { load: OwnerLoad }) {
  const words = loadWords(load)
  return (
    <Facts
      layout="inline"
      rows={[
        {
          label: `Last ${load.days} days: your acts per 100 shipped Issues`,
          value: figure(
            words.acts,
            `target ${THRESHOLDS.kpis.owner_acts.max} · ${words.neededHim}, target ${THRESHOLDS.ownerNeededHimShare * 100}%`,
          ),
        },
        { label: 'Errands per day', value: figure(words.errands, `target ${THRESHOLDS.kpis.errands_reached.max}`) },
      ]}
    />
  )
}
