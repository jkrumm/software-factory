import { AT_WORK_SAY_MAX, type AtWorkStation, type WorkKind } from '@software-factory/contract'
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
const LINE_MARK = /^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+/
/** A full stop ends a sentence only before a capital or the end: "e.g. this" and "story.ts" go on. */
const SENTENCE_END = /[.!?](?=["')\]]*(?:\s+["'(`*[]*[A-Z0-9]|\s*$))/

/** The first sentence of a text without its markdown, at most `AT_WORK_SAY_MAX` characters; null when nothing is left. */
export function firstSentence(text: string): string | null {
  const line = text
    .replace(BLOCKS, '\n')
    .split('\n')
    .map((one) => one.trim().replace(LINE_MARK, ''))
    .find((one) => one !== '' && !one.startsWith('|') && !/^[-=*_]{3,}$/.test(one))
  if (!line) return null
  const bare = line
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1$2')
    .replace(/`/g, '')
  const end = SENTENCE_END.exec(bare)
  const sentence = plain((end ? bare.slice(0, end.index + 1) : bare).replace(/\s*:$/, ''), AT_WORK_SAY_MAX)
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
  open: { kind: 'check' | 'slot_wait' | 'merge_line' | 'merge_window'; name: string | null } | null,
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
    return open?.kind === 'merge_line' ? 'In the merge line' : 'Waiting for CI and the merge'
  }
  if (step) return plain(stepWords(step), AT_WORK_SAY_MAX)
  return station === 'building' ? 'Building' : 'Between steps'
}
