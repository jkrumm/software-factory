import {
  BOTTLENECK_DAYS,
  BOTTLENECK_HOURS,
  type BottleneckModel,
  type BottleneckUses,
  type LimitHourView,
  type LimitKind,
  limitNowWords,
  type LimitParts,
  type NowLimit,
  isCureLimit,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import { heldTotals, type MergeReading, triedAgainst, restOf } from '../domains/improve/bottleneck.ts'
import { judgeHour, liveWindows, placesOfProject, type SampleSet } from '../domains/improve/limit-hour.ts'
import type { MergeLines } from '../domains/improve/ports.ts'
import { placesProject } from '../domains/improve/limit-now.ts'
import { readCiSpans, readClasses, readLend, readMergeFigures, readPlaces } from '../read/bottleneck.ts'
import { readHourInput, readLimitHour, readLimitHours } from '../read/limit-hours.ts'
import { readCureFacts } from '../read/limit-cure.ts'
import { readLimitNow } from '../read/limit-now.ts'
import { idleWords } from '../read/now-head.ts'
import { readStopped } from '../read/stopped.ts'
import { reportLine } from '../kernel/telemetry.ts'
import { readMachineChanges } from '../read/machine-changes.ts'
import type { readProductRows } from '../read/product-rows.ts'
import { overlapOf } from '../read/throughput-account.ts'
import { cureIssuesOf, limitCure } from './next-cure.ts'

const HOUR_MS = 3_600_000
/** The classes of a limit of this minute are read over this long. */
const NOW_MS = 30 * 60_000
const TRIED = 12

export interface BottleneckDeps {
  sql: SQL
  rows: Awaited<ReturnType<typeof readProductRows>>
  ciCap: number
  /** the host's merge lines now; absent, the running hour says its merge line is not known */
  mergeLines?: MergeLines
}

/** The limit the room is about: of this minute, or of one hour with what was corrected. */
interface Subject {
  kind: LimitKind
  /** null: none, or a work repo, which the room does not name */
  project: string | null
  /** the project as it is stored: cures and changes are matched by it */
  stored: string | null
  /** of one hour, not of this minute: what waits now says nothing about it */
  past: boolean
  since: string | null
  proof: NowLimit['proof']
  corrected: BottleneckModel['corrected']
  /** the limit's sentence: this minute's is the one `/v1/limit` says, which names a count only when it is what holds */
  words: string
  /** what its figures are read over */
  from: Date
  to: Date
  parts: LimitParts | null
  /** how the merge line of `parts` is read: the running hour counts its live lines, an hour that is over says `never` */
  merge: MergeReading
  /** of a past places hour: the Issues in line for the project's places, the mean of its looks; null: none are kept */
  waited: number | null
}

const startOfHour = (at: Date): Date => new Date(Math.floor(at.getTime() / HOUR_MS) * HOUR_MS)

/** A product the factory names; null for a work repo and an unknown project. */
const productOf = ({ rows }: BottleneckDeps, project: string | null): string | null =>
  (project && rows.rowOf(project)) || null

/** The project whose places held the most over an hour's looks, and the mean of its Issues in line; null: none. */
function placesOfHour(sets: readonly SampleSet[]): { project: string; waited: number } | null {
  // only claim and lane waits: the hour's `parts.projects` sums memory and quota waits too
  const top = placesProject(sets)
  return top && top.held > 0 ? { project: top.project, waited: Math.round(top.held / sets.length) } : null
}

/**
 * The parts of the hour that is running, its live merge lines counted in. While this hour has no sample yet, the other
 * figures are the hour before's, but its merge line is still this hour's: only an hour that is over may say "never".
 */
async function runningParts(deps: BottleneckDeps, now: Date): Promise<{ parts: LimitParts; merge: MergeReading }> {
  const hour = startOfHour(now)
  const input = await readHourInput(deps.sql, hour, deps.ciCap)
  const lines = deps.mergeLines ? await deps.mergeLines.lines() : null
  const live = lines?.ok ? liveWindows(lines.value, now) : []
  const merge: MergeReading = lines?.ok ? 'running' : 'unread'
  const parts = judgeHour({ ...input, windows: [...input.windows, ...live] }).parts
  if (input.sets.length > 0) return { parts, merge }
  const before = judgeHour(await readHourInput(deps.sql, new Date(hour.getTime() - HOUR_MS), deps.ciCap)).parts
  return { parts: { ...before, merge: parts.merge }, merge }
}

async function present(deps: BottleneckDeps, now: Date): Promise<Subject> {
  const limit = await readLimitNow(deps.sql, now, { productOf: (project) => productOf(deps, project) })
  const kind = (limit?.kind ?? 'unknown') as LimitKind
  const running = kind === 'unknown' ? null : await runningParts(deps, now)
  return {
    kind,
    project: limit?.project ?? null,
    stored: limit?.project ?? (await readCureFacts(deps.sql, 1)).present?.project ?? null,
    past: false,
    since: limit?.since ?? null,
    proof: limit?.proof ?? [],
    corrected: null,
    words: limit?.words ?? limitNowWords('unknown'),
    from: new Date(now.getTime() - NOW_MS),
    to: now,
    parts: running?.parts ?? null,
    merge: running?.merge ?? 'over',
    waited: null,
  }
}

function proofOfHour(view: LimitHourView): NowLimit['proof'] {
  if (view.figure === null || view.parts === null) return []
  const found =
    view.unit === 'min'
      ? { words: 'minutes of the hour that found it', value: view.figure, unit: 'min' }
      : { words: 'looks of the hour that found it', value: view.figure, unit: 'looks' }
  return [
    ...(view.kind === 'other' || view.kind === 'unknown' ? [] : [found]),
    { words: 'looks taken', value: view.parts.sets, unit: 'looks' },
    { words: 'Issues waiting for room', value: view.parts.waiting, unit: 'Issues' },
  ]
}

async function past(deps: BottleneckDeps, hour: Date): Promise<Subject> {
  const view = await readLimitHour(deps.sql, hour)
  const rule = view.kind ?? 'unknown'
  const kind = view.corrected?.kind ?? rule
  const places =
    rule === 'places' || kind === 'places' ? placesOfHour((await readHourInput(deps.sql, hour, deps.ciCap)).sets) : null
  const projectOf = (one: LimitKind): string | null => {
    if (one === 'merge') return view.parts?.merge?.project ?? null
    return one === 'places' ? (places?.project ?? null) : null
  }
  const project = projectOf(kind)
  const word = (one: LimitKind) => limitNowWords(one, { product: productOf(deps, projectOf(one)) })
  return {
    kind,
    project: productOf(deps, project) === null ? null : project,
    stored: project,
    past: true,
    merge: 'over',
    since: view.since,
    proof: view.corrected ? [] : proofOfHour(view),
    words: word(kind),
    corrected: view.corrected && {
      from: word(rule),
      to: word(view.corrected.kind),
      why: view.corrected.why,
      by: view.corrected.by,
      at: view.corrected.at,
    },
    from: hour,
    to: new Date(hour.getTime() + HOUR_MS),
    parts: view.parts,
    waited: places?.waited ?? null,
  }
}

async function usesOf(deps: BottleneckDeps, subject: Subject, now: Date): Promise<BottleneckUses | null> {
  const { kind, project, from, to, parts } = subject
  const parted: BottleneckUses = { form: 'parts', rows: subject.proof }
  if (kind === 'idle' || kind === 'quiet' || kind === 'unknown') return null
  if (kind === 'processor' || kind === 'memory') {
    const unit = kind === 'processor' ? 'cores' : 'GB'
    const rows = await readClasses(deps.sql, { from, to, unit })
    if (rows.length === 0) return parted
    return { form: 'classes', unit, total: Math.round(rows.reduce((sum, row) => sum + row.value, 0) * 10) / 10, rows }
  }
  if (kind === 'accounts') return { form: 'accounts' }
  if (kind === 'ci') {
    // one window for both figures: they are read in one sentence
    const window = { from: subject.past ? from : new Date(now.getTime() - HOUR_MS), to }
    const cap = parts?.ci.cap ?? deps.ciCap
    const { peak, minutesAtCap } = overlapOf(await readCiSpans(deps.sql, window.from, window.to), window, cap)
    return { form: 'ci', peak, cap, minutesAtCap }
  }
  if (project === null) return parted
  if (kind === 'merge') return { form: 'merge', ...(await readMergeFigures(deps.sql, project, to)) }
  if (kind !== 'places') return parted
  // an hour records what waited, not how many places there were nor who had set them
  if (subject.past) {
    if (subject.waited === null) return parted
    return { form: 'parts', rows: [{ words: 'in line for a place', value: subject.waited, unit: 'Issues' }] }
  }
  const places = await readPlaces(deps.sql, project, now)
  if (!places) return parted
  const { sample, ...facts } = places
  const waiting = sample ? placesOfProject(sample, project) : 0
  return { form: 'places', ...facts, waiting }
}

/** Who holds the mini's cores now, whatever the limit is. */
async function miniOf(deps: BottleneckDeps, { past, from, to }: Subject): Promise<BottleneckModel['mini']> {
  if (past) return null
  const rows = await readClasses(deps.sql, { from, to, unit: 'cores' })
  if (rows.length === 0) return null
  return { total: Math.round(rows.reduce((sum, row) => sum + row.value, 0) * 10) / 10, rows }
}

/** The changes made for this limit: those whose Issue cures it and those that name it. */
async function triedOf(deps: BottleneckDeps, { kind, stored }: Subject, now: Date): Promise<BottleneckModel['tried']> {
  if (kind === 'idle' || kind === 'quiet' || kind === 'unknown') return []
  const [changes, cures] = await Promise.all([
    readMachineChanges(deps.sql, { now, days: BOTTLENECK_DAYS, kind: 'all' }),
    isCureLimit(kind) ? cureIssuesOf(deps.sql, { kind, project: stored }) : new Set<string>(),
  ])
  return changes
    .filter((change) => triedAgainst(change, { kind, project: stored }, cures as ReadonlySet<string>))
    .filter((change) => change.project === null || productOf(deps, change.project) !== null)
    .slice(0, TRIED)
    .map((change) => ({
      at: change.at,
      what: change.what,
      figure: change.figure,
      before: change.before?.text ?? null,
      after: change.after?.text ?? null,
      verdict: change.verdict,
      issue: change.issue,
    }))
}

async function lendOf(deps: BottleneckDeps, subject: Subject, now: Date): Promise<BottleneckModel['lend']> {
  const { kind, project } = subject
  const product = productOf(deps, project)
  if (kind !== 'places' || subject.past || project === null || product === null) return null
  const lend = await readLend(deps.sql, project, now)
  return {
    ...lend,
    project,
    product,
    elsewhere: lend.elsewhere.flatMap(({ project: other, ...rest }) => {
      const name = productOf(deps, other)
      return name === null ? [] : [{ product: name, ...rest }]
    }),
  }
}

/** The idle head's words; a drain that cannot be read is said, never taken for none. */
async function idleOf(deps: BottleneckDeps, now: Date): Promise<NonNullable<BottleneckModel['idle']>> {
  // the host's zone is the owner's, as for the head of `/v1/now`
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  try {
    return idleWords({ stopped: await readStopped(deps.sql, now, (project) => productOf(deps, project)), now, zone })
  } catch (error) {
    reportLine('warn', `the limit read has no drain: ${String(error)}`, 'read.now_part_failed', { part: 'drain' })
    return idleWords({ stopped: null, now, zone })
  }
}

/** The room behind the limit (`GET /v1/bottleneck`), of this minute or of `hour`. */
export async function bottleneck(deps: BottleneckDeps, now: Date, hour: Date | null): Promise<BottleneckModel> {
  const subject = hour ? await past(deps, hour) : await present(deps, now)
  const { kind, project, parts } = subject
  const product = productOf(deps, project)
  const [uses, mini, tried, cure, lend, hours] = await Promise.all([
    usesOf(deps, subject, now),
    miniOf(deps, subject),
    triedOf(deps, subject, now),
    // this minute's cure is the one `/v1/limit` names: it reads the open stretch itself
    limitCure(
      deps.sql,
      now,
      (repo) => Boolean(deps.rows.rowOf(repo)),
      subject.past ? { kind, project: subject.stored } : undefined,
    ),
    lendOf(deps, subject, now),
    readLimitHours(deps.sql, { now, hours: BOTTLENECK_HOURS }),
  ])
  const held = hours.map((view) => ({ hour: view.hour, kind: view.corrected?.kind ?? view.kind }))
  return {
    at: now.toISOString(),
    hour: hour?.toISOString() ?? null,
    kind,
    words: subject.words,
    project,
    product,
    since: subject.since,
    ...(kind === 'idle' && !subject.past ? { idle: await idleOf(deps, now) } : {}),
    proof: subject.proof,
    corrected: subject.corrected,
    mini,
    uses,
    rest: parts ? restOf(kind, parts, subject.merge) : [],
    held: { hours: held.toReversed(), totals: heldTotals(held.map((one) => one.kind)) },
    tried,
    ...cure,
    lend,
  }
}
