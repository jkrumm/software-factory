import {
  hygieneFinder,
  MAX_TEXT_CHARS,
  type HygieneAnswer,
  type HygieneCandidate,
  type HygieneFinding,
  type HygieneRequest,
  HYGIENE_DEFAULTS,
} from '@software-factory/contract'
import type { HygieneJudgment, HygienePassRecord } from './ports.ts'
import { PARKED_KEY } from '../../kernel/recurring-findings.ts'
import { WORKFLOWS } from '../../kernel/workflows.ts'
import { MAX_SIGNALS_PER_PASS } from '../../kernel/signal-budget.ts'
import {
  isIdle,
  MAX_EVIDENCE_LINES,
  PROBES,
  type ProbeFinding,
  type Scope,
  type SweepReport,
  type SweptCandidate,
} from './hygiene-model.ts'

/** Slots the judgment keeps: the deterministic findings may take `MAX_SIGNALS_PER_PASS - JUDGMENT_RESERVE`. */
const JUDGMENT_RESERVE = 2
export const MAX_PROBE_SIGNALS = MAX_SIGNALS_PER_PASS - JUDGMENT_RESERVE

/** A failed judgment is asked again until this many attempts have been made. */
const MAX_JUDGMENT_ATTEMPTS = WORKFLOWS.hygiene.retry.tries

/** The key prefix of a filed or over-budget judgment finding, so a probe key and a judgment key never meet. */
export const JUDGMENT_PREFIX = 'judgment:'

const byKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** Probe order (`PROBES`), within a probe the larger finding first, ties by key. */
export function rankProbeFindings(findings: readonly ProbeFinding[]): ProbeFinding[] {
  return [...findings].sort(
    (a, b) => PROBES.indexOf(a.probe) - PROBES.indexOf(b.probe) || b.count - a.count || byKey(a.key, b.key),
  )
}

/** The first `MAX_PROBE_SIGNALS` ranked findings are filed; the rest are named, never dropped. */
export function probeBudget(ranked: readonly ProbeFinding[]): { file: ProbeFinding[]; overBudget: ProbeFinding[] } {
  return { file: ranked.slice(0, MAX_PROBE_SIGNALS), overBudget: ranked.slice(MAX_PROBE_SIGNALS) }
}

/** What a pass knows of a project that may own a finding: the text intake and the checker know it by, and its name. */
export interface OwnerRef {
  repoText: string
  name: string
}

/** A probe's own word for a repo, as a key segment: lower-case letters and digits, dashes between. */
const slugOf = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'unnamed'

/**
 * Settles whose a declared probe's finding is. `owner` as the probe wrote it (a project's name or repo text) becomes that
 * project's repo text, or is dropped when it is the swept project itself. A line naming no project the factory knows is not
 * dropped: all of them for one name are one finding of the swept project, `probe:<name>:unknown-owner:<slug>`, which heals when
 * the probe stops naming it.
 */
export function resolveOwners(input: {
  findings: readonly ProbeFinding[]
  owners: ReadonlyMap<string, OwnerRef>
  self: string
}): ProbeFinding[] {
  const resolved: ProbeFinding[] = []
  const unknown = new Map<string, { name: string; owner: string; lines: ProbeFinding[] }>()
  for (const finding of input.findings) {
    if (finding.owner === undefined) {
      resolved.push(finding)
      continue
    }
    const known = input.owners.get(finding.owner)
    if (!known) {
      const name = finding.key.split(':')[1] ?? 'probe'
      const key = `probe:${name}:unknown-owner:${slugOf(finding.owner)}`
      const entry = unknown.get(key) ?? { name, owner: finding.owner, lines: [] }
      entry.lines.push(finding)
      unknown.set(key, entry)
      continue
    }
    const { owner: _, ...rest } = finding
    resolved.push(known.repoText === input.self ? rest : { ...rest, owner: known.repoText })
  }
  for (const [key, entry] of unknown) {
    resolved.push({
      probe: 'probe',
      key,
      title: `Hygiene: probe ${entry.name} names a repo the factory does not know`,
      lines: [
        `The probe printed ${entry.lines.length} finding line(s) for "${entry.owner}", which is no project the factory knows:`,
        ...entry.lines.map((line) => `${line.key}: ${line.lines[0] ?? ''}`),
      ].slice(0, MAX_EVIDENCE_LINES),
      count: entry.lines.length,
    })
  }
  return resolved
}

