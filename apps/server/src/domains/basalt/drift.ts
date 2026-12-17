import { createHash } from 'node:crypto'
import * as z from 'zod'
import { localDay, OWNER_DAY_HOUR } from '../../kernel/clock.ts'

/**
 * The Basalt Maintainer's drift job, as rules (row tm-basalt-drift). A daily read of what the three libraries and their
 * consumers say, folded into one hash: an unchanged hash wakes nobody and files nothing; a changed one is stored with the
 * parts and the diff, so the shift reads what moved, not a snapshot. Pure: the reads are ports (`ports.ts`).
 */

/** The owner's three libraries; each is a project of the factory under the same name and an npm package. */
export const LIBRARIES = ['basalt-ui', 'basalt-server', 'basalt-config'] as const
export type Library = (typeof LIBRARIES)[number]
export const isLibrary = (name: string): name is Library => (LIBRARIES as readonly string[]).includes(name)

/** The team member the wake reasons are for (`team:basalt-maintainer` in the event log). */
export const MAINTAINER = 'basalt-maintainer'

/** A library Issue that has stayed queued or waiting this long is a wake reason. */
export const WAITING_MS = 2 * 3_600_000

/** What the host's day is: the local calendar date, as the page window reads it. */
export const dayOf = localDay

/** Whether the job acts at `now`: from 07:00 host time, and not twice on one day. */
export const driftDue = (now: Date, checkedDay: string | null): boolean =>
  now.getHours() >= OWNER_DAY_HOUR && checkedDay !== dayOf(now)

const Waivers = z.object({
  /** lint and doctor waivers in the consumer's basalt roots (disable directives and ejected parts) */
  total: z.number().int().min(0),
  /** those whose reason names the Issue that reports the gap, `upstream:<id>` (doctor check 15 reads the mark) */
  withUpstream: z.number().int().min(0),
  /** those whose reason ends `no basalt-ui gap`: deliberate, so not untagged; absent in runs stored before this count */
  noGap: z.number().int().min(0).optional(),
})
export type Waivers = z.infer<typeof Waivers>

const LibraryState = z.object({
  /** the newest tag of the library's default branch, null with none */
  tag: z.string().nullable(),
  /** commits of the default branch past that tag */
  commitsPast: z.number().int().min(0),
  /** changie fragments (`.changes/unreleased/*.yaml`) added since the newest tag, of this library's project or of none */
  fragments: z.number().int().min(0),
  /** set when `fragments` counts those added since the newest tag; a run stored before that count has none */
  countsSinceTag: z.boolean().optional(),
})
export type LibraryState = z.infer<typeof LibraryState>

const DriftIssue = z.object({
  id: z.string(),
  project: z.string(),
  state: z.string(),
  /** queued or waiting for `WAITING_MS` or more */
  waiting: z.boolean(),
  /** an Issue of a consumer that is about basalt (a bump or a port), not one of a library */
  adoption: z.boolean(),
})
export type DriftIssue = z.infer<typeof DriftIssue>

/** Everything the hash covers. Each part is state, never "since the last run", so a quiet day gives the same hash. */
export const DriftParts = z.object({
  /** npm's newest version of each library */
  npm: z.record(z.string(), z.string()),
  /** per consumer, the version each library is pinned at (several workspaces at different pins: the versions joined by a comma) */
  pins: z.record(z.string(), z.record(z.string(), z.string())),
  /** per consumer, the newest commit of its default branch under its basalt paths; null with none */
  basaltHead: z.record(z.string(), z.string().nullable()),
  waivers: z.record(z.string(), Waivers),
  libraries: z.record(z.string(), LibraryState),
  /** open Issues of the libraries and the adoption Issues of the consumers, by id */
  issues: z.array(DriftIssue),
  /** open referrals to the Basalt Maintainer, by key */
  handoffs: z.array(z.string()),
})
export type DriftParts = z.infer<typeof DriftParts>

export const REASON_KINDS = [
  'library_release',
  'pin_changed',
  'consumer_basalt_diff',
  'library_issue_waiting',
  'hand_off',
] as const
export type ReasonKind = (typeof REASON_KINDS)[number]

/** A wake reason for the Basalt Maintainer: one line it can act on. */
export interface Reason {
  kind: ReasonKind
  subject: string
  line: string
}

/** One part that moved: its place, and what it was and is (null: absent). */
export interface Change {
  at: string
  from: string | null
  to: string | null
}

export interface Diff {
  /** the first run: it stores the baseline and wakes nobody */
  first: boolean
  changes: Change[]
  reasons: Reason[]
}

/** A stored run: the hash of the parts, the parts and what moved since the run before. */
export interface DriftRecord {
  at: Date
  hash: string
  parts: DriftParts
  diff: Diff
}

const sortedKeys = <T>(record: Record<string, T>): string[] => Object.keys(record).sort()

/** JSON with every object's keys in order: the same state is the same text. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${sortedKeys(record)
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export const hashOf = (parts: DriftParts): string => createHash('sha256').update(canonical(parts)).digest('hex')

const issueNumber = (id: string): number => Number(id.replace(/^issue_/, ''))

/** The parts in a stable shape: issues and handoffs sorted. */
export function normalized(parts: DriftParts): DriftParts {
  return {
    ...parts,
    issues: [...parts.issues].sort((a, b) => issueNumber(a.id) - issueNumber(b.id)),
    handoffs: [...parts.handoffs].sort(),
  }
}

