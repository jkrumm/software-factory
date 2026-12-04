import type { AccountsView, MachineEntry, MachinesModel } from '@software-factory/contract'
import type { UseQueryResult } from '@tanstack/react-query'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { ageWords } from '@/lib/age'
import {
  accountsOpen,
  machineFigure,
  machineMeaning,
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
  return {
    key: machine.name,
    label: machine.name,
    detail: machineMeaning(machine),
    status: verdict(machine.state),
    value: machineFigure(machine),
    valueDetail: machine.role === 'factory' ? `${machine.steps.running.length} steps` : contact,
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
            detail: 'None is configured: every step runs on the mini.',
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
            detail: accounts.isError ? 'The accounts could not be read.' : 'The accounts are being read.',
            value: '–',
          },
        ]),
  ]
  return (
    <RowList
      title="Resources"
      info={LANGUAGE.resource}
      phase={machines}
      lines={2}
      bodyRows={Math.max(items.length, 3)}
      items={items}
    />
  )
}