/** What the judgment may file: the pass's budget minus the probe signals filed, never less than the reserve. */
export const judgmentBudget = (probeFiled: number): number =>
  Math.max(MAX_SIGNALS_PER_PASS - probeFiled, JUDGMENT_RESERVE)

/** The probe signals in a record's `filed` (a judgment finding's key carries the prefix). */
export const probeFiledCount = (record: Pick<HygienePassRecord, 'filed'>): number =>
  record.filed.filter((entry) => !entry.key.startsWith(JUDGMENT_PREFIX) && entry.key !== PARKED_KEY).length

const MAX_CANDIDATES = 20

/** The documents handed to the workflow: each path once (stale first), at most 20 of each list. */
function candidatesOf(report: Pick<SweepReport, 'stale' | 'slop'>): {
  stale: SweptCandidate[]
  slop: SweptCandidate[]
} {
  const stale = report.stale.slice(0, MAX_CANDIDATES)
  const seen = new Set(stale.map((c) => c.path))
  const slop = report.slop.filter((c) => !seen.has(c.path)).slice(0, MAX_CANDIDATES)
  return { stale, slop }
}

/** Where another project's tree is put inside the checkout. */
export const againstDir = (project: string): string => `against-${project}`

/** The other projects the documents of a judgment make claims about, each once. */
export const claimedProjects = (report: Pick<SweepReport, 'stale' | 'slop'>): string[] => {
  const { stale, slop } = candidatesOf(report)
  return [...new Set([...stale, ...slop].flatMap((candidate) => candidate.against ?? []))].sort(byKey)
}

/**
 * The documents to ask about once the other projects' trees are in the checkout: a document with claims about an `exported`
 * project says where its code is, one whose project could not be exported is not asked about (its claims would be read
 * against the wrong code).
 */
export function withClaims(
  report: Pick<SweepReport, 'stale' | 'slop'>,
  exported: ReadonlySet<string>,
): Pick<SweepReport, 'stale' | 'slop'> {
  const claimed = (list: SweptCandidate[]): HygieneCandidate[] =>
    list.flatMap(({ against, path, why }) => {
      if (against === undefined) return [{ path, why }]
      if (!exported.has(against)) return []
      return [{ path, why: `${why}; claims about ${against}: its code is under ${againstDir(against)}/` }]
    })
  const { stale, slop } = candidatesOf(report)
  return { stale: claimed(stale), slop: claimed(slop) }
}

/** The request for `factory-hygiene`; null when there is nothing to read or no budget left. */
export function requestOf(input: {
  repo: string
  cwd: string
  ref: string
  report: Pick<SweepReport, 'stale' | 'slop'>
  max: number
}): HygieneRequest | null {
  const { stale, slop } = candidatesOf(input.report)
  if (stale.length + slop.length === 0 || input.max < 1) return null
  return {
    repo: input.repo,
    cwd: input.cwd,
    ref: input.ref,
    stale: stale.map(({ path, why }) => ({ path, why })),
    slop: slop.map(({ path, why }) => ({ path, why })),
    max: Math.min(input.max, 10),
  }
}

export interface Checked {
  findings: HygieneFinding[]
  /** findings the factory dropped as not valid, each with why */
  rejected: { title: string; why: string }[]
  /** valid findings over `max` */
  overBudget: HygieneFinding[]
}

