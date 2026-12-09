import type { ProjectIndexModel, ProjectIndexRow } from '@software-factory/contract'

/**
 * The Projects section of the Factory page: which projects have something to look at and why. A line carries three
 * figures, the Issues left, the hygiene findings and the production status; a project with none of them is folded into
 * one line. The read is `GET /v1/projects` (`ProjectIndexRow`), the screen `components/factory/projects.tsx`.
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** "now", "12 min", "3 h", "2 d": an age in a line, the words without "ago". */
export function ageShort(ms: number): string {
  if (ms < MINUTE) return 'now'
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)} min`
  if (ms < DAY) return `${Math.floor(ms / HOUR)} h`
  return `${Math.floor(ms / DAY)} d`
}

/** A finding raised for longer than this has been left standing, not just found. */
export const STANDING_FINDING_MS = 7 * DAY

/** What an exception is, worst first. */
export type Severity = 'clean' | 'open' | 'standing' | 'regressed' | 'incident'

const RANK: Record<Severity, number> = { clean: 0, open: 1, standing: 2, regressed: 3, incident: 4 }

export interface ProjectLine {
  name: string
  group: string
  /** Issues not started or in work: the Issues left to do */
  left: number
  running: number
  /** Issues in Watch: shipped, their watch is on; they are not left to do */
  watching: number
  /** a queue switch holds the project: its Issues are held, not waiting for a lead */
  held: boolean
  /** probes of the newest weekly pass that did not end clean; null: no pass ran (a work repo, or one never swept) */
  gaps: number | null
  probes: number
  /** findings of that pass: the probes' and the document judgment's */
  findings: number
  /** how long the longest-standing finding has stood; null: none */
  standingMs: number | null
  /** the production status: an incident open, or a regression whose Issue is still open */
  production: 'incident' | 'regressed' | null
  productionSince: string | null
  severity: Severity
}

export function lineOf(row: ProjectIndexRow, now: number): ProjectLine {
  const { queue, hygiene, production } = row
  const left = row.counts.work.notStarted + row.counts.work.inWork
  const gaps = hygiene.run === 0 ? null : hygiene.run - hygiene.clean
  const standingMs = hygiene.oldestFindingAt ? Math.max(0, now - Date.parse(hygiene.oldestFindingAt)) : null
  const status = production.incidents > 0 ? 'incident' : production.regressionAt ? 'regressed' : null
  const severity: Severity =
    status === 'incident'
      ? 'incident'
      : status === 'regressed'
        ? 'regressed'
        : standingMs !== null && standingMs > STANDING_FINDING_MS
          ? 'standing'
          : left > 0 || (gaps ?? 0) > 0 || hygiene.findings > 0
            ? 'open'
            : 'clean'
  return {
    name: row.name,
    group: row.group,
    left,
    running: row.counts.work.running,
    watching: row.counts.work.checking,
    held: queue.state !== 'run',
    gaps,
    probes: hygiene.run,
    findings: hygiene.findings,
    standingMs,
    production: status,
    productionSince:
      status === 'incident' ? production.incidentAt : status === 'regressed' ? production.regressionAt : null,
    severity,
  }
}

export interface ProjectLines {
  /** the projects with something, the worst first, then the most Issues left, then by name */
  lines: ProjectLine[]
  /** the projects with nothing to look at */
  clean: string[]
}

export function projectLines(model: ProjectIndexModel, now: number): ProjectLines {
  const all = model.projects.map((row) => lineOf(row, now))
  const lines = all
    .filter((line) => line.severity !== 'clean')
    .sort(
      (a, b) =>
        RANK[b.severity] - RANK[a.severity] ||
        b.left - a.left ||
        (b.gaps ?? 0) - (a.gaps ?? 0) ||
        a.name.localeCompare(b.name),
    )
  const clean = all
    .filter((line) => line.severity === 'clean')
    .map((line) => line.name)
    .sort((a, b) => a.localeCompare(b))
  return { lines, clean }
}

// -- words ---------------------------------------------------------------------------------------------------------------

/** "3 left" with what runs: "3 left, 1 running"; a project under the owner's switch says so; none left is a dash. */
export function leftWords(line: ProjectLine): string {
  if (line.left === 0) return line.watching > 0 ? `${line.watching} in Watch` : 'None left'
  if (line.held) return `${line.left} behind your switch`
  return line.running > 0 ? `${line.left} left, ${line.running} running` : `${line.left} left`
}

/** "5 of 13 probes not clean, 3 d": how long the oldest finding has stood; a project never swept is a dash. */
export function hygieneWords(line: ProjectLine): string {
  if (line.gaps === null) return '\u2013'
  const stood = line.standingMs === null ? '' : `, ${ageShort(line.standingMs)}`
  if (line.gaps > 0) return `${line.gaps} of ${line.probes} probes not clean${stood}`
  // every probe ended clean, but the judgment of the repo's files raised findings
  return line.findings > 0
    ? `${line.findings} judgment ${line.findings === 1 ? 'finding' : 'findings'}${stood}`
    : 'Clean'
}

export const PRODUCTION_WORDS = { incident: 'Incident open', regressed: 'Regressed' } as const

/** "Incident open, 3 h": what the status is and how long it has stood. */
export function productionWords(line: ProjectLine, now: number): string {
  if (!line.production) return 'Quiet'
  const since = line.productionSince ? `, ${ageShort(now - Date.parse(line.productionSince))}` : ''
  return `${PRODUCTION_WORDS[line.production]}${since}`
}
