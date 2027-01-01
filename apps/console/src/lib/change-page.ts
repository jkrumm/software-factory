import { lowerFirst, type ReadIssueDetail, type ReadShipLine, waitTimeWords } from '@software-factory/contract'
import { factLines, newestShip } from './change-entry.ts'
import { waitingOnYou } from './issue-page.ts'
import { whenWords } from './library.ts'

/** The pure data of a change's page beside its panel entry: what waits, what was said and what is left over. */

const DAY_MS = 86_400_000
/** A closing sentence with no more than the head's own word. */
const HEAD_SAYS = new Set(['Cancelled.', 'Dropped.', 'Healed by itself.', 'Closed as done.'])

export interface Wait {
  /** what the line starts at, and what happened then */
  from: { name: string; words: string; at: number }
  /** when this one starts */
  to: number
  /** how far along the line now is, 0 to 1 */
  done: number
  /** "36 h to go" */
  left: string
}

const leftWords = (ms: number): string => {
  const hours = Math.round(ms / 3_600_000)
  if (ms < 3_600_000) return `${Math.max(1, Math.round(ms / 60_000))} min to go`
  return hours < 48 ? `${hours} h to go` : `${Math.round(hours / 24)} days to go`
}

/**
 * The wait of a queued change that ends at a time: from what it builds on (or its filing, for a date) to its start. Null
 * where only an event ends it: the rows of what it waits for say that.
 */
export function waitDrawn(issue: Pick<ReadIssueDetail, 'waitCause' | 'createdAt'>, now: number): Wait | null {
  const time = issue.waitCause?.time
  if (!time || time.kind === 'gates') return null
  const to = Date.parse(time.endsAt)
  const from =
    time.kind === 'hold'
      ? { name: time.short ?? time.title ?? 'What it builds on', words: time.live ? 'went live' : 'closed' }
      : { name: 'Filed', words: 'a date is set for it' }
  const at = time.kind === 'hold' ? to - time.days * DAY_MS : Date.parse(issue.createdAt)
  if (!(to > at) || to <= now) return null
  return {
    from: { ...from, at },
    to,
    done: Math.min(1, Math.max(0, (now - at) / (to - at))),
    left: leftWords(to - now),
  }
}

/**
 * What he said of it: the message that ordered it. A note on the change is not named by its writer, and an orchestrator
 * writes notes too, so none is shown as his; they stand in History.
 */
export function saidOf(
  issue: Pick<ReadIssueDetail, 'orderedBy'>,
  now: number,
): { key: string; words: string; at: string }[] {
  const ordered = issue.orderedBy?.message
  return ordered ? [{ key: ordered.at, words: ordered.text, at: whenWords(ordered.at, now) }] : []
}

/** What the ship did not do: the acceptance lines it did not meet, then the ideas it left. */
export function leftOver(ship: Pick<ReadShipLine, 'acceptance' | 'idea'> | undefined): string[] {
  if (!ship) return []
  return [...(ship.acceptance ?? []).filter((line) => line.status === 'not_met').map((line) => line.text), ...ship.idea]
}

const FILED = /^(why|what|change|acceptance|decided|not):\s*(.*)$/
type FiledName = 'why' | 'what' | 'change' | 'acceptance' | 'decided' | 'not'
/** The mark a line was typed with: where the lines are drawn as a list, the list has its own. */
const LIST_MARK = /^(?:[-*•]|\d{1,2}[.)])\s+/

/**
 * What it was filed with, by name. A change nobody amended since has no facts sheet: its first triage line holds them as
 * "name: words", the words running on to the next name. A signal's own words carry no name and are its order.
 */
export function filedFacts(issue: Pick<ReadIssueDetail, 'facts' | 'triage'>): {
  why: string[]
  order: string[]
  doneWhen: string[]
} {
  const named = new Map<FiledName, string[]>()
  const loose: string[] = []
  let name: FiledName | undefined
  const of = (...names: FiledName[]) => names.flatMap((one) => named.get(one) ?? [])
  const answer = () => ({
    why: of('why'),
    order: [...loose, ...of('change', 'what', 'not')],
    doneWhen: of('acceptance').map((line) => line.replace(LIST_MARK, '')),
  })
  // a sheet is read by name, as the panel reads it; a fact of another name is not part of the order
  if (issue.facts && issue.facts.length > 0) {
    for (const one of ['why', 'what', 'change', 'acceptance', 'not'] as const) named.set(one, factLines(issue, one))
    return answer()
  }
  for (const line of (issue.triage[0]?.text ?? '').split('\n').map((one) => one.trim())) {
    const found = FILED.exec(line)
    if (found) name = found[1] as FiledName
    const words = found ? (found[2] ?? '') : line
    if (!words) continue
    if (name) named.set(name, [...(named.get(name) ?? []), words])
    else loose.push(words)
  }
  return answer()
}

/**
 * The server's sentence that says more than the head line: a lead start that keeps failing, what a timer waits for, why a
 * change was closed where no ship says what there is. A queued change says its wait in the head and on its line.
 */
export function moreSaid(
  issue: Pick<ReadIssueDetail, 'summary' | 'state' | 'outcome' | 'asks' | 'atOwner' | 'waitCause' | 'shipping'>,
): string | null {
  if (issue.state === 'closed')
    return newestShip(issue)?.sentence || !issue.summary || HEAD_SAYS.has(issue.summary) ? null : issue.summary
  if (issue.state !== 'working' && issue.state !== 'waiting') return null
  if (!issue.summary || issue.summary === 'Running: a lead is on it.' || waitingOnYou(issue)) return null
  if (!issue.waitCause?.time) return issue.summary
  // the server's sentence is in its own zone: what it opens with stays, the wait is written again in the reader's
  const lead = issue.summary.slice(0, issue.summary.indexOf(': ') + 2)
  return `${lead}${lowerFirst(waitTimeWords(issue.waitCause.time))}.`
}

/** A decided line split at its last "Revert:", as `read decided` splits it: the choice is shown, the way back is said with it. */
export function splitDecided(line: string): { choice: string; revert: string | null } {
  const at = line.lastIndexOf('Revert:')
  const choice = at > 0 ? line.slice(0, at).trim() : ''
  return choice === '' ? { choice: line, revert: null } : { choice, revert: line.slice(at + 'Revert:'.length).trim() }
}

/** A line left over as `what|why`: what is open, and its reason where one was stated. */
export function splitLeft(line: string): { what: string; why: string | null } {
  const at = line.indexOf('|')
  if (at < 0) return { what: line, why: null }
  const what = line.slice(0, at).trim()
  const why = line.slice(at + 1).trim()
  return what === '' ? { what: why, why: null } : { what, why: why === '' ? null : why }
}

export const shippedOf = (issue: Pick<ReadIssueDetail, 'shipping'>) => newestShip(issue)