/** The factory's check of an answer: only candidate paths, one finding per kind and path, at most `max`. */
export function checkAnswer(answer: HygieneAnswer, request: HygieneRequest): Checked {
  const paths = new Set([...request.stale, ...request.slop].map((c) => c.path))
  const seen = new Set<string>()
  const valid: HygieneFinding[] = []
  const rejected: Checked['rejected'] = []
  for (const finding of answer.findings) {
    if (!paths.has(finding.path)) {
      rejected.push({ title: finding.title, why: `${finding.path} is not one of the documents asked about` })
      continue
    }
    const id = `${finding.kind}:${finding.path}`
    if (seen.has(id)) {
      rejected.push({ title: finding.title, why: `a ${finding.kind} finding for ${finding.path} exists already` })
      continue
    }
    seen.add(id)
    valid.push(finding)
  }
  return { findings: valid.slice(0, request.max), rejected, overBudget: valid.slice(request.max) }
}

export const judgmentKey = (finding: Pick<HygieneFinding, 'kind' | 'path'>): string =>
  `${JUDGMENT_PREFIX}${finding.kind}:${finding.path}`

/** Built from the kind and the path, never from the model's wording, so the same document reads as one pattern. */
export const judgmentTitle = (finding: Pick<HygieneFinding, 'kind' | 'path'>): string =>
  `Hygiene: ${finding.kind} document ${finding.path}`.slice(0, 512)

/** Why there is nothing to ask: a history scan that failed is said, not hidden behind an empty list. */
export const nothingToRead = (report: Pick<SweepReport, 'candidatesError'>): string =>
  report.candidatesError ? `the documents could not be listed: ${report.candidatesError}` : 'no document to read'

export interface Swept {
  repo: string
  ref: string
}

const shortRef = (ref: string): string => ref.slice(0, 7)

/** The seat the finding's Issue starts on (`lightRule` says the same): light, unless the fix is read from live telemetry. */
const seatLine = (sections: readonly Section[]): string =>
  sections.some((section) => hygieneFinder(section.key) === 'telemetry-lint')
    ? 'Seat: lead (the telemetry-lint fix is read from live telemetry)'
    : 'Seat: light (the probe turning green proves the fix)'

const sweptLine = (swept: Swept): string => `Swept: ${swept.repo} @ ${shortRef(swept.ref)}`

/** One finding of a batch: its key, its own title, the lines its section carries and the figure it is filed against (null: none). */
export interface Section {
  key: string
  title: string
  lines: string[]
  figure: number | null
  /** the finding names an advisory: its Issue starts in a paused project too */
  security?: boolean
  /** `ProbeFinding.procedure` */
  procedure?: string[]
}

/**
 * A probe finding's section: the probe and key, what the last Issue of the key did, the evidence lines and how to look again.
 * `via` is the project whose probe measured it, when the Issue is filed in another project (the owner of the subject).
 */
export function probeSection(finding: ProbeFinding, last: string | null = null, via?: string): Section {
  const { measure } = finding
  return {
    key: finding.key,
    title: finding.title,
    figure: finding.count,
    ...(finding.security ? { security: true } : {}),
    ...(finding.procedure ? { procedure: finding.procedure } : {}),
    lines: [
      `Probe: ${finding.probe} (${finding.key})`,
      ...(via === undefined ? [] : [`Measured by the probe of ${via}, which is where \`Reproduce\` runs.`]),
      ...(measure
        ? [
            `Measured: ${measure.value} ${measure.unit}; it counts as fixed when it is ${measure.op} ${measure.fixed} ${measure.unit}.`,
          ]
        : []),
      ...(last === null ? [] : [last]),
      `Evidence (${finding.count} item(s), up to the first ${finding.lines.length} lines):`,
      ...finding.lines,
      ...(finding.plan ?? []),
      finding.reproduce !== undefined
        ? `Reproduce: ${finding.reproduce}`
        : finding.probe === 'check'
          ? 'Reproduce: make check'
          : 'Sweep: factory loop list',
    ],
  }
}

/** An `llms.txt` is a generator's output where the repo has one, so its fix is never a rewrite by hand. */
const LLMS_FIX =
  "regenerate it with the repo's generator; where none exists, edit the false claim only, never rewrite the file"
export const LLMS_FILE = /(^|\/)llms(-full)?\.txt$/

