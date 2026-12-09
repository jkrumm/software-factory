import type { MachineEntry, MachinesModel } from '@software-factory/contract'
import type { UseQueryResult } from '@tanstack/react-query'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { Facts } from 'basalt-ui/page'
import { ageWords } from '@/lib/age'
import { machineFigure, machineMeaning, resourceReasons, STATE_TONES, STATE_WORDS } from '@/lib/capacity'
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
 * Each machine as available, constrained or off, with what that means for the work: the mini, each step host and the
 * MacBook with its last contact. Which read did not answer yet shows as the list's own state.
 */
export function Resources({ machines, now }: { machines: UseQueryResult<MachinesModel>; now: Date }) {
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
  ]
  // a row's second line never wraps, so a reason stands under the card, whole
  const reasons = resourceReasons(list)
  return (
    <div className="grid min-w-0 content-start gap-3">
      <RowList
        title="Availability"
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
