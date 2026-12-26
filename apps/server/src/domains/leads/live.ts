/**
 * A lead's live file: one hook input a line, appended by a shell command of its settings (`adapters/programs/claude-code.ts`).
 * This reads the sentences it said and the acts it did out of the end of the file. Only the fields named here leave it:
 * never a tool's answer, never a compaction's summary, never a helper's last message.
 */

/** How much of the end of a live file is read: a lead writes 5 to 17 MB an hour, mostly the tools' answers. */
export const LIVE_TAIL_BYTES = 1024 * 1024

/** The most sentences and acts one answer holds, the newest of each. */
const LIVE_SENTENCES = 50
const LIVE_ACTS = 100

const SENTENCE_MAX = 16_000
const LINE_MAX = 200

/** The fields of a tool's input that say what an act did, the first one that holds text wins. */
const ACT_FIELDS = [
  'command',
  'file_path',
  'notebook_path',
  'pattern',
  'url',
  'query',
  'description',
  'skill',
  'code',
] as const

export interface LiveSentence {
  messageId: string
  /** the message's deltas in the order of their index */
  text: string
}

export interface LiveAct {
  tool: string
  /** one short line of the tool's input; empty when it has none of the fields that say what it did */
  line: string
  /** the helper that did it; null: the lead itself */
  agentId: string | null
  failed: boolean
}

export interface LiveView {
  sentences: LiveSentence[]
  acts: LiveAct[]
  /** lines that are no hook input: a write cut short, or two that ran into each other */
  skipped: number
}

const textOf = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** The first line of the input's field that says what an act did, uncut; empty when it has none. */
export function actText(input: unknown): string {
  const fields = record(input)
  if (!fields) return ''
  for (const field of ACT_FIELDS) {
    const first = textOf(fields[field])
      ?.split('\n')
      .map((line) => line.trim())
      .find(Boolean)
    if (first) return first
  }
  return ''
}

/** A line of a live file as a hook's input; null for one that is none. */
export function hookOf(line: string): Record<string, unknown> | null {
  try {
    const value = record(JSON.parse(line))
    return value && typeof value.hook_event_name === 'string' ? value : null
  } catch {
    return null
  }
}

/** Sentences and acts in file order; a sentence stands where its first delta in the file stands. */
export function readLive(text: string): LiveView {
  const messages = new Map<string, Map<number, string>>()
  const acts: LiveAct[] = []
  let skipped = 0
  for (const raw of text.split('\n')) {
    if (raw === '') continue
    const hook = hookOf(raw)
    if (!hook) {
      skipped++
      continue
    }
    const event = hook.hook_event_name
    if (event === 'MessageDisplay') {
      const messageId = textOf(hook.message_id)
      if (!messageId || typeof hook.delta !== 'string' || typeof hook.index !== 'number') continue
      const deltas = messages.get(messageId) ?? new Map<number, string>()
      deltas.set(hook.index, hook.delta)
      messages.set(messageId, deltas)
    } else if (event === 'PostToolUse' || event === 'PostToolUseFailure') {
      const tool = textOf(hook.tool_name)
      if (!tool) continue
      acts.push({
        tool,
        line: cut(actText(hook.tool_input), LINE_MAX),
        agentId: textOf(hook.agent_id),
        failed: event === 'PostToolUseFailure',
      })
    }
  }
  const sentences = [...messages].flatMap(([messageId, deltas]) => {
    const said = [...deltas]
      .sort(([a], [b]) => a - b)
      .map(([, delta]) => delta)
      .join('')
      .trim()
    return said ? [{ messageId, text: cut(said, SENTENCE_MAX) }] : []
  })
  return { sentences: sentences.slice(-LIVE_SENTENCES), acts: acts.slice(-LIVE_ACTS), skipped }
}