/** A judgment finding's section: where it was read, the evidence, the fix. */
export function judgmentSection(finding: HygieneFinding, swept: Swept): Section {
  return {
    key: judgmentKey(finding),
    title: judgmentTitle(finding),
    figure: null,
    lines: [
      `Judgment: ${finding.kind} document ${finding.path}`,
      `Finding: ${finding.title}`,
      `Evidence: ${finding.evidence}`,
      ...(LLMS_FILE.test(finding.path) ? [`Fix: ${LLMS_FIX}`, `To fix: ${finding.fix}`] : [`Fix: ${finding.fix}`]),
      `Reproduce: read ${finding.path} at ${shortRef(swept.ref)} against the code it describes`,
    ],
  }
}

/** Headroom under `MAX_TEXT_CHARS` for the header and the cut markers. */
const TEXT_BUDGET = MAX_TEXT_CHARS - 1_000

/**
 * One pass's findings of one repo as one signal: what was swept and the seat once, then a section per finding, each headed by
 * its key (a key heals or reopens by itself). A text over the signal's limit is shared out evenly: a section over its share
 * is cut and says so, so one long upgrade plan cannot push a finding out of the Issue.
 */
export function batchSignalText(sections: readonly Section[], swept: Swept): string {
  const procedures = [...new Set(sections.flatMap((s) => (s.procedure ? [s.procedure.join('\n')] : [])))]
  const shared = procedures.reduce((chars, text) => chars + text.length, 0)
  const share = Math.floor((TEXT_BUDGET - shared) / Math.max(sections.length, 1))
  const bodies = sections.map((section, index) => {
    const text = [`## ${index + 1} of ${sections.length}: ${section.key}`, ...section.lines].join('\n')
    return text.length > share ? `${text.slice(0, share)}\n… (cut here: the pass record keeps the rest)` : text
  })
  return [
    sweptLine(swept),
    seatLine(sections),
    sections.length === 1
      ? 'One finding.'
      : `${sections.length} findings, one section each; a key heals or reopens by itself.`,
    '',
    bodies.join('\n\n'),
    ...procedures.map((text) => `\n${text}`),
  ].join('\n')
}

/** The Issue's title: the finding's own for one, else the kinds it covers and the repo. Built from keys, never from counts. */
export function batchTitle(sections: readonly Section[], swept: Swept): string {
  const [only] = sections
  if (sections.length === 1 && only) return only.title
  const kinds = [...new Set(sections.map((section) => hygieneFinder(section.key)))]
  return `Hygiene: ${kinds.join(', ')} (${swept.repo})`.slice(0, 512)
}

/** What intake matches the batch by: the same findings of one repo are one subject, whatever the pass or the day. */
export function batchSubject(sections: readonly Section[]): string {
  const keys = sections.map((section) => section.key).sort()
  return `batch:${new Bun.CryptoHasher('sha256').update(keys.join('\n')).digest('hex').slice(0, 16)}`
}

// ---- which work is due ----------------------------------------------------------------------------------------------------

export type HygieneWork =
  | { kind: 'none' }
  | { kind: 'full'; repo: string }
  | { kind: 'steady'; repo: string }
  | { kind: 'daily'; repo: string; lastFull: HygienePassRecord | null }
  | { kind: 'retry'; repo: string; row: HygienePassRecord }

/** The `ref` of a pass whose checkout could not be made. */
export const NO_REF = 'none'

/** A recorded pass's scope: a pass recorded before the daily scope was a full one. */
const scopeOf = (row: Pick<HygienePassRecord, 'report'>): Scope => row.report.scope ?? 'full'

/**
 * The next work for this tick, at most one project. A project whose newest full pass is older than `everyMs` (or has none) is
 * due a full pass, never-swept first, then oldest. Otherwise one whose newest pass of any scope is older than `dailyMs` is
 * due a daily pass (the cheap probes; `dailyMs` 0 is off), the full ones first. Otherwise a project whose newest full pass is
 * within `everyMs` and whose judgment failed, with attempts left and `retryMs` gone since the attempt, is due a
 * judgment-only retry. `rows` holds the newest pass of each repo and scope. `allow` null is every project.
 *
 * An idle repo (no commit on its default branch for `idleAfterDays`, read from its newest pass) is due its full pass monthly
 * (`monthlyMs`), the document judgment and the `deps` refresh with it; in between its weekly pass is `steady` (the rest of the
 * catalogue). Full first, then steady, then daily.
 */
