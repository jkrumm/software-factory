import { useControl, useNow } from 'basalt-ui'
import type { WayModel } from '@software-factory/contract'
import type { ReactNode } from 'react'
import { AgentsSection } from '@/components/fast/agents'
import { changesSummary, FactoryChanges, useFactoryChanges } from '@/components/fast/changes'
import { Lost } from '@/components/fast/lost'
import { Runway } from '@/components/fast/runway'
import { FrictionPanel, Targets, useTargetsSummary } from '@/components/fast/targets'
import { TwiceSection } from '@/components/fast/twice'
import { Fold } from '@/components/kit'
import { Part } from '@/components/overview/part'
import { Building } from '@/components/pulse/building'
import { Done } from '@/components/pulse/done'
import { Later } from '@/components/pulse/later'
import { Paused } from '@/components/pulse/paused'
import { type FastFold, fastFilters } from '@/lib/filters'
import { useTwiceReading } from '@/queries/now'

/** One fold of the page: its body is drawn, and reads, only while it is open. */
function AddressFold({
  fold,
  title,
  summary,
  children,
}: {
  fold: Exclude<FastFold, ''>
  title: string
  summary?: ReactNode
  children: ReactNode
}) {
  const [open, setOpen] = useControl(fastFilters.field.open)
  return (
    <div data-testid={`fast-fold-${fold}`}>
      <Fold
        title={title}
        {...(summary === undefined ? {} : { summary })}
        open={open === fold}
        onOpenChange={(next) => setOpen(next ? fold : '')}
      >
        {open === fold ? children : null}
      </Fold>
    </div>
  )
}

/** Done twice: the share of the last 7 days that needed a fix, and the products that carry it. */
function Twice() {
  const [pairs, setPairs] = useControl(fastFilters.field.pairs)
  const reading = useTwiceReading('7d')
  return (
    <Part name="twice" reading={reading} height={120}>
      {(value) => <TwiceSection twice={value} open={pairs} onOpen={setPairs} />}
    </Part>
  )
}

/**
 * What stands folded under the two questions: the targets, what changes to the factory brought, the wasted work, and until
 * the product pages hold them, how long the queued work lasts and the plans.
 */
export function Folds({ model }: { model: WayModel | null }) {
  const now = useNow(30_000)
  const changes = useFactoryChanges()
  const targets = useTargetsSummary()
  return (
    <div className="flex min-w-0 flex-col">
      <AddressFold fold="targets" title="Targets" summary={targets}>
        <Targets />
      </AddressFold>
      <AddressFold fold="changes" title="Factory changed" summary={changesSummary(changes)}>
        <FactoryChanges reading={changes} />
      </AddressFold>
      <AddressFold fold="wasted" title="Wasted work">
        <div className="grid min-w-0 items-start gap-8 @wide:grid-cols-2">
          {model ? <Lost lost={model.lost} /> : null}
          <Twice />
          <FrictionPanel />
        </div>
        <div className="pt-8">
          <AgentsSection />
        </div>
      </AddressFold>
      <AddressFold fold="runway" title="How long the work lasts">
        <Runway />
      </AddressFold>
      <AddressFold fold="plans" title="Plans">
        <div className="flex min-w-0 flex-col gap-3">
          <Paused />
          <Building now={now} />
          <Done now={now} />
          <Later />
        </div>
      </AddressFold>
    </div>
  )
}
