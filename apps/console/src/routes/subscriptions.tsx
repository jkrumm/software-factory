import { createFileRoute } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { AccountSheet } from '@/components/capacity/account-detail'
import { PoolChart } from '@/components/capacity/pool-chart'
import { FirstStop } from '@/components/capacity/short-order'
import { Accounts } from '@/components/capacity/subscriptions'
import { WeekSpend } from '@/components/capacity/week-spend'
import { PageStamp, Part } from '@/components/overview/part'
import { RoomsEdge } from '@/components/overview/rooms'
import { Page, PageHeader } from '@/components/page'
import { useConnection } from '@/lib/connection'
import { subscriptionFilters } from '@/lib/filters'
import { ROOMS } from '@/lib/rooms'
import { answer, withoutForecast } from '@/lib/subscriptions'
import { orderSentence } from '@/lib/short-order'
import { useAccountsReading, useWeekSpendReading } from '@/queries/now'

export const Route = createFileRoute('/subscriptions')({
  /** `account` is the one whose detail is open. */
  validateSearch: subscriptionFilters.validateSearch,
  search: { middlewares: subscriptionFilters.middlewares },
  component: Subscriptions,
})

const [, , ROOM] = ROOMS

/**
 * Whether the accounts last and what would expire: the answer for now, what is left in all as one chart, one row
 * per account soonest reset first, and beside them the offers and what ends by itself. Each part grows old with its reading.
 */
function Subscriptions() {
  const clock = new Date(useNow(30_000))
  const { reading, note } = useAccountsReading()
  const { label } = useConnection()
  const spend = useWeekSpendReading()
  // an old answer speaks of the time it was read, not of now
  const now = reading.state === 'old' && reading.readAt ? new Date(reading.readAt) : clock
  return (
    <Page fluid>
      <PageHeader title={ROOM.name} {...(note ? { note } : {})} />
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
          <RoomsEdge here={ROOM} />
          <PageStamp reading={reading} way={label} />
        </div>
        <Part name="answer" reading={reading} height={52}>
          {(view, { old }) => {
            const said = answer(old ? withoutForecast(view) : view, now)
            const order = view.short_order?.on ? orderSentence(view.short_order.order) : null
            return (
              <div className="grid gap-1">
                <p data-testid="subscriptions-answer" className="text-2xl font-semibold text-balance">
                  {said.head}
                </p>
                {said.under || order ? (
                  <p data-testid="subscriptions-unused" className="text-sm text-muted-foreground">
                    {[said.under, order].filter(Boolean).join(' ')}
                  </p>
                ) : null}
                {old ? null : <FirstStop view={view} now={now} />}
              </div>
            )
          }}
        </Part>
        <Part name="accounts" reading={reading} height={480} className="grid @container">
          {(view, { old }) => (
            <Accounts
              view={old ? withoutForecast(view) : view}
              now={now}
              old={old}
              chart={
                <Part name="pool" reading={reading} height={264} stamp={false}>
                  {(read) => <PoolChart view={read} now={now} old={old} />}
                </Part>
              }
            />
          )}
        </Part>
        <Part name="spend" reading={spend} height={96} className="@container">
          {(model) => <WeekSpend model={model} now={now} />}
        </Part>
      </div>
      <AccountSheet reading={reading} now={now} />
    </Page>
  )
}
