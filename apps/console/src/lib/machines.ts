import {
  MACBOOK,
  type MachineEntry,
  type MachinesModel,
  type MachineUse,
  type MachineUseModel,
  type MiniCause,
  OWNER_WORDS,
} from '@software-factory/contract'
import tokens from '../basalt.tokens.ts'
import { STATE_TONES, STATE_WORDS } from './capacity.ts'
import { hoursWords, windowName } from './throughput.ts'

// The words of the Machines section: who does the test work, how it moved and what still runs on the mini.

const PRESENCE_WORDS: Record<NonNullable<MachineEntry['presence']>, string> = {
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
  waited_for_host: 'Waited for another machine first',
  quick_lane: 'Too short to send away',
  mini_free: 'The mini had room',
  other: 'Other reasons',
}

const COLORS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'] as const

/** A machine's colour by its place in the list, the mini first: the same wherever the machine is drawn. */
export const machineColor = (index: number) => tokens.series.console[COLORS[index % COLORS.length] ?? 's1']

export const totalCpuHours = (model: MachineUseModel): number => model.machines.reduce((sum, m) => sum + m.cpuHours, 0)

const KNOWN_WORDS = new Set([...Object.values(OWNER_WORDS), MACBOOK])

/**
 * What a machine is called on screen. The one in runner mode (it alone has a presence) is his MacBook, whatever the
 * settings call it; a machine neither rule knows keeps its own name.
 */
export function machineWords(machines: readonly MachineEntry[] = []): (name: string) => string {
  const macbooks = new Set(machines.filter((m) => m.presence !== null).map((m) => m.name))
  return (name) => (macbooks.has(name) ? MACBOOK : (OWNER_WORDS[name] ?? name))
}

/** "Over 7 days the mini did 72 % of the test work, the VPS 20 % and the MacBook 8 %." */
export function shareSentence(model: MachineUseModel, word: (name: string) => string): string {
  const over = `Over ${windowName(model.hours)}`
  const parts = model.machines
    .filter((m) => m.cpuSharePct !== null)
    .map((m) => {
      const name = word(m.name)
      return { name: KNOWN_WORDS.has(name) ? `the ${name}` : name, share: `${Math.round(m.cpuSharePct ?? 0)}\u00a0%` }
    })
  const [first, ...rest] = parts
  if (!first) return `${over} no test work was measured.`
  const tail = rest.map((p) => `${p.name} ${p.share}`)
  const last = tail.pop()
  const others = last === undefined ? '' : tail.length === 0 ? ` and ${last}` : `, ${tail.join(', ')} and ${last}`
  return `${over} ${first.name} did ${first.share} of the test work${others}.`
}

/** Why a machine is not simply available, whole: each constrained or off machine's reason. */
export function resourceReasons(machines: readonly MachineEntry[]): { label: string; value: string }[] {
  const word = machineWords(machines)
  return machines.flatMap((m) =>
    m.state === 'available' || m.reason === null ? [] : [{ label: word(m.name), value: m.reason }],
  )
}

export interface WorkRow {
  key: string
  label: string
  detail: string
  /** the line wraps on a phone, where leads, steps and red runs do not fit beside the state */
  detailLines: 2
  status: { tone: 'good' | 'warn' | 'neutral'; label: string }
  value: string
}

/** The MacBook says in use, idle, away or off; any other machine whether it is available. */
function statusOf(machine: MachineEntry): WorkRow['status'] {
  if (machine.presence === null) return { tone: STATE_TONES[machine.state], label: STATE_WORDS[machine.state] }
  const there = ['in_use', 'idle'].includes(machine.presence)
  const tone = !there ? 'neutral' : machine.state === 'constrained' ? 'warn' : 'good'
  return { tone, label: PRESENCE_WORDS[machine.presence] }
}

/** "2 of 2 leads", "3 leads" with no ceiling stated, null for a machine that takes none. */
function leadWords(seats: MachineEntry['leadSeats']): string | null {
  if (seats === null) return null
  const { running, atMost } = seats
  if (atMost !== null) return `${running} of ${atMost} leads`
  return `${running} ${running === 1 ? 'lead' : 'leads'}`
}

/** One row a machine: its leads, steps now of the slots offered, its red runs and when it takes none its last answer. */
export function workRows(
  machines: MachinesModel,
  use: MachineUseModel | undefined,
  ago: (at: string) => string,
): WorkRow[] {
  const word = machineWords(machines.machines)
  return machines.machines.map((machine) => {
    const own: MachineUse | undefined = use?.machines.find((m) => m.name === machine.name)
    const { running, slots } = machine.steps
    // short, so the line stands whole on a phone beside the longest state word
    const steps =
      slots === null
        ? `${running.length} ${running.length === 1 ? 'step' : 'steps'}`
        : `${running.length}/${slots} steps`
    const gone = machine.state === 'off'
    const seen = machine.lastContactAt === null ? 'never heard' : `seen ${ago(machine.lastContactAt)}`
    // unbroken, so a wrapped line moves the whole phrase; none says nothing
    const failed = !own?.redRuns ? null : `${own.redRuns}\u00a0red\u00a0${own.redRuns === 1 ? 'run' : 'runs'}`
    return {
      key: machine.name,
      label: word(machine.name),
      detail: [leadWords(machine.leadSeats), gone ? seen : steps, failed].filter((part) => part !== null).join(' · '),
      detailLines: 2,
      status: statusOf(machine),
      value: own === undefined ? '–' : `${hoursWords(own.cpuHours)} CPU`,
    }
  })
}
