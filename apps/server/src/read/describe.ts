import {
  REASON_COUNT_WORDS,
  reasonOf,
  RESULT_MAX,
  type WaitKind,
  whenWords,
  holdKindOf,
} from '@software-factory/contract'
import { isThreadActor, ORDERED_PAUSE } from '../kernel/events.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { cut, plainText } from './plain.ts'
import { plain } from './words.ts'

/** What an Issue's event says in plain words, and what each state and wait means as one sentence. All input is data and is only quoted. */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const field = (payload: unknown, name: string): string | null => {
  if (!isRecord(payload)) return null
  const value = payload[name]
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** The two Issues of a wait that moved off a superseded one, as numbers. */
function movedWait(payload: unknown): { from: number; by: number } | null {
  const replaced = isRecord(payload) ? payload.replaced : null
  const from = field(replaced, 'from')
  const by = field(replaced, 'by')
  return from && by ? { from: issueNumber(from as IssueId), by: issueNumber(by as IssueId) } : null
}

/** `opus at high effort` from a payload's seat, or null when it carries none. */
function seatWords(payload: unknown): string | null {
  const seat = isRecord(payload) ? payload.seat : null
  const tier = field(seat, 'tier')
  const effort = field(seat, 'effort')
  const role = field(seat, 'role')
  if (!tier || !effort) return null
  return role === 'light' ? `${tier} at ${effort} effort (the light seat)` : `${tier} at ${effort} effort`
}

const after = (lead: string, quoted: string | null): string =>
  quoted ? `${lead}: ${cut(plainText(quoted))}` : `${lead}.`

const VERDICT_WORDS: Record<string, string> = {
  looks_good: 'looks good',
  with_notes: 'good with notes',
  changes: 'needs changes',
  no_longer_applies: 'no longer applies',
}

/**
 * One `issue_events` row in plain words: a short sentence, the lead's own words quoted where it said them, and no id in the
 * prose (ids live in the fields beside it). A kind this does not know reads as the kind in words, so a new event is never blank.
 */
export function describeEvent(kind: string, payload: unknown, actor?: string): string {
  switch (kind) {
    case 'filed':
      return 'Filed.'
    case 'settled':
      return 'Settled and queued.'
    case 'admitted':
      return 'A lead was admitted.'
    case 'lead_started':
      return seatWords(payload) ? `A lead started on ${seatWords(payload)}.` : 'A lead started.'
    case 'lead_gone':
      return after('The lead ended', field(payload, 'detail'))
    case 'moved_host':
      return after('The attempt ended so the work goes on elsewhere', field(payload, 'detail'))
    case 'seated': {
      const seat = seatWords({ seat: payload })
      return seat ? `The lead seat was set to ${seat}.` : 'The lead seat was set.'
    }
    case 'noted':
      return after('A note for the lead was recorded', field(payload, 'text'))
    case 'amended':
      return after('The facts were amended', field(payload, 'reason'))
    case 'ask_refused':
      return after(
        `Iris refused the owner's ${field(payload, 'kind') === 'gate' ? 'gate' : 'Decision'} question`,
        field(payload, 'reason'),
      )
    case 'asked':
      return 'Asked the owner for a decision.'
    case 'answered':
      return after('The decision was answered', field(payload, 'answer'))
    case 'submitted':
      return 'Handed over for review.'
    case 'verdict_given':
      return `Reviewed: ${VERDICT_WORDS[field(payload, 'verdict') ?? ''] ?? 'a verdict was given'}.${
        field(payload, 'relayedBy') ? " The owner's verdict, relayed by the orchestrator." : ''
      }`
    case 'errand_raised':
      return 'An errand for the owner was raised.'
    case 'errand_done': {
      const turnedAway = field(payload, 'turnedAway')
      const resolved = field(payload, 'resolved')
      const ran = field(payload, 'ran')
      const answered = field(payload, 'answered')
      if (answered) return cut(plainText(answered))
      if (ran) return `An errand was run on the MacBook by the factory: ${cut(plainText(ran))}`
      if (resolved) return `An errand was no longer needed: ${cut(plainText(resolved))}`
      return turnedAway ? `An errand was turned away: ${cut(plainText(turnedAway))}` : 'The errand was done.'
    }
    case 'errand_turned_back':
      return `An errand was turned back: ${cut(plainText(field(payload, 'note') ?? ''))}`
    case 'paused': {
      const reason = field(payload, 'reason')
      if (!isThreadActor(actor ?? '')) return after('Paused by the owner', reason)
      const message = reason ? ORDERED_PAUSE.exec(reason)?.[1] : undefined
      const who = message
        ? `Paused by the agent of a chat on the owner's message ${message}`
        : 'Paused by the agent of a chat'
      return after(who, message ? (reason?.replace(ORDERED_PAUSE, '') ?? null) : reason)
    }
    case 'deferred': {
      const review = field(payload, 'review')
      const why = field(payload, 'reason')
      const moved = movedWait(payload)
      if (moved) return after(`Now follows Issue ${moved.by}, not Issue ${moved.from}`, why)
      return review ? after(`Paused on the review of ${cut(plainText(review))}`, why) : after('Deferred', why)
    }
    case 'stalled':
      return after('Stalled', field(payload, 'detail'))
    case 'moved_up':
      return after(
        field(payload, 'to')
          ? 'Moved up from the lead seat to the stronger seat'
          : 'Moved up from the light seat to the lead seat',
        field(payload, 'why'),
      )
    case 'handed_over':
      return after(
        field(payload, 'back')
          ? 'The landing was handed back to the seat that built it'
          : 'The landing was handed to a light session',
        field(payload, 'why'),
      )
    case 'woken':
      return after('Woken', field(payload, 'detail'))
    case 'shipped':
      return isRecord(payload) && isRecord(payload.release)
        ? 'Landed; it waits for its release.'
        : 'Shipped; the watch began.'
    case 'released':
      return 'Released; the watch began.'
    case 'watch_passed':
      return 'The watch passed.'
    case 'regressed':
      return after('Regressed', field(payload, 'detail'))
    case 'reopened':
      return after('Reopened', field(payload, 'reason'))
    case 'cancelled':
      return after('Cancelled', field(payload, 'reason'))
    case 'closed':
      return after('Closed', field(payload, 'reason'))
    default:
      return `${kind.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase())}.`
  }
}

/**
 * The summary of an Issue whose lead's start keeps failing: how often it was tried, when it is next, and the last
 * failure. The one sentence here with a time in it: without it a reader cannot tell a wait from a stuck Issue.
 */
export function startFaultSentence(input: { tries: number; nextAt: Date; detail: string }): string {
  const tries = input.tries === 1 ? '1 try' : `${input.tries} tries`
  const next = whenWords(input.nextAt)
  return `Running: the start fails on the host after ${tries}, next try at ${next}. Last failure: ${cut(plainText(input.detail), 400)}`
}

/** The sentence for an Issue in a state, from its state and wait alone: no ids and no times. */
export function stateSentence(input: {
  state: string
  reason: string | null
  outcome: string | null
  /** the ship's sentence of what there is now; a done change says it */
  result?: string | null
  /** what a timed wait's lead said it waits for (`issue defer --reason`) */
  waitDetail?: string | null
  /** why a queued Issue stays queued, from the queue order; `repoName` and `heldBy` (set when another Issue holds the repo's claim; the number itself stays in its own field) sharpen a claim */
  queue?: QueueSaid | null
}): string {
  switch (input.state) {
    case 'settling':
      return 'Queued: being settled.'
    case 'queued':
      return queueSentence(input.queue ?? null)
    case 'working':
      return 'Running: a lead is on it.'
    case 'watching':
      return 'Proving: shipped, its check is pending.'
    case 'waiting':
      if (input.reason === 'timer' && input.waitDetail) {
        const words = plain(input.waitDetail, 240)
        return `${inWorkLead('timer')}: ${words}${/[.!?…]$/.test(words) ? '' : '.'}`
      }
      // an unknown wait throws: the table has a row for every stored kind and no default
      {
        const kind = reasonOf({ state: 'waiting', waitReason: input.reason })?.kind as WaitKind
        return `${inWorkLead(kind)}: ${WAIT_SENTENCE[kind]}`
      }
    default:
      return input.outcome === 'dropped'
        ? 'Dropped.'
        : input.outcome === 'healed'
          ? 'Healed by itself.'
          : input.outcome === 'cancelled'
            ? 'Cancelled.'
            : input.result
              ? plain(input.result, RESULT_MAX)
              : 'Closed as done.'
  }
}

/** A queued Issue's queue reading, as its sentence needs it. */
interface QueueSaid {
  kind: string
  kinds?: readonly string[]
  message: string
  repoName?: string
  heldBy?: number | null
}

/**
 * One sentence for a not-started Issue, opening with its count and the reason from the table (`reasons.ts`), then the queue
 * order's own words, or its turn.
 */
function queueSentence(queue: QueueSaid | null): string {
  if (!queue) return 'Queued: waits only for its turn.'
  // the hold every count names it by; the queue's words belong to its first reason, so they stand only for that one
  const kind = holdKindOf(queue) ?? queue.kind
  const said = kind === queue.kind ? queue.message : ''
  const reason = reasonOf({ state: 'queued', queueKind: kind })
  const lead = `${capital(REASON_COUNT_WORDS.notStarted)} (${reason?.word})`
  switch (said || kind === 'claim' ? kind : '') {
    case 'drain': {
      // since when, who and why: the reason is free text, so its ids go as everywhere
      const words = plain(said, 240)
      return `${lead}: ${words}${words.endsWith('…') ? '' : '.'}`
    }
    case 'claim': {
      const repo = queue.repoName ? ` ${queue.repoName}` : ' its repo'
      return queue.heldBy
        ? `${lead}: another Issue holds${repo}, it starts when that claim frees.`
        : `${lead}: the claims on${repo} are full, so it starts when one frees.`
    }
    default: {
      const message = cut(plainText(said))
      return message
        ? `${lead}: ${message.charAt(0).toLowerCase()}${message.slice(1)}.`
        : `${lead}: see the queue order.`
    }
  }
}

const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`

/** The opening of a wait's sentence: the count a started Issue is in and the table's reason for the wait. */
const inWorkLead = (kind: WaitKind): string =>
  `${capital(REASON_COUNT_WORDS.inWork)} (${reasonOf({ state: 'waiting', waitReason: kind })?.word})`

/** What each wait means, after its lead. */
const WAIT_SENTENCE: Record<WaitKind, string> = {
  timer: 'until a set time.',
  dependency: 'for another Issue to land, or for a release or pull request.',
  wall: "at the account's usage limit.",
  unreported: 'the lead stopped without reporting.',
  blocked: 'blocked, the steward looks again.',
  lead_gone: 'the lead ended, a new attempt is due.',
  regressed: 'the change broke something, the steward is looking.',
  decision: 'on the owner to decide.',
  review: 'on the owner to review.',
  errand: "on the owner's hands.",
  external: "on someone else's review of its pull request.",
  release: 'the change is landed and goes live with the next release.',
  paused: 'paused; it resumes when it is woken, or at the time given.',
}
