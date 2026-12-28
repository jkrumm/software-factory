import { err, ok, type Result } from '../../kernel/result.ts'
import { type Host, HOSTS, hostOf } from '../../kernel/hands.ts'
import type { MissingFields } from '../../kernel/missing-fields.ts'
import { THING_FORM, thingOf } from './match.ts'
import { STATED_NEEDS, type StatedNeed } from './triage.ts'
import type { ErrandCard } from '@software-factory/contract'
import { givenCard } from '../../kernel/errand-card.ts'

export { CHECK_BROKEN_NOTE } from '../../kernel/run.ts'

export { type Host, HOSTS, hostOf }

/**
 * A standalone Errand: a request for the owner's hands that no Issue raised. `ask-human.sh` posts one,
 * and so can an agent. It carries what a lead's Errand does not: the command to run, an expiry and a key that replaces an
 * older open request with the same key. Like a lead's it may say when it is done: `doneWhen` exits 0 when the step is
 * done, the older `check` exits 0 while it is still needed (and closes the Errand only after it has once exited 0).
 */

const MAX_TEXT = 4000
const MAX_COMMAND = 2000
const MAX_SUMMARY_LINE = 200
/** the key's alphabet and length are `ask-human.sh`'s */
const KEY_RE = /^[A-Za-z0-9._:/@-]{1,80}$/
const SOURCE_RE = /^[a-z0-9][a-z0-9._:-]{0,39}$/

/** The source `ask-human.sh` posts its requests under. */
export const ASK_HUMAN_SOURCE = 'ask-human'

/** Sources whose requests go through the Errand screen like a lead's Errand: an agent's `ask-human`, which may ask for what a token can do. */
export const SCREENED_SOURCES: readonly string[] = [ASK_HUMAN_SOURCE]

/**
 * A request under a key waits this long before the screen reads it: the same key asked again within it (the corrected
 * request) replaces it, so a need that was asked twice in a minute reaches the owner once.
 */
export const KEYED_SETTLE_MS = 2 * 60_000

/** An Errand with no check and no expiry of its own is closed as expired after this long. */
export const DEFAULT_EXPIRY_MS = 7 * 24 * 3_600_000

export interface RequestInput {
  summary: string
  detail: string | null
  command: string | null
  check: string | null
  /** exits 0 when the step is done (`--done-when`); decides over `check` when both are given */
  doneWhen: string | null
  host: Host
  source: string
  key: string | null
  /** what it is about, in plain words (`--about`), as given; null when it gave none */
  about: string | null
  /** the one thing it is about, as `<kind>:<id>` (`--thing`); null when it gave none */
  thing: string | null
  /** what the asker says it needs from the owner; null when it did not say */
  need: StatedNeed | null
  /** `null`: never; otherwise the instant it expires */
  expiresAt: Date | null
  /** the card fields the asker gave; null or absent when none */
  card?: ErrandCard | null
  /** what the asker ran before asking; a command for the mini reaches him only with it quoted (`triage.ts`) */
  tried?: string
  /** the standing "do it yourself" word the asker asks under, having tried; absent with none */
  under?: string
}

const DURATION = /^(\d+)([mhd])$/
const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const

/** `7d`, `36h`, `90m`, an ISO instant or `never`; null when it is none of them. `undefined` is "not given". */
export function readExpiry(raw: string, now: Date): Date | null | 'never' | undefined {
  const text = raw.trim()
  if (text === 'never') return 'never'
  const duration = DURATION.exec(text)
  if (duration) {
    const n = Number(duration[1])
    return n === 0 ? undefined : new Date(now.getTime() + n * UNIT_MS[duration[2] as keyof typeof UNIT_MS])
  }
  const instant = Date.parse(text)
  return Number.isNaN(instant) ? undefined : new Date(instant)
}

const asText = (raw: unknown): string | null => (typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null)

