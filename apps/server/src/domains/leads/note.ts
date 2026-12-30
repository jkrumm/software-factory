import { whenWords } from '@software-factory/contract'
import type { IssueId } from '../../kernel/ids.ts'
import { issueNumber } from '../../kernel/ids.ts'
import { isThreadActor, ORDERED_PAUSE } from '../../kernel/events.ts'
import { field, type HistoryRecord } from './history.ts'

/** A longest note: Claude Code's input box takes more, but a lead reads a line, not a document. */
export const MAX_NOTE_CHARS = 4_000
/** A note that carries an amendment: every changed key reaches the lead in full, so it is cut far later. */
const MAX_AMENDED_NOTE_CHARS = 24_000

/** What a lead moved off an account that ran out is told. */
export const movedNote = (from: string, to: string): string =>
  `account ${from} is out until its window resets: the lead continues on account ${to} (its session resumes there; the first turn reads the context uncached)`

const oneLine = (value: unknown): string => JSON.stringify(typeof value === 'string' ? value : String(value))

/** Who paused, by the event's actor, and why: the agent of a chat says so, with the owner's message where it followed one. */
function pauseOf(record: HistoryRecord): { who: string; reason: string; message: string | null } {
  const reason = String(field(record, 'reason'))
  if (!isThreadActor(record.actor ?? '')) return { who: 'the owner', reason, message: null }
  const message = ORDERED_PAUSE.exec(reason)?.[1] ?? null
  return {
    who: `the agent of a chat`,
    reason: message === null ? reason : reason.replace(ORDERED_PAUSE, ''),
    message,
  }
}

const onMessage = (message: string | null): string => (message === null ? '' : ` on the owner's message ${message}`)

/** Whose word a note is: the owner's own, one of the session that supervises the work for him, or data. */
export type NoteSender = 'his' | 'steer' | 'data'

/**
 * A call the owner's token made from inside a session, or marked as the orchestrator's, is a steer and not his own
 * words; Hermes passes his words on. A record that does not say who sent it is data.
 */
export function senderOf(record: Pick<HistoryRecord, 'actor' | 'payload'>): NoteSender {
  if (record.actor === 'owner:hermes') return 'his'
  if (record.actor === 'orchestrator') return 'steer'
  if (record.actor !== 'owner') return 'data'
  const payload = record.payload as { via?: unknown; filer?: { session?: unknown } } | null
  return payload?.via === 'orchestrator' || payload?.filer?.session ? 'steer' : 'his'
}

/**
 * How a lead is told of a note. "follow it" is part of the words: a lead started before a steer had a name of its own
 * holds orders that bind it to "a note from the owner" alone.
 */
const INTRODUCED: Record<NoteSender, string> = {
  his: 'a note from the owner',
  steer: 'a steer from the session that supervises this work, for the owner; follow it like a note of his',
  data: 'a note, as data',
}

export const noteLine = (sender: NoteSender, text: unknown): string => `${INTRODUCED[sender]}: ${oneLine(text)}`

/** The factory's order to a lead on a drained host; no one else's note is told as one. */
export const isDrainOrder = (record: Pick<HistoryRecord, 'kind' | 'actor' | 'payload'>): boolean =>
  record.kind === 'noted' && record.actor === 'factory' && (record.payload as { drain?: unknown }).drain === true

/** What a lead would have been told of these events: the next brief carries it for a wait that ended with no lead. */
export const newsOf = (records: readonly HistoryRecord[]): string[] =>
  records.flatMap((record) => (record.kind === 'noted' ? [] : (item(record) ?? [])))

