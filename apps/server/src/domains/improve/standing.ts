import type { Finding, LineFact, LoopFact, RedDoctorFact, SelfwatchRow } from './selfwatch-model.ts'
import { subjectKeyOf } from './selfwatch-model.ts'

/** A health line, or a red doctor, that has stood this long is a finding: shorter ones end by themselves. */
const STANDING_MS = 30 * 60_000

/** The findings judged by how long they have stood. Their evidence never changes, so each return is a new Issue. */
export const STANDING_KINDS: ReadonlySet<string> = new Set(['health_line', 'doctor_red', 'start_fault'])

/** The kinds of health line work is filed from. An `account` line never is: a usage limit ends by itself. */
const FILED_LINES: ReadonlySet<string> = new Set([
  'loop',
  'door',
  'checkout',
  'main-checkout',
  'lead-no-agent',
  'macbook-probe',
])

/** The most held Issues a doctor finding names. */
const HELD_SHOWN = 5

const iso = (date: Date): string => date.toISOString()
const oneLine = (text: string, max: number): string => text.replace(/\s+/g, ' ').trim().slice(0, max)

/**
 * Since when each condition has been seen, for the life of the process: a health line and a doctor reading carry no
 * durable start of their own. A restart starts the count again; a subject already filed is kept by its row.
 */
export class Standing {
  private readonly seen = new Map<string, Date>()

  /** The earlier of the first sight of `key` and `since`, the condition's own start where it has one. */
  since(key: string, now: Date, since: string | null = null): Date {
    const first = this.seen.get(key) ?? now
    this.seen.set(key, first)
    const own = since === null ? Number.NaN : Date.parse(since)
    return own < first.getTime() ? new Date(own) : first
  }

  /** Drops what `keep` says is gone: when it comes back it counts from then. */
  forget(keep: (key: string) => boolean): void {
    for (const key of this.seen.keys()) if (!keep(key)) this.seen.delete(key)
  }
}

/** The subjects whose row is open: filed, and not cleared since. */
const openSubjects = (rows: readonly SelfwatchRow[]): ReadonlySet<string> =>
  new Set(rows.filter((row) => row.clearedAt === null).map((row) => row.subjectKey))

/**
 * One finding per health line that has stood `STANDING_MS`, its subject the line's id. A line already filed stays a
 * finding while it is there, however young this process finds it. The words of a line move (a count, an error's text),
 * so they are context and the evidence is the line's id alone: once per cause.
 */
export function healthLineFindings(input: {
  lines: readonly LineFact[]
  rows: readonly SelfwatchRow[]
  standing: Standing
  now: Date
}): Finding[] {
  const { standing, now } = input
  const lines = input.lines.filter((line) => FILED_LINES.has(line.kind))
  const present = new Set(lines.map((line) => `health_line:${line.id}`))
  standing.forget((key) => !key.startsWith('health_line:') || present.has(key))
  const open = openSubjects(input.rows)
  return lines.flatMap((line): Finding[] => {
    const finding: Finding = {
      kind: 'health_line',
      subject: line.id,
      ...(line.repo === null ? {} : { repo: line.repo }),
      title: `Self-watch: the ${line.kind} health line ${line.id} stands`,
      facts: [`the health line ${line.id} (${line.kind}) has stood for ${STANDING_MS / 60_000} minutes`],
      context: [],
      reproduce: 'factory read health',
    }
    // a loop line's time is when its last pass began, before what it says was so: it counts from the first sight
    const since = standing.since(subjectKeyOf(finding), now, line.kind === 'loop' ? null : line.since)
    if (now.getTime() - since.getTime() < STANDING_MS && !open.has(subjectKeyOf(finding))) return []
    return [
      { ...finding, context: [`Line: ${oneLine(line.text, 600)}`, `Stands since: ${iso(since)}`, `Now: ${iso(now)}`] },
    ]
  })
}

/**
 * The open subjects whose line may be missing only because nothing has looked, so their rows are left as they are: a loop
 * that has not ended a pass since this boot, a main checkout not since read clean (only a repo with a live lead is read),
 * and the door's lines while they cannot be read.
 */
export function blindLines(input: {
  lines: readonly LineFact[]
  loops: readonly LoopFact[]
  /** the repos whose main checkout the newest read of each found clean */
  cleanCheckouts: readonly string[]
  rows: readonly SelfwatchRow[]
}): string[] {
  const silent = new Set(
    input.loops.filter((loop) => loop.lastOkAt === null && loop.lastError === null).map((loop) => loop.name),
  )
  const doorUnread = input.lines.some((line) => line.id === 'door:unreadable')
  const clean = new Set(input.cleanCheckouts.map((repo) => `health_line:main-checkout:${repo}`))
  const unlooked = (key: string): boolean =>
    (key.startsWith('health_line:main-checkout:') && !clean.has(key)) ||
    (doorUnread && key.startsWith('health_line:door:')) ||
    [...silent].some((name) => key === `health_line:loop:${name}`)
  const present = new Set(input.lines.map((line) => `health_line:${line.id}`))
  return [...openSubjects(input.rows)].filter((key) => !present.has(key) && unlooked(key))
}

/**
 * One finding per project whose doctor has been red for `STANDING_MS` while it holds a queued Issue. Once filed it stays
 * while the doctor is red, whatever is queued: the cause is the red doctor. The failing lines and the held Issues move,
 * so they are context; the evidence is the project and its command. `unread` names the projects whose doctor gave no
 * reading: their count and their rows are left as they are.
 */
export function doctorRedFindings(input: {
  red: readonly RedDoctorFact[]
  unread: readonly string[]
  rows: readonly SelfwatchRow[]
  standing: Standing
  now: Date
}): Finding[] {
  const { standing, now } = input
  const kept = new Set([...input.red.map((fact) => fact.project), ...input.unread].map((name) => `doctor_red:${name}`))
  standing.forget((key) => !key.startsWith('doctor_red:') || kept.has(key))
  const open = openSubjects(input.rows)
  return input.red.flatMap((fact): Finding[] => {
    const subjectKey = `doctor_red:${fact.project}`
    const since = standing.since(subjectKey, now)
    const due = now.getTime() - since.getTime() >= STANDING_MS && fact.holds.length > 0
    if (!due && !open.has(subjectKey)) return []
    const more = fact.holds.length - HELD_SHOWN
    return [
      {
        kind: 'doctor_red',
        subject: fact.project,
        repo: fact.repo,
        title: `Self-watch: the doctor of ${fact.project} is red and holds its queue`,
        facts: [`the doctor of ${fact.project} (${fact.command}) has been red for ${STANDING_MS / 60_000} minutes`],
        context: [
          `Failing: ${oneLine(fact.failing, 600)}`,
          fact.holds.length > 0
            ? `Holds: ${fact.holds.slice(0, HELD_SHOWN).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
            : 'Holds no queued Issue now',
          'The Issue this signal files is admitted despite the red doctor; every other start of the project waits.',
          `Red since: ${iso(since)}`,
        ],
        reproduce: `${fact.command} (in the main checkout of ${fact.project}); factory read queue`,
      },
    ]
  })
}
