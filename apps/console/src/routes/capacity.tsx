import { createFileRoute } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { filterSlot, spec } from 'basalt-ui/controls'
import { CardGrid } from 'basalt-ui/page'
import { AccountSheet } from '@/components/capacity/account-detail'
import { Details } from '@/components/capacity/detail'
import { LimitCard } from '@/components/capacity/limit'
import { MiniChart } from '@/components/capacity/machines'
import { Resources } from '@/components/capacity/resources'
import { Subscriptions } from '@/components/capacity/subscriptions'
import { Page, PageHeader } from '@/components/page'
import { useWindowKeys } from '@/components/shortcuts'
import { capacityFilters, hoursOf, windowOfHours } from '@/lib/filters'
import { useNow } from '@/lib/now'
import { useAccounts, useCapacityLoop, useMachines, useThroughput } from '@/queries/figures'
import { usePulse } from '@/queries/pulse'
import { useScreen, useScreenNote } from '@/lib/screen'
import { epochLine, THROUGHPUT_WINDOWS, windowName } from '@/lib/throughput'

export const Route = createFileRoute('/capacity')({
  /** `hours` is one of the three windows, `lane` the order the subscriptions show, `account` the open detail. */
  validateSearch: capacityFilters.validateSearch,
  search: { middlewares: capacityFilters.middlewares },
  component: Capacity,
})

/**
 * What holds the factory back and what is left: each resource's state, the likely limit with its figure over time, the
 * machines, one row per subscription, and the details behind them closed. Each part reads on its own and shows its own
 * loading and failure, so one slow read holds up no other.
 */
function Capacity() {
  const [window, setWindow] = useControl(capacityFilters.field.hours)
  const hours = hoursOf(window)
  useWindowKeys(THROUGHPUT_WINDOWS, hours, (next) => setWindow(windowOfHours(next)))
  const [lane] = useControl(capacityFilters.field.lane)
  const now = new Date(useNow(30_000))
  const throughput = useThroughput(hours)
  const machines = useMachines()
  const accounts = useAccounts()
  const pulse = usePulse()
  const loop = useCapacityLoop(Math.max(1, Math.round(hours / 24)))
  const screen = useScreen(throughput)
  const note = useScreenNote(screen, throughput.error)
  const model = throughput.data
  const view = accounts.data
  const chosen = view?.lanes.includes(lane) ? lane : 'bulk'
  return (
    <Page fluid>
      <PageHeader
        title="Capacity"
        note={screen === 'failed' ? note : model ? (epochLine(model) ?? `Over ${windowName(model.hours)}`) : undefined}
        controls={filterSlot([spec(capacityFilters.field.hours, 'Window', { as: 'segmented' })])}
      />
      <div className="grid min-w-0 gap-6 @container">
        <Resources machines={machines} accounts={accounts} lane={chosen} now={now} />
        <CardGrid min="regular">
          <LimitCard pulse={pulse} throughput={throughput} hours={hours} />
          <MiniChart query={throughput} />
        </CardGrid>
        <Subscriptions query={accounts} lane={chosen} now={now} />
        {model ? <Details model={model} loop={loop.data} /> : null}
      </div>
      {view ? <AccountSheet view={view} now={now} /> : null}
    </Page>
  )
}