/** Reads a request: the text, and what rides with it. Every problem is named at once, nothing is stored on a bad one. */
export function readRequest(raw: unknown, now: Date): Result<RequestInput, MissingFields> {
  const body = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const problems: string[] = []
  const text = asText(body.text)
  if (text === null) problems.push('text')
  else if (text.length > MAX_TEXT) problems.push(`text (longer than ${MAX_TEXT} characters)`)
  const command = asText(body.command)
  if (command !== null && command.length > MAX_COMMAND) problems.push(`command (longer than ${MAX_COMMAND} characters)`)
  const check = asText(body.check)
  if (check !== null && check.length > MAX_COMMAND) problems.push(`check (longer than ${MAX_COMMAND} characters)`)
  const doneWhen = asText(body.doneWhen)
  if (doneWhen !== null && doneWhen.length > MAX_COMMAND)
    problems.push(`doneWhen (longer than ${MAX_COMMAND} characters)`)
  const source = asText(body.source)
  if (source === null || !SOURCE_RE.test(source)) problems.push('source (a short name of who asks: a-z, 0-9, . _ : -)')
  const key = asText(body.key)
  if (key !== null && !KEY_RE.test(key)) problems.push('key (A-Za-z0-9._:/@- , 1-80 characters)')
  const where = asText(body.where)
  if (where !== null && !(HOSTS as readonly string[]).includes(where))
    problems.push(`where (one of ${HOSTS.join(', ')})`)
  const need = asText(body.need)
  if (need !== null && !(STATED_NEEDS as readonly string[]).includes(need))
    problems.push(`need (one of ${STATED_NEEDS.join(', ')})`)
  let expiresAt: Date | null | undefined
  const given = asText(body.expires)
  if (given !== null) {
    const read = readExpiry(given, now)
    if (read === undefined) problems.push('expires (7d, 36h, 90m, an ISO time or never)')
    else expiresAt = read === 'never' ? null : read
  }
  const thing = thingOf(body.thing)
  if (thing === null) problems.push(THING_FORM)
  if (problems.length > 0 || text === null || source === null || thing === null) {
    return err({ kind: 'missing_field', fields: problems, detail: `a request needs: ${problems.join(', ')}` })
  }
  const [first = '', ...rest] = text.split('\n')
  const summary = first.trim().slice(0, MAX_SUMMARY_LINE)
  const detail = rest.join('\n').trim() !== '' || first.trim().length > MAX_SUMMARY_LINE ? text : null
  return ok({
    summary,
    detail,
    command,
    check,
    doneWhen,
    host: (where as Host | null) ?? hostOf(`${text}\n${command ?? ''}`),
    source,
    key,
    about: asText(body.about),
    thing: thing.thing,
    need: need as StatedNeed | null,
    card: givenCard(body),
    ...(asText(body.tried) === null ? {} : { tried: asText(body.tried) as string }),
    ...(asText(body.under) === null ? {} : { under: asText(body.under) as string }),
    // neither a command that says when it is done nor an expiry given: the default; such a command keeps it until it says so
    expiresAt:
      expiresAt === undefined
        ? check === null && doneWhen === null
          ? new Date(now.getTime() + DEFAULT_EXPIRY_MS)
          : null
        : expiresAt,
  })
}

/**
 * How a check ended. `needed`: exit 0. `not_needed`: exit 1..125. `unrunnable`: the check itself could not answer (timeout, a
 * signal, never started). `broken`: a command in it was not found, so whatever it exited with says nothing.
 */
export type CheckVerdict = 'needed' | 'not_needed' | 'unrunnable' | 'broken'

export interface CheckRun {
  /** null: the process did not start, was killed by a signal or timed out */
  exit: number | null
  timedOut: boolean
  output: string
}

/** `ssh`'s own exit when it never got as far as the remote command. */
export const SSH_UNREACHED = 255

