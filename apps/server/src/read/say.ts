import { AT_WORK_SAY_MAX, type AtWorkStation, type WorkKind } from '@software-factory/contract'
import { openingOf } from './plain.ts'
import { plain } from './words.ts'

/** The line an agent at work says: its own last sentence shortened, else what its open step is. Pure. */

/** The agent's open stretch of work, as its story holds it. */
export interface OpenStep {
  work: WorkKind
  name: string
  since: Date
  /** when its last call was heard */
  to: Date
}

const BLOCKS = /```[\s\S]*?(?:```|$)/g

/** The first sentence of a text without its markdown, at most `AT_WORK_SAY_MAX` characters; null when nothing is left. */
export function sayLine(text: string): string | null {
  const prose = text
    .replace(BLOCKS, '\n')
    .split('\n')
    .filter((one) => !one.trim().startsWith('|'))
    .join('\n')
  const sentence = plain(openingOf(prose).replace(/\s*:$/, ''), AT_WORK_SAY_MAX)
  return sentence === '' ? null : sentence
}

/** A file's own name, for a step that names a path; null for a command, which is no word for a page. */
const fileOf = (name: string): string | null => (/^\S*[/.]\S*$/.test(name) ? (name.split('/').at(-1) ?? null) : null)

const stepWords = ({ work, name }: OpenStep): string => {
  const file = fileOf(name)
  if (work === 'changing') return file ? `Changing ${file}` : 'Changing files'
  if (work === 'reading') return file ? `Reading ${file}` : 'Reading code'
  if (work === 'checking') return 'Running checks'
  return work === 'reviewing' ? 'Reviewing' : 'Landing'
}

/** What the agent's station is doing now: the running check or merge wait by name, else the agent's open step. */
export function stationWords(
  station: AtWorkStation,
  open: { kind: 'check' | 'slot_wait' | 'merge_line' | 'merge_window' | 'ci'; name: string | null } | null,
  step: OpenStep | null,
): string {
  if (station === 'checking') {
    if (!open?.name) return 'Checking'
    const words = open.kind === 'slot_wait' ? `Waiting for a test slot: ${open.name}` : `Running ${open.name}`
    return plain(words, AT_WORK_SAY_MAX)
  }
  if (station === 'reviewing') return 'Reviewing'
  if (station === 'going_live') return 'Going live'
  if (station === 'landing') {
    if (open?.kind === 'merge_window') return 'In the merge window'
    if (open?.kind === 'ci') return 'Waiting for CI'
    return open?.kind === 'merge_line' ? 'In the merge line' : 'Waiting for CI and the merge'
  }
  if (step) return plain(stepWords(step), AT_WORK_SAY_MAX)
  return station === 'building' ? 'Building' : 'Between steps'
}
