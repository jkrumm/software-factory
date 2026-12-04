import type { AccountsView, MachineEntry, MachinesModel } from '@software-factory/contract'
import type { UseQueryResult } from '@tanstack/react-query'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { Facts } from 'basalt-ui/page'
import { ageWords } from '@/lib/age'
import {
  accountsOpen,
  machineFigure,
  machineMeaning,
  resourceReasons,
  STATE_TONES,
  STATE_WORDS,
  subscriptionMeaning,
  subscriptionState,
} from '@/lib/capacity'
import { LANGUAGE } from '@/lib/language.gen'

type Item = RowListProps['items'][number]

const verdict = (state: MachineEntry['state']) => ({ tone: STATE_TONES[state], label: STATE_WORDS[state] })

function machineRow(machine: MachineEntry, now: Date): Item {
  const contact =
    machine.lastContactAt === null ? 'never heard' : ageWords(now.getTime() - Date.parse(machine.lastContactAt))
  const figure = machineFigure(machine, contact)
  return {
    key: machine.name,
    label: machine.name,
    detail: machineMeaning(machine),
    status: verdict(machine.state),
    value: figure.value,
    valueDetail: figure.detail,
  }
}

/**
 * Each resource as available, constrained or off, with what that means for the work: the mini, each step host, the
 * MacBook with its last contact, and the subscriptions. Which read did not answer yet shows as the list's own state.
 */
export function Resources({
  machines,
  accounts,
  lane,
  now,
}: {
  machines: UseQueryResult<MachinesModel>
  accounts: UseQueryResult<AccountsView>
  lane: string
  now: Date
}) {
  const view = accounts.data
  const open = view ? accountsOpen(view, lane) : null
  const list = machines.data?.machines ?? []
  const items: Item[] = [
    ...list.map((machine) => machineRow(machine, now)),
    ...(machines.data && list.every((machine) => machine.role === 'factory')
      ? [
          {
            key: 'hosts',
            label: 'Step hosts and MacBook',
            detail: 'None configured.',
            status: verdict('off'),
            value: '–',
          },
        ]
      : []),
    ...(view && open
      ? [
          {
            key: 'subscriptions',
            label: 'Subscriptions',
            detail: subscriptionMeaning(view, lane),
            status: verdict(subscriptionState(view, lane)),
            value: `${open.open} of ${open.total}`,
            valueDetail: 'accounts open',
          },
        ]
      : [
          {
            key: 'subscriptions',
            label: 'Subscriptions',
            detail: accounts.isError ? 'Could not be read.' : 'Being read.',
            value: '–',
          },
        ]),
  ]
  // a row's second line never wraps, so a reason stands under the card, whole
  const reasons = resourceReasons(list, view, lane)
  return (
    <div className="grid min-w-0 gap-3">
      <RowList
        title="Resources"
        info={LANGUAGE.resource}
        phase={machines}
        lines={2}
        bodyRows={Math.max(items.length, 3)}
        items={items}
      />
      {reasons.length > 0 ? <Facts rows={reasons} /> : null}
    </div>
  )
}
