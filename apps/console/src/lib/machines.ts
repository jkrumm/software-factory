import type { MachineEntry, MachinesModel, MachineUse, MachineUseModel, MiniCause } from '@software-factory/contract'
import tokens from '../basalt.tokens.ts'
import { STATE_TONES, STATE_WORDS } from './capacity.ts'
import { windowName } from './throughput.ts'

// The words of the Machines section: who does the test work, how it moved and what still runs on the mini.

export const PRESENCE_WORDS: Record<NonNullable<MachineEntry['presence']>, string> = {
  in_use: 'In use',
  idle: 'Idle',
  away: 'Away',
  off: 'Off',
}

/** The words for what kept work on the mini, in the reader's words. */
export const CAUSE_WORDS: Record<MiniCause, string> = {
  needs_mini: 'Needs something only the mini has',
  not_recognised: 'Command not recognised',
  not_admitted: 'Project not set up for other machines',
  no_room_or_away: 'Others were full or away',
  held_after_red: 'Kept here after a red run',
  quick_lane: 'Too short to send away',
  mini_free: 'The mini had room',
  other: 'Other reasons',
}

const COLORS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'] as const

/** A machine's colour by its place in the list, the mini first: the same wherever the machine is drawn. */
export const machineColor = (index: number) => tokens.series.console[COLORS[index % COLORS.length] ?? 's1']

export const hoursText = (hours: number): string => `${hours >= 10 ? Math.round(hours) : Math.round(hours * 10) / 10} h`

export const totalCpuHours = (model: MachineUseModel): number => model.machines.reduce((sum, m) => sum + m.cpuHours, 0)

/** "Over 7 days the mini did 72 % of the test work, vps 20 % and macbook 8 %." */
export function shareSentence(model: MachineUseModel): string {
  const over = `Over ${windowName(model.hours)}`
  const parts = model.machines
    .filter((m) => m.cpuSharePct !== null)
    .map((m) => ({ name: m.name === 'mini' ? 'the mini' : m.name, share: `${Math.round(m.cpuSharePct ?? 0)} %` }))
  const [first, ...rest] = parts
  if (!first) return `${over} no test work was measured.`
  const tail = rest.map((p) => `${p.name} ${p.share}`)
  const last = tail.pop()
  const others = last === undefined ? '' : tail.length === 0 ? ` and ${last}` : `, ${tail.join(', ')} and ${last}`
  return `${over} ${first.name} did ${first.share} of the test work${others}.`
}

export interface WorkRow {
  key: string
  label: string
  detail: string
  status: { tone: 'good' | 'warn' | 'neutral'; label: string }
  value: string
  valueDetail: string
}

/** The MacBook says in use, idle, away or off; any other machine whether it is available. */
function statusOf(machine: MachineEntry): WorkRow['status'] {
  if (machine.presence === null) return { tone: STATE_TONES[machine.state], label: STATE_WORDS[machine.state] }
  const there = machine.presence === 'in_use' || machine.presence === 'idle'
  const tone = !there ? 'neutral' : machine.state === 'constrained' ? 'warn' : 'good'
  return { tone, label: PRESENCE_WORDS[machine.presence] }
}

/** One row a machine: steps now of the slots offered, red runs and, when it takes none, when it last answered. */
export function workRows(
  machines: MachinesModel,
  use: MachineUseModel | undefined,
  ago: (at: string) => string,
): WorkRow[] {
  return machines.machines.map((machine) => {
    const own: MachineUse | undefined = use?.machines.find((m) => m.name === machine.name)
    const { running, slots } = machine.steps
    const steps =
      slots === null
        ? `${running.length} ${running.length === 1 ? 'step' : 'steps'} now`
        : `${running.length} of ${slots} steps now`
    const gone = machine.state === 'off'
    const seen = machine.lastContactAt === null ? 'never heard' : `seen ${ago(machine.lastContactAt)}`
    const red = own === undefined ? null : `${own.redRuns} red ${own.redRuns === 1 ? 'run' : 'runs'}`
    return {
      key: machine.name,
      label: machine.name,
      detail: [gone ? seen : steps, red].filter((part) => part !== null).join(' · '),
      status: statusOf(machine),
      value: own === undefined ? '–' : `${hoursText(own.cpuHours)} CPU`,
      valueDetail: own === undefined || own.cpuSharePct === null ? '–' : `${Math.round(own.cpuSharePct)} % share`,
    }
  })
}
