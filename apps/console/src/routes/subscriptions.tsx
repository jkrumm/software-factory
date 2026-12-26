import { createFileRoute } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { AccountSheet } from '@/components/capacity/account-detail'
import { PoolChart } from '@/components/capacity/pool-chart'
import { Accounts } from '@/components/capacity/subscriptions'
import { Page, PageHeader } from '@/components/page'
import { subscriptionFilters } from '@/lib/filters'
import { useScreen, useScreenNote } from '@/lib/screen'
import { sentence } from '@/lib/subscriptions'
import { useAccounts } from '@/queries/figures'

export const Route = createFileRoute('/subscriptions')({
  /** `account` is the one whose detail is open. */
  validateSearch: subscriptionFilters.validateSearch,
  search: { middlewares: subscriptionFilters.middlewares },
  component: Subscriptions,
})

/**
 * Whether the accounts last and what would expire: the answer in a sentence, what is left in all as one chart, one row
 * per account soonest reset first, and what ends by itself.
 */
function Subscriptions() {
  const now = new Date(useNow(30_000))
  const accounts = useAccounts()
  const screen = useScreen(accounts)
  const note = useScreenNote(screen, accounts.error)
  const view = accounts.data
  return (
    <Page fluid>
      <PageHeader title="Subscriptions" {...(note ? { note } : {})} />
      <div className="grid min-w-0 gap-8 @container">
        {view ? (
          <p data-testid="subscriptions-answer" className="text-lg font-semibold text-balance">
            {sentence(view, now)}
          </p>
        ) : null}
        <PoolChart query={accounts} now={now} />
        {view ? <Accounts view={view} now={now} /> : null}
      </div>
      {view ? <AccountSheet view={view} now={now} /> : null}
    </Page>
  )
}
