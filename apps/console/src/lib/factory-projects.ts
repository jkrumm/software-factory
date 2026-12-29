import { NOW_WORDS } from '@software-factory/contract'
import type { ProjectIndexModel, ProjectIndexRow, ReasonCount } from '@software-factory/contract'
import { format } from './format.ts'

/**
 * The Projects section of the Figures page: which projects have something to look at and why. A line carries three
 * figures, the Issues left, the hygiene findings and the production sentence; a project with none of them is folded into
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
  /** Issues not started or at work: the Issues left to do */
  left: number
  running: number
  /** Issues in Watch: shipped, their watch is on; they are not left to do, and the production sentence counts them */
  watching: number
  /** a queue switch holds the project: its Issues are held, not waiting for a lead */
  held: boolean
  /** findings of the newest full pass; null: no pass ran (a work repo, or one never swept) */
  findings: number | null
  /** probes of that pass that could not run: not findings, and not clean */
  notRun: number
  /** its document judgment: only `answered` has judged the documents */
  judgment: ProjectIndexRow['hygiene']['outcome']
  /** how long the longest-standing finding has stood; null: none */
  standingMs: number | null
  /** the production status: an incident open, or a regression whose Issue is still open */
  production: 'incident' | 'regressed' | null
  productionSince: string | null
  /** where the open regressions' fix furthest off stands; null with no regression */
  fix: ReasonCount | null
  severity: Severity
}

export function lineOf(row: ProjectIndexRow, now: number): ProjectLine {
  const { queue, hygiene, production } = row
  const left = row.counts.work.notStarted + row.counts.work.inWork
  const swept = hygiene.lastPassAt !== null
  const unchecked = swept && (hygiene.notRun > 0 || hygiene.outcome !== 'answered')
  const standingMs = hygiene.oldestFindingAt ? Math.max(0, now - Date.parse(hygiene.oldestFindingAt)) : null
  const status = production.incidents > 0 ? 'incident' : production.regressionAt ? 'regressed' : null
  const severity: Severity =
    status === 'incident'
      ? 'incident'
      : status === 'regressed'
        ? 'regressed'
        : standingMs !== null && standingMs > STANDING_FINDING_MS
          ? 'standing'
          : left > 0 || hygiene.findings > 0 || unchecked
            ? 'open'
            : 'clean'
  return {
    name: row.name,
    group: row.group,
    left,
    running: row.counts.work.running,
    watching: row.counts.work.checking,
    held: queue.state !== 'run',
    findings: swept ? hygiene.findings : null,
    notRun: hygiene.notRun,
    judgment: hygiene.outcome,
    standingMs,
    production: status,
    productionSince:
      status === 'incident' ? production.incidentAt : status === 'regressed' ? production.regressionAt : null,
    fix: status === 'regressed' ? production.regressionFix : null,
    severity,
  }
}

export interface ProjectLines {
  /** the projects with something, the worst first, then the most Issues left, then by name */
  lines: ProjectLine[]
  /** the projects with nothing to look at */
  clean: string[]
}

/** Among regressions the one whose fix is furthest off comes first; every other line ranks alike. */
const FIX_RANK: Record<ReasonCount, number> = { notStarted: 0, inWork: 1, checking: 2 }
const fixRank = (line: ProjectLine): number => (line.severity === 'regressed' && line.fix ? FIX_RANK[line.fix] : 0)

export function projectLines(model: ProjectIndexModel, now: number): ProjectLines {
  const all = model.projects.map((row) => lineOf(row, now))
  const lines = all
    .filter((line) => line.severity !== 'clean')
    .sort(
      (a, b) =>
        RANK[b.severity] - RANK[a.severity] ||
        fixRank(a) - fixRank(b) ||
        b.left - a.left ||
        (b.findings ?? 0) - (a.findings ?? 0) ||
        a.name.localeCompare(b.name),
    )
  const clean = all
    .filter((line) => line.severity === 'clean')
    .map((line) => line.name)
    .sort((a, b) => a.localeCompare(b))
  return { lines, clean }
}

// -- words ---------------------------------------------------------------------------------------------------------------

/** "3, 1 running": the Issues left and how many a lead works on now; a project under the owner's switch says so. */
export function leftWords(line: ProjectLine): string {
  if (line.left === 0) return 'None'
  if (line.held) return `${line.left}, ${NOW_WORDS.pausedByYou.word}`
  return line.running > 0 ? `${line.left}, ${line.running} running` : String(line.left)
}

export interface HygieneWords {
  /** the findings and the age of the oldest; with none, "Clean" only when everything ran; "Not checked yet" before the first pass */
  found: string
  /** what did not run: never a finding, said apart and quietly */
  note: string | null
}

/** "5 findings, oldest 3 d" and, apart from it, "1 check did not run": what the newest full pass found. */
export function hygieneWords(line: ProjectLine): HygieneWords {
  if (line.findings === null) return { found: 'Not checked yet', note: null }
  const notes: string[] = []
  if (line.notRun > 0) notes.push(`${line.notRun} ${line.notRun === 1 ? 'check' : 'checks'} did not run`)
  if (line.judgment !== 'answered') notes.push('docs not checked')
  const note = notes.join(', ')
  if (line.findings === 0) return note ? { found: 'No findings', note } : { found: 'Clean', note: null }
  const single = line.findings === 1
  // a pass of this minute has nothing to say about age
  const stood = line.standingMs === null || line.standingMs < MINUTE ? null : ageShort(line.standingMs)
  const age = stood === null ? '' : single ? `, ${stood} old` : `, oldest ${stood}`
  return { found: `${line.findings} ${single ? 'finding' : 'findings'}${age}`, note: note || null }
}

/** Where a regression's fix stands, as it reads after "Regressed, ". */
const FIX_WORDS: Record<ReasonCount, string> = {
  notStarted: 'fix queued',
  inWork: 'fix at work',
  checking: 'fix in Watch',
}

/** "Incident open since 6 Dec", "Regressed, fix at work", "2 Issues in Watch", or nothing: what production has to say. */
export function productionWords(line: ProjectLine): string {
  if (line.production === 'incident') {
    const since = line.productionSince ? ` since ${format.date(new Date(line.productionSince), 'day')}` : ''
    return `Incident open${since}`
  }
  if (line.production === 'regressed') return line.fix ? `Regressed, ${FIX_WORDS[line.fix]}` : 'Regressed'
  return line.watching > 0 ? `${line.watching} ${line.watching === 1 ? 'Issue' : 'Issues'} in Watch` : ''
}