/** A command whose only effect is to answer: what a probe may ask a host to run. */
const NOTHING = `(?:true|:|exit(?: 0)?|echo (?:ok|'ok'|"ok"))`
const PROBES: readonly RegExp[] = [
  // ssh [-o Key=value]... host <nothing>
  new RegExp(
    `^ssh(?: +-(?:o +[A-Za-z]+=[\\w./-]+|[46qTn]))* +[\\w.@-]+ +(?:${NOTHING}|'(?:true|exit 0|echo ok)'|"(?:true|exit 0|echo ok)")$`,
  ),
  /^ping(?: +-(?:[cWt] +\d+|[oq]))+ +[\w.-]+$/,
  /^nc +(?=(?:-\S+ +(?:\d+ +)?)*-[v]*z)(?:-(?:[zv]+|[wG] +\d+) +)+[\w.-]+ +\d+$/,
]

/**
 * A check that only asks whether a host answers: `ssh <host> true`, `ping -c 1 <host>`, `nc -z <host> <port>`, alone, with
 * output thrown away or not. Anything chained, negated or piped is an ordinary check.
 */
export function isReachabilityProbe(command: string): boolean {
  const bare = command.trim().replace(/(?: +(?:2>&1|(?:1|2|&)?> ?\/dev\/null))+$/, '')
  return PROBES.some((probe) => probe.test(bare))
}

/** A shell's own line for a missing command: `sh: sysctl: command not found`, `sh: 1: sysctl: not found`. */
const NOT_FOUND = /(?:^|\n)[^\n]*\b[\w.+-]+: (?:command )?not found[^\n]*(?:\n|$)/

const saysNotFound = (run: CheckRun): boolean =>
  run.exit === 127 || (run.exit !== null && run.exit !== 126 && run.exit < 128 && NOT_FOUND.test(run.output))

/**
 * A command that is missing (127), not executable (126), killed by a signal (128 and up), timed out or never started says
 * nothing about the need: the Errand stays open and the run is noted. A check that ran and exited 0 or 1..125 but whose
 * output says a command was not found is `broken`: `[ "$(sysctl -n x)" != 1 ]` exits 0 with an empty string when `sysctl`
 * is not on the PATH, and "still needed" would be a lie.
 *
 * `proven`: the check has once exited 0, so it can say the step is missing. Only such a check closes an Errand when it
 * answers non-zero. One that never did may be prose or the success test the wrong way round: it is `broken` too.
 *
 * A `command` that is a bare reachability probe (`isReachabilityProbe`) is read the other way: it passes once the host
 * answers, so exit 0 closes and exit 1..125 or ssh's 255 keep the Errand open.
 */
export function checkVerdict(run: CheckRun, proven: boolean, command: string): CheckVerdict {
  if (run.timedOut || run.exit === null) return 'unrunnable'
  if (saysNotFound(run)) return 'broken'
  if (isReachabilityProbe(command)) {
    if (run.exit === 0) return 'not_needed'
    return run.exit < 126 || run.exit === SSH_UNREACHED ? 'needed' : 'unrunnable'
  }
  if (run.exit === 0) return 'needed'
  if (run.exit >= 126) return 'unrunnable'
  return proven ? 'not_needed' : 'broken'
}

/**
 * How a `doneWhen` run ended, as the same verdicts: `not_needed` is exit 0 (done), `needed` exit 1..125 (not yet). A
 * command that is missing, not executable or killed by a signal is `broken`; a timeout, a run that never started or
 * `ssh` that never reached its host is `unrunnable`, since the next run may answer.
 */
function doneWhenVerdict(run: CheckRun): CheckVerdict {
  if (run.timedOut || run.exit === null || run.exit === SSH_UNREACHED) return 'unrunnable'
  if (saysNotFound(run) || run.exit >= 126) return 'broken'
  return run.exit === 0 ? 'not_needed' : 'needed'
}

