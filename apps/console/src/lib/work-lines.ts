import type { SessionStory, WorkKind } from '@software-factory/contract'
import { durationWords } from '../components/kit/step-rail.tsx'

/**
 * The lines of a story: the agent's own sentences, and between two of them one grey line for what lay there ("29 edits
 * in 15 files"). One fold for the agent's page and for the talk of a chat.
 */

export type StoryEntry = SessionStory['entries'][number]

export type WorkLine =
  | { kind: 'sentence'; key: number; at: string; text: string }
  | {
      kind: 'between'
      key: number
      at: string
      words: string
      /** the files and commands behind it, and the helpers' titles */
      names: string[]
      namesCut: boolean
      seconds: number
    }

export const PHASE_WORD: Record<WorkKind, string> = {
  reading: 'Read',
  changing: 'Build',
  checking: 'Check',
  reviewing: 'Review',
  landing: 'Land',
}

/** A stretch's names are the files it edited and the commands it ran: a command has spaces. */
export const isFile = (name: string): boolean => !/\s/.test(name)

/** A length in words, seconds as whole ones. */
export const lengthWords = (ms: number): string => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : durationWords(ms))

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

/** What a run of stretches of one kind came to. */
function workWords(work: WorkKind, calls: number, names: number, cut: boolean): string {
  switch (work) {
    case 'changing':
      if (names === 0) return count(calls, 'change')
      return `${count(calls, 'edit')} in ${cut ? `over ${names} files` : count(names, 'file')}`
    case 'reading':
      return count(calls, 'look')
    case 'checking':
      return count(calls, 'check')
    case 'reviewing':
      return 'Reviewed'
    case 'landing':
      return 'Landing'
  }
}

function between(entries: StoryEntry[]): WorkLine | null {
  const [first] = entries
  const last = entries.at(-1)
  if (!first || !last) return null
  const byWork = new Map<WorkKind, { calls: number; names: Set<string>; cut: boolean }>()
  const words: string[] = []
  const names = new Set<string>()
  let namesCut = false
  let helpers = 0
  for (const entry of entries) {
    if (entry.kind === 'compaction') words.push('Tidied its memory')
    else if (entry.kind === 'helper') {
      helpers++
      if (entry.text) names.add(`Helper: ${entry.text}`)
    } else if (entry.work) {
      const sum = byWork.get(entry.work) ?? { calls: 0, names: new Set<string>(), cut: false }
      sum.calls += entry.count
      for (const name of entry.names) {
        if (isFile(name)) sum.names.add(name)
        names.add(name)
      }
      sum.cut ||= entry.namesCut
      namesCut ||= entry.namesCut
      byWork.set(entry.work, sum)
    }
  }
  for (const [work, sum] of byWork) words.push(workWords(work, sum.calls, sum.names.size, sum.cut))
  if (helpers > 0) words.push(count(helpers, 'helper'))
  const from = Math.min(...entries.map((e) => Date.parse(e.from)))
  const to = Math.max(...entries.map((e) => Date.parse(e.to)))
  return {
    kind: 'between',
    key: first.n,
    at: first.from,
    words: words.join(', '),
    names: [...names],
    namesCut,
    seconds: Math.round((to - from) / 1000),
  }
}

/** Oldest first, as the entries come. */
export function workLines(entries: readonly StoryEntry[]): WorkLine[] {
  const lines: WorkLine[] = []
  let open: StoryEntry[] = []
  const close = () => {
    const line = between(open)
    if (line) lines.push(line)
    open = []
  }
  for (const entry of entries) {
    if (entry.kind !== 'sentence') {
      open.push(entry)
      continue
    }
    close()
    lines.push({ kind: 'sentence', key: entry.n, at: entry.from, text: entry.text ?? '' })
  }
  close()
  return lines
}
