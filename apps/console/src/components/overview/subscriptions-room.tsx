import { useNow } from 'basalt-ui'
import { AccountSheet } from '@/components/capacity/account-detail'
import { PoolChart } from '@/components/capacity/pool-chart'
import { FirstStop } from '@/components/capacity/short-order'
import { Accounts } from '@/components/capacity/subscriptions'
import { WeekSpend } from '@/components/capacity/week-spend'
import { HeadPart, Part } from '@/components/overview/part'
import { RoomHead } from '@/components/overview/rooms'
import { Page } from '@/components/page'
import { ROOMS } from '@/lib/rooms'
import { answer, withoutForecast } from '@/lib/subscriptions'
import { orderSentence } from '@/lib/short-order'
import { useAccountLinesReading, useAccountsReading, useWeekSpendReading } from '@/queries/now'

const [, , ROOM] = ROOMS

/**
 * Whether the accounts last and what would expire: the answer for now, the used share of each week as one chart, one row
 * per account soonest reset first, and beside them the offers and what ends by itself. Each part grows old with its reading.
 */
export function SubscriptionsRoom() {
  const clock = new Date(useNow(30_000))
  const { reading, note } = useAccountsReading()
  const lines = useAccountLinesReading()
  const spend = useWeekSpendReading()
  // an old answer speaks of the time it was read, not of now
  const now = reading.state === 'old' && reading.readAt ? new Date(reading.readAt) : clock
  const head = (
    <HeadPart name="answer" testId="subscriptions-answer" reading={reading}>
      {(view, { old }) => {
        const said = answer(old ? withoutForecast(view) : view, now)
        const order = view.short_order?.on ? orderSentence(view.short_order.order) : null
        return {
          sentence: said.head,
          facts:
            said.under || order
              ? [
                  <span key="unused" data-testid="subscriptions-unused">
                    {[said.under, order].filter(Boolean).join(' ')}
                  </span>,
                ]
              : [],
        }
      }}
    </HeadPart>
  )
  return (
    <Page>
      <RoomHead here={ROOM} reading={reading} answer={head} {...(note ? { note } : {})}>
        <div className="flex min-w-0 flex-col gap-4">
          <Part name="news" reading={reading} height={0} stamp={false}>
            {(view, { old }) => (old ? null : <FirstStop view={view} now={now} />)}
          </Part>
          <Part name="accounts" reading={reading} height={480} className="grid @container">
            {(view, { old }) => (
              <Accounts
                view={old ? withoutForecast(view) : view}
                now={now}
                old={old}
                chart={(shown, figures) => (
                  <Part name="pool" reading={lines} height={264} stamp={false}>
                    {(read, lineState) => (
                      <PoolChart view={view} lines={read} shown={shown} figures={figures} old={old || lineState.old} />
                    )}
                  </Part>
                )}
              />
            )}
          </Part>
          <Part name="spend" reading={spend} height={96} className="@container">
            {(model) => <WeekSpend model={model} now={now} />}
          </Part>
        </div>
        <AccountSheet reading={reading} now={now} />
      </RoomHead>
    </Page>
  )
}
