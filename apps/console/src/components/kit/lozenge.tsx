import { Badge } from 'basalt-ui/ui/badge'
import { countLabel } from '@/lib/standing'
import type { Tone } from './tone'

export const LOZENGE_STATES = [
  'running',
  'inWork',
  'notStarted',
  'checking',
  'planned',
  'closed',
  'done',
  'dropped',
  'healed',
  'cancelled',
] as const

/** Where an Issue stands (`docs/language.md` "Where work stands": Running is In work's share a lead works on now; Planned is a plan row) or, once closed, its outcome (Outcome). */
export type LozengeState = (typeof LOZENGE_STATES)[number]

/** The tone of each state, decided here and nowhere else: never derived from the word. */
export const LOZENGE_TONES: Record<LozengeState, Tone> = {
  running: 'accent',
  inWork: 'warn',
  notStarted: 'neutral',
  checking: 'accent',
  planned: 'neutral',
  closed: 'neutral',
  done: 'good',
  dropped: 'neutral',
  healed: 'good',
  cancelled: 'neutral',
}

/** The words a state shows when they are not the state with a capital: a count reads as the table words it. */
const LOZENGE_WORDS: Partial<Record<LozengeState, string>> = {
  inWork: countLabel('inWork'),
  notStarted: countLabel('notStarted'),
}

export type LozengeProps =
  | {
      state: LozengeState
      /** The words shown; default the state with a capital. */
      children?: string
      tone?: undefined
    }
  | {
      state?: undefined
      /** An explicit tone, for a state that is not an Issue's (a session's, a ship's): the words are then required. */
      tone: Tone
      children: string
    }

/** A state as basalt's tinted word chip, with the tone from the map or the caller. */
export function Lozenge(props: LozengeProps) {
  const tone = props.tone === undefined ? LOZENGE_TONES[props.state] : props.tone
  const words =
    props.children ??
    (props.tone === undefined
      ? (LOZENGE_WORDS[props.state] ?? `${props.state.charAt(0).toUpperCase()}${props.state.slice(1)}`)
      : '')
  return (
    <Badge tone={tone} data-tone={tone}>
      {words}
    </Badge>
  )
}
