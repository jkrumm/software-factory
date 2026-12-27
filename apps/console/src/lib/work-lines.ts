import { BLOCK_LINE, type SessionStory, type ThreadView, type WorkKind } from '@software-factory/contract'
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
      return names === 0 ? count(calls, 'look') : `Read ${cut ? `over ${names} files` : count(names, 'file')}`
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
    // a helper is told when it ends and began earlier: its line stands behind the sentence, so it takes that time
    const before = lines.at(-1)
    if (line && before && line.at < before.at) line.at = before.at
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

// --- the talk of a chat -----------------------------------------------------------------------------------------

type Message = ThreadView['messages'][number]
type Helper = SessionStory['helpers'][number]

/** How many of the agent's newest sentences stand under an open message. */
const OPEN_SENTENCES = 3
/** The hooks stamp whole seconds and the answer is stored at the stop: its last events may seem a little later. */
const LATE_MS = 5_000
/** How long after a sentence the closing text it belongs to may be stored. */
const STORED_WITHIN_MS = 2 * 60_000

/** What the agent did about one message of the owner. */
export interface TurnWork {
  /** the answer is not here yet */
  open: boolean
  /** oldest first, with no name of a file or command in them */
  lines: WorkLine[]
  /** at work now, of an open message only */
  helpers: Pick<Helper, 'id' | 'title'>[]
  /** of an answered one: from the agent's taking it to the answer, and the helpers that ended on the way */
  seconds: number
  helperCount: number
}

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Whether `kept`, a sentence as the story stored it (scrubbed, and cut with "…"), is `whole`. */
function isKeptOf(kept: string, whole: string): boolean {
  const cut = kept.endsWith('…')
  const [head = '', ...rest] = (cut ? kept.slice(0, -1) : kept).split('[redacted]')
  if (!whole.startsWith(head)) return false
  let at = head.length
  for (const piece of rest) {
    const found = whole.indexOf(piece, at)
    if (found < 0) return false
    at = found + piece.length
  }
  return cut || at === whole.length || kept.endsWith('[redacted]')
}

/** Whether what was kept of one part of a closing text stands somewhere in `whole`. */
function isPartOf(kept: string, whole: string): boolean {
  let at = 0
  for (const piece of kept.replace(/…$/, '').split('[redacted]')) {
    const found = whole.indexOf(piece, at)
    if (found < 0) return false
    at = found + piece.length
  }
  return true
}

/** Whether a sentence is nothing but what already stands as the agent's answer or word under a message. */
function isSaid(sentence: string, said: readonly string[]): boolean {
  const words = sentence
    .split('\n')
    .map((line) => (BLOCK_LINE.test(line.trim()) ? '\0' : line))
    .join('\n')
    .split('\0')
    .map(flat)
    .filter((part) => part !== '')
  if (words.length === 0) return false
  if (said.some((whole) => isKeptOf(words.join(' '), whole))) return true
  // one closing text with a block for each of several messages: what stands before the first is stored with its block
  return words.length > 1 && words.every((part) => said.some((whole) => isPartOf(part, whole)))
}

const lastThree = (lines: WorkLine[]): WorkLine[] => {
  const sentences = lines.flatMap((line, i) => (line.kind === 'sentence' ? [i] : []))
  return lines.slice(sentences.at(-OPEN_SENTENCES) ?? 0)
}

/** Block lines are for the server, not for him. */
const spoken = (text: string): string =>
  text
    .split('\n')
    .filter((line) => !BLOCK_LINE.test(line.trim()))
    .join('\n')
    .trim()

const unnamed = (line: WorkLine): WorkLine =>
  line.kind === 'between' ? { ...line, names: [], namesCut: false } : { ...line, text: spoken(line.text) }

/**
 * The story of a chat's agents, shared out over his messages by time: an entry is the work of the message the agent took
 * last before it and had not answered yet. A message with nothing but its answer, or whose story is gone, has no work.
 */
export function turnsWork(
  messages: readonly Message[],
  entries: readonly StoryEntry[],
  helpers: readonly Helper[],
  now: number,
): Map<number, TurnWork> {
  const said = messages.filter((m) => m.state === null)
  // only what was stored as the sentence was said: "Done." of an earlier turn answers nothing now
  const storedWith = (at: number) =>
    said
      .filter((m) => {
        const stored = Date.parse(m.storedAt)
        return stored >= at - LATE_MS && stored <= at + STORED_WITHIN_MS
      })
      .map((m) => flat(m.text))
  const turns = messages
    .flatMap((message) => {
      const taken = message.takenAt ?? message.typedAt
      if (message.state === null || taken === null) return []
      const answer = said.find((m) => m.kind === 'answer' && m.to === message.n)
      const ended = answer?.storedAt ?? message.answeredAt
      const open = message.state !== 'answered'
      return [{ n: message.n, open, from: Date.parse(taken), to: open || !ended ? null : Date.parse(ended) }]
    })
    .toSorted((a, b) => a.from - b.from || a.n - b.n)
  const turnAt = (at: number) =>
    turns.findLast((turn) => turn.from <= at && (turn.to === null || at <= turn.to + LATE_MS))

  const byTurn = new Map<number, StoryEntry[]>()
  for (const entry of entries) {
    const turn = turnAt(Date.parse(entry.from))
    // a tidied memory is a line of the talk itself
    if (
      !turn ||
      entry.kind === 'compaction' ||
      (entry.kind === 'sentence' && isSaid(entry.text ?? '', storedWith(Date.parse(entry.from))))
    )
      continue
    byTurn.set(turn.n, [...(byTurn.get(turn.n) ?? []), entry])
  }
  const newest = turns.findLast((turn) => turn.open)

  const work = new Map<number, TurnWork>()
  for (const turn of turns) {
    const own = byTurn.get(turn.n) ?? []
    // one begun for an earlier message and still running is at work now too
    const at = turn === newest ? helpers : []
    if (own.length === 0 && at.length === 0) continue
    const lines = workLines(own).map(unnamed)
    work.set(turn.n, {
      open: turn.open,
      lines: turn.open ? lastThree(lines) : lines,
      helpers: at.map(({ id, title }) => ({ id, title })),
      seconds: Math.round(((turn.to ?? now) - turn.from) / 1000),
      helperCount: own.filter((entry) => entry.kind === 'helper').length,
    })
  }
  return work
}