export function planHygiene(input: {
  projects: readonly string[]
  rows: readonly HygienePassRecord[]
  now: Date
  everyMs: number
  dailyMs?: number
  retryMs: number
  allow: readonly string[] | null
  /** a project's own `hygiene.idleAfterDays`; undefined is the catalogue's default */
  idleAfterDays?: (repo: string) => number | undefined
  monthlyMs?: number
}): HygieneWork {
  const { now } = input
  const dailyMs = input.dailyMs ?? 0
  const newest = new Map<string, HygienePassRecord>()
  const newestFull = new Map<string, HygienePassRecord>()
  const newestWeekly = new Map<string, HygienePassRecord>()
  for (const row of input.rows) {
    const any = newest.get(row.repo)
    if (!any || row.at.getTime() > any.at.getTime()) newest.set(row.repo, row)
    if (scopeOf(row) === 'daily') continue
    const weekly = newestWeekly.get(row.repo)
    if (!weekly || row.at.getTime() > weekly.at.getTime()) newestWeekly.set(row.repo, row)
    if (scopeOf(row) !== 'full') continue
    const full = newestFull.get(row.repo)
    if (!full || row.at.getTime() > full.at.getTime()) newestFull.set(row.repo, row)
  }
  const repos = input.projects.filter((repo) => input.allow === null || input.allow.includes(repo)).sort(byKey)
  // A pass that made no checkout ran no probe at all: it is asked again after the retry gap, not after a week or a day.
  const gapOf = (row: HygienePassRecord | undefined, normal: number): number =>
    row?.ref === NO_REF ? input.retryMs : normal
  const due = (row: HygienePassRecord | undefined, normal: number): boolean =>
    !row || row.at.getTime() <= now.getTime() - gapOf(row, normal)
  const oldest = (a: string, b: string): number =>
    (newest.get(a)?.at.getTime() ?? 0) - (newest.get(b)?.at.getTime() ?? 0)

  const monthlyMs = input.monthlyMs ?? HYGIENE_DEFAULTS.monthlyDays * 86_400_000
  const idle = (repo: string): boolean =>
    isIdle({
      lastCommitAt: newest.get(repo)?.report.lastCommitAt,
      idleAfterDays: input.idleAfterDays?.(repo),
      now,
    })

  const full = repos.filter((repo) => due(newestFull.get(repo), idle(repo) ? monthlyMs : input.everyMs)).sort(oldest)[0]
  if (full !== undefined) return { kind: 'full', repo: full }

  const steady = repos.filter((repo) => idle(repo) && due(newestWeekly.get(repo), input.everyMs)).sort(oldest)[0]
  if (steady !== undefined) return { kind: 'steady', repo: steady }

  const daily = dailyMs > 0 ? repos.filter((repo) => due(newest.get(repo), dailyMs)).sort(oldest)[0] : undefined
  if (daily !== undefined) return { kind: 'daily', repo: daily, lastFull: newestFull.get(daily) ?? null }

  const retries = repos.flatMap((repo) => {
    const row = newestFull.get(repo)
    if (!row) return []
    const { judgment } = row
    const retry =
      judgment.outcome === 'failed' &&
      judgment.attempts < MAX_JUDGMENT_ATTEMPTS &&
      (judgment.judgedAt === null || judgment.judgedAt.getTime() <= now.getTime() - input.retryMs)
    return retry ? [row] : []
  })
  const next = retries.sort((a, b) => (a.judgment.judgedAt?.getTime() ?? 0) - (b.judgment.judgedAt?.getTime() ?? 0))[0]
  return next ? { kind: 'retry', repo: next.repo, row: next } : { kind: 'none' }
}

export const skipped = (reason: string): HygieneJudgment => ({
  outcome: 'skipped',
  attempts: 0,
  judgedAt: null,
  reason,
  findings: [],
})