/** An open Issue as a part: `waiting` is the one fact that depends on the time of the run. */
export function driftIssue(
  issue: { id: string; project: string; state: string; since: Date },
  now: Date,
  adoption: boolean,
): DriftIssue {
  const idle = issue.state === 'queued' || issue.state === 'waiting'
  return {
    id: issue.id,
    project: issue.project,
    state: issue.state,
    waiting: idle && now.getTime() - issue.since.getTime() >= WAITING_MS,
    adoption,
  }
}

/** Whether an Issue title of a consumer is about basalt: a bump, a port, a waiver. */
export const aboutBasalt = (title: string): boolean => /\bbasalt(?:-(?:ui|server|config))?\b/i.test(title)

/** Every part as one line at its place, for the diff. */
function flatten(parts: DriftParts): Map<string, string> {
  const flat = new Map<string, string>()
  for (const lib of sortedKeys(parts.npm)) flat.set(`npm/${lib}`, parts.npm[lib] ?? '')
  for (const project of sortedKeys(parts.pins)) {
    const pins = parts.pins[project] ?? {}
    for (const lib of sortedKeys(pins)) flat.set(`pin/${project}/${lib}`, pins[lib] ?? '')
  }
  for (const project of sortedKeys(parts.basaltHead)) {
    const head = parts.basaltHead[project]
    if (head) flat.set(`head/${project}`, head)
  }
  for (const project of sortedKeys(parts.waivers)) {
    const waivers = parts.waivers[project]
    if (waivers)
      flat.set(
        `waivers/${project}`,
        `${waivers.withUpstream} of ${waivers.total} with an upstream id, ${waivers.noGap ?? 0} no-gap`,
      )
  }
  for (const lib of sortedKeys(parts.libraries)) {
    const state = parts.libraries[lib]
    if (state)
      flat.set(
        `library/${lib}`,
        `tag ${state.tag ?? 'none'}, ${state.commitsPast} commits past it, ${state.fragments} fragments`,
      )
  }
  for (const issue of parts.issues) {
    flat.set(
      `issue/${issue.id}`,
      `${issue.project} ${issue.adoption ? 'adoption ' : ''}${issue.state}${issue.waiting ? ' waiting' : ''}`,
    )
  }
  for (const key of parts.handoffs) flat.set(`handoff/${key}`, 'open')
  return flat
}

const arrow = (from: string | null, to: string | null): string => `${from ?? 'nothing'} -> ${to ?? 'nothing'}`

function reasonOf(change: Change, prev: DriftParts, next: DriftParts): Reason | null {
  const [kind = '', first = '', second = ''] = change.at.split('/')
  const { from, to } = change
  if (kind === 'npm' && from !== null && to !== null) {
    return { kind: 'library_release', subject: first, line: `${first} ${arrow(from, to)} on npm` }
  }
  if (kind === 'pin') {
    return { kind: 'pin_changed', subject: first, line: `${first} pins ${second}: ${arrow(from, to)}` }
  }
  if (kind === 'head' && from !== null && to !== null) {
    return {
      kind: 'consumer_basalt_diff',
      subject: first,
      line: `${first} changed its basalt paths (${from.slice(0, 7)} -> ${to.slice(0, 7)})`,
    }
  }
  if (kind === 'issue') {
    // the structured flag decides, never the flat line: an Issue's state can itself be the word waiting
    const issue = next.issues.find((i) => i.id === first)
    const before = prev.issues.find((i) => i.id === first)
    if (issue && !issue.adoption && issue.waiting && !before?.waiting) {
      return {
        kind: 'library_issue_waiting',
        subject: first,
        line: `${first} of ${issue.project} has waited ${WAITING_MS / 3_600_000} hours or more`,
      }
    }
  }
  if (kind === 'handoff' && from === null) {
    return { kind: 'hand_off', subject: first, line: `a hand-off to the ${MAINTAINER} is open: ${first}` }
  }
  return null
}

/** What moved between two runs; the wake reasons are the part of it the Basalt Maintainer acts on. The first run (no `prev`) wakes nobody. */
export function diffOf(prev: DriftParts | null, next: DriftParts): Diff {
  const before = prev ? flatten(prev) : new Map<string, string>()
  const after = flatten(next)
  const changes: Change[] = []
  for (const at of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const from = before.get(at) ?? null
    const to = after.get(at) ?? null
    if (from !== to) changes.push({ at, from, to })
  }
  if (!prev) return { first: true, changes, reasons: [] }
  const reasons = changes.flatMap((change) => reasonOf(change, prev, next) ?? [])
  return { first: false, changes, reasons }
}

/** The one line the loop keeps for a pass. */
export function driftSummary(pass: {
  changed: boolean
  first: boolean
  reasons: number
  changes: number
  bumps: { filed: readonly string[]; amended: readonly string[]; held: readonly string[]; majors: number }
}): string {
  const { filed, amended, held, majors } = pass.bumps
  const bumps = [
    filed.length > 0 ? `bumps filed: ${filed.join(', ')}` : '',
    amended.length > 0 ? `bumps amended: ${amended.join(', ')}` : '',
    held.length > 0 ? `a bump filed by hand is open: ${held.join(', ')}` : '',
    majors > 0 ? `${majors} major port(s) open` : '',
  ].filter(Boolean)
  const drift = !pass.changed
    ? 'unchanged: nothing written'
    : pass.first
      ? `first run: baseline stored (${pass.changes} parts)`
      : `changed: ${pass.changes} parts, ${pass.reasons} wake reason(s)`
  return [drift, ...bumps].join('; ')
}