/** The command the factory runs to ask whether an Errand's step is done: its `doneWhen`, else its `check`; null with neither. */
export const probeOf = (errand: { doneWhen: string | null; checkCommand: string | null }): string | null =>
  errand.doneWhen ?? errand.checkCommand

/** The verdict of a run of an Errand's probe (`probeOf`), read by the field it came from. */
export function errandVerdict(
  run: CheckRun,
  errand: { doneWhen: string | null; checkCommand: string | null; checkNeededAt: Date | null },
): CheckVerdict {
  if (errand.doneWhen !== null) return doneWhenVerdict(run)
  return checkVerdict(run, errand.checkNeededAt !== null, errand.checkCommand ?? '')
}

/** What is wrong with a `broken` check, in one line: the command that was not found, or an exit that proves nothing. */
export function brokenLine(run: CheckRun): string {
  const lines = run.output.split('\n')
  const first = (lines.find((line) => /not found/i.test(line)) ?? lines[0] ?? '').trim().slice(0, 160)
  if (saysNotFound(run)) return first || `exit ${run.exit}`
  if (run.exit !== null && run.exit >= 126) return `exit ${run.exit}${first ? `: ${first}` : ''}`
  return `it has never exited 0, so its exit ${run.exit} proves nothing${first ? `: ${first}` : ''}`
}

export const CHECK_TIMEOUT_MS = 30_000
/** The text of a check that never ran, cut. A ran check's output is kept as its first and last lines (`kernel/run.ts`). */
export const CHECK_OUTPUT_MAX = 2048
/** Checks one pass runs; the rest wait for the next. */
export const CHECKS_PER_PASS = 20
/** A check that could not run this many passes in a row is said so on the Errand. */
export const CHECK_FAILS_NOTED = 3

/** The still-needed workflow looks at an Errand with no check after this long, and again after the same. */
export const NEEDED_AFTER_MS = 24 * 3_600_000
export const NEEDED_PER_PASS = 5

/** What a loop closure leaves as the Errand's note. */
export const closedNote = (kind: 'not_needed' | 'expired' | 'superseded', why: string): string => {
  const head = kind === 'not_needed' ? 'No longer needed' : kind === 'expired' ? 'Expired' : 'Superseded'
  return why === '' ? head : `${head}: ${why}`
}

/** A request as the still-needed look reads another one of the same source. */
export interface RequestFacts {
  id: string
  summary: string
  raisedAt: Date
  doneAt: Date | null
  closedKind: string | null
  closedBy: string | null
  doneNote: string | null
  /** the owner answered it instead of doing it: stored as `not_needed`, so it reads as answered, not as no longer needed */
  answered?: boolean
}

const EVIDENCE_MAX = 3500
const EVIDENCE_LINE = 280

/** What the factory holds about the same source's other requests: each with its age and how it ended, newest last. The model is told it is data. */
export function evidenceLines(
  own: string,
  others: readonly RequestFacts[],
  now: Date,
  clean: (text: string) => string,
): string {
  const hours = (from: Date): number => Math.max(0, Math.round((now.getTime() - from.getTime()) / 3_600_000))
  const lines = others
    .filter((other) => other.id !== own)
    .map((other) => {
      const state = other.doneAt
        ? `closed ${hours(other.doneAt)} h ago as ${other.answered ? 'answered' : (other.closedKind ?? 'done')} by ${other.closedBy ?? 'unknown'}${other.doneNote ? ` (${clean(other.doneNote)})` : ''}`
        : 'open'
      return `raised ${hours(other.raisedAt)} h ago, ${state}: ${clean(other.summary)}`.slice(0, EVIDENCE_LINE)
    })
  while (lines.length > 1 && lines.join('\n').length > EVIDENCE_MAX) lines.shift()
  return lines.length === 0
    ? 'No other request from this source in the last 14 days.'
    : lines.join('\n').slice(0, EVIDENCE_MAX)
}

/** The days a closed request still counts as evidence. */
export const EVIDENCE_DAYS = 14