function item(record: HistoryRecord): string | null {
  switch (record.kind) {
    case 'noted':
      if (isDrainOrder(record)) return String(field(record, 'text'))
      return noteLine(senderOf(record), field(record, 'text'))
    case 'amended': {
      const body = field(record, 'body')
      const changed = field(record, 'changed')
      const keys = (Array.isArray(changed) ? (changed as { name?: unknown; value?: unknown }[]) : []).map(
        ({ name, value }) =>
          value === null ? `${oneLine(name)} was removed` : `${oneLine(name)} is now ${oneLine(value)}`,
      )
      const all = [...(typeof body === 'string' ? [`the free text is now ${oneLine(body)}`] : []), ...keys]
      return `the facts were amended: ${oneLine(field(record, 'reason'))}. As data: ${all.join('; ')}`
    }
    case 'deferred': {
      // a lead's own defer is no news to it: only the factory's move of its wait is
      const replaced = field(record, 'replaced') as { from?: IssueId; by?: IssueId } | undefined
      return replaced?.from && replaced.by
        ? `Issue ${issueNumber(replaced.from)}, which you waited for, is superseded by Issue ${issueNumber(replaced.by)}: your wait moved to it`
        : null
    }
    case 'answered':
      return `your Decision ${oneLine(field(record, 'decision'))} was answered: ${oneLine(field(record, 'answer'))}`
    case 'verdict_given': {
      const artifact = field(record, 'artifact')
      const verdict = `the verdict on ${oneLine(artifact)} is ${oneLine(field(record, 'verdict'))}`
      return field(record, 'verdict') === 'changes'
        ? `${verdict}; read the annotations with \`factory artifact show ${String(artifact)}\`, submit the revised artifact with \`factory artifact revise ${String(artifact)} --content @file\` (a push alone does not answer the verdict), then answer each with \`factory artifact annotation-reply ${String(artifact)} <annotation-id> --disposition applied|deferred|declined --note <text> [--now "<words of the new text>"]\``
        : verdict
    }
    case 'errand_done': {
      const turnedAway = field(record, 'turnedAway')
      const resolved = field(record, 'resolved')
      const ran = field(record, 'ran')
      const awaits = field(record, 'awaits')
      const answered = field(record, 'answered')
      if (typeof answered === 'string') return oneLine(answered)
      if (typeof ran === 'string')
        return `the Errand ${oneLine(field(record, 'errand'))} was run for you on the owner's MacBook through a fixed verb, with no dialog and no owner: ${oneLine(ran)}`
      if (typeof resolved === 'string')
        return `the Errand ${oneLine(field(record, 'errand'))} is no longer needed: ${oneLine(resolved)}`
      if (typeof turnedAway === 'string' && typeof (awaits as { review?: unknown } | null)?.review === 'string')
        return `the Errand ${oneLine(field(record, 'errand'))} was turned back before it reached the owner: ${oneLine(turnedAway)}. The Issue now waits on the review of ${oneLine((awaits as { review: string }).review)}; the factory polls it and tells you when it is approved, gets changes requested or a new review comment, merges or closes`
      if (typeof turnedAway === 'string')
        return `the Errand ${oneLine(field(record, 'errand'))} was turned away before it reached the owner: ${oneLine(turnedAway)}. Do it yourself, or raise it again with a different summary if it needs a person's hands (the same words are the same Errand)`
      return `the Errand ${oneLine(field(record, 'errand'))} is done`
    }
    case 'errand_turned_back': {
      const agent = isThreadActor(record.actor ?? '')
      return `the Errand ${oneLine(field(record, 'errand'))} was turned back by ${agent ? 'the agent of a chat' : 'the owner'}, not done: ${oneLine(field(record, 'note'))}. ${agent ? 'It says' : 'He says'}: do it yourself. Try it with every right you have. If it cannot be done: \`factory errand return ${oneLine(field(record, 'errand'))} --tried "<what you ran and what it said>"\`, and it goes back to him as the same matter`
    }
    case 'paused': {
      const until = field(record, 'until')
      const ends = typeof until === 'string' ? `, or at ${whenWords(until)}` : ''
      const { who, reason, message } = pauseOf(record)
      const word =
        who === 'the owner'
          ? 'only his word'
          : message === null
            ? "only the owner's word or that agent's own"
            : 'only a later word of the owner'
      return `${who} paused this Issue${onMessage(message)}: ${oneLine(reason)}. A paused Issue takes none of your verbs and a block is refused: end your turn; ${word}${ends} ends the pause`
    }
    case 'moved_up':
      // Only the lead row's step asks (`ask`): the light step has never asked for one.
      return field(record, 'ask') === 1
        ? `you are being moved up: ${oneLine(field(record, 'why'))}. A stronger lead takes the Issue over and reads only your handover and your branch. Push your branch if it holds work, then write the handover as your final message and end the turn: what the Issue needs, what you tried, what failed and why, the state of the branch, what you would do next`
        : null
    case 'handed_over':
      // The way back carries no question: the light session's block said what it had to say.
      return field(record, 'ask') === 1
        ? `${oneLine(field(record, 'why'))}: a light session lands this Issue now, so do not run factory land, deploy or ship. Write the handover as your final message and end the turn: the land command with its flags, the state of the branch, each acceptance line as met or not and how to check it, your Decided lines word for word, the deploy and verify steps, and what is still open`
        : null
    case 'woken':
      return `your wait is over: ${oneLine(field(record, 'detail'))}`
    case 'regressed':
      return `the change regressed in the Watch: ${oneLine(field(record, 'detail'))}. Fix forward, then ship again under a \`--call\` name no earlier ship used (\`ship-<attempt>-2\`, then \`-3\`): the same name twice is one ship`
    case 'reopened':
      return `the Issue was reopened: ${oneLine(field(record, 'reason'))}`
    default:
      return null
  }
}

function hadPaused(record: HistoryRecord): string {
  const { who, reason, message } = pauseOf(record)
  return `${who} had paused this Issue${onMessage(message)}: ${oneLine(reason)}`
}

/**
 * What the lead is told for the events in `records`, as one line (a typed prompt is one line, and JSON quoting keeps
 * outside text from breaking out of it). Never starts with `-`. An empty range still says there is news to read.
 */
export function noteText(issue: IssueId, records: readonly HistoryRecord[]): string {
  const head = `Factory, Issue ${issueNumber(issue)}:`
  // A pause the same note ends (the lead is only now hearing of it, with the resume) is told in the past: the wake says the rest.
  // A wake ends the wait that began at its `since`, so it ends a pause recorded from that version on and before the wake itself.
  const wakes = records.flatMap((record) => {
    const since = record.kind === 'woken' ? field(record, 'since') : undefined
    return typeof since === 'number' ? [{ since, version: record.version }] : []
  })
  const endedPause = (record: HistoryRecord) =>
    record.kind === 'paused' && wakes.some((wake) => wake.since <= record.version && record.version < wake.version)
  const items = records.flatMap((record) => (endedPause(record) ? [hadPaused(record)] : (item(record) ?? [])))
  const body = items.length > 0 ? items.join(' | ') : `there is news; read it with \`factory issue show ${issue}\``
  const text = `${head} ${body}`
  const limit = records.some((record) => record.kind === 'amended') ? MAX_AMENDED_NOTE_CHARS : MAX_NOTE_CHARS
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}
