import { notBeforeMs } from '@software-factory/contract'
import { COOLDOWN_DAYS, MAJOR_COOLDOWN_DAYS } from '../../kernel/release-cooldown.ts'
import type { PortError, Result } from '../../kernel/result.ts'
import type { GateKind, PlanningGate } from './plan-tables.ts'

/**
 * A gate is a wait on something outside the chain: a date, a pull request's review, a release, the owner's answer. The
 * list of kinds is closed and a gate holds no shell command, so a plan row can never make the server run one. A gate
 * holds its Issue out of the queue until the planning pass has read it through its port and found it passed.
 */
export type { GateKind } from './plan-tables.ts'

/** What a gate is, as the queue reads it: its kind, what it names, and when the pass last looked; an owner gate's id, default and date. */
export type OpenGate = Pick<PlanningGate, 'kind' | 'ref' | 'checkedAt' | 'passedAt'> & Partial<OwnerTerms>

/** What an owner gate says beside its question (`ref`): its number, the answer taken without him, and by when. */
type OwnerTerms = Pick<PlanningGate, 'id' | 'defaultAnswer' | 'due'>

/** `gate_<n>`: how an owner gate is named to a person. */
export const gateRef = (id: number): string => `gate_${id}`

/** The number of `gate_<n>` or `<n>`; null for anything else. */
export function gateNumber(text: string): number | null {
  const digits = /^(?:gate_)?([1-9][0-9]{0,14})$/.exec(text)?.[1]
  return digits === undefined ? null : Number(digits)
}

/** When an owner gate takes its default: its date, and only with a default to take; null for one that waits for him alone. */
export const defaultsAt = (gate: Partial<OwnerTerms>): Date | null =>
  gate.defaultAnswer == null ? null : (gate.due ?? null)

/** One version a package registry lists, and when it was published. */
export interface PublishedVersion {
  version: string
  publishedAt: Date
}

/** The public package registry. A read has a timeout of its own; a package it cannot read is an error, never an empty list. */
export interface PackageRegistry {
  versions(name: string): Promise<Result<readonly PublishedVersion[], PortError>>
}

/** What a port read of the world for one gate. Each kind has its own reading; an `owner` gate's is the clock (his answer is a verb, not a reading). */
export type Reading =
  | { kind: 'date'; now: Date }
  | { kind: 'owner'; now: Date }
  | { kind: 'pr'; state: 'open' | 'merged' | 'closed'; approved: boolean }
  | { kind: 'release'; versions: readonly PublishedVersion[]; now: Date }

/**
 * The owner's own packages, published by the owner's own pipeline: no cooldown. The list is `minimumReleaseAgeExcludes` of
 * `bunfig.toml` (a test holds the two together).
 */
export const OWN_PACKAGES: readonly string[] = [
  'basalt-config',
  'basalt-server',
  'basalt-ui',
  'basalt-ui-draw',
  'basalt-ui-obsidian',
]

const PACKAGE_NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i
const PARTIAL = String.raw`v?(?:\d+|[xX*])(?:\.(?:\d+|[xX*])){0,2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?`
const COMPARATOR = String.raw`(?:>=|<=|>|<|=|\^|~)?\s*${PARTIAL}`
const COMPARATOR_SET = new RegExp(String.raw`^(?:${PARTIAL}\s+-\s+${PARTIAL}|${COMPARATOR}(?:\s+${COMPARATOR})*)$`)

/**
 * A `release` gate's reference, `<package>@<range>`; null when it is not one. The range is checked here because
 * `Bun.semver` matches every version for a range it cannot read, which would pass a gate on a typo.
 */
export function releaseRef(ref: string): { name: string; range: string } | null {
  const at = ref.lastIndexOf('@')
  if (at <= 0) return null
  const name = ref.slice(0, at)
  const range = ref.slice(at + 1).trim()
  if (!PACKAGE_NAME.test(name)) return null
  return range.split('||').every((set) => COMPARATOR_SET.test(set.trim())) ? { name, range } : null
}

const DAY_MS = 86_400_000
const majorOf = (version: string): string => version.slice(0, version.indexOf('.'))

/** The newest version the registry lists in the range that is old enough to take; undefined while there is none. */
function released(ref: string, versions: readonly PublishedVersion[], now: Date): string | undefined {
  const wanted = releaseRef(ref)
  if (!wanted) return undefined
  const matching = versions
    .filter((v) => Bun.semver.satisfies(v.version, wanted.range))
    .toSorted((a, b) => Bun.semver.order(b.version, a.version))
  if (OWN_PACKAGES.includes(wanted.name)) return matching[0]?.version
  const age = (v: PublishedVersion) => now.getTime() - v.publishedAt.getTime()
  return matching.find((candidate) => {
    if (age(candidate) < COOLDOWN_DAYS * DAY_MS) return false
    // a young major holds every version of its line, so a patch of it is never taken before the major itself
    const stable = versions.filter((v) => !v.version.includes('-') && majorOf(v.version) === majorOf(candidate.version))
    return Math.max(age(candidate), ...stable.map(age)) >= MAJOR_COOLDOWN_DAYS * DAY_MS
  })?.version
}

/** Where a gate's Issue lives, for a port that has to look in its repo. */
export interface GateWhere {
  /** the repo's checkout; null when no project names it */
  cwd: string | null
  /** a work repo: its account is not the owner's */
  work: boolean
}

/**
 * The one reading of the world a kind needs. A call may fail and carries a process timeout of its own; the pass calls it
 * with no transaction open, and a failure leaves the gate closed.
 */
export interface GatePort {
  check(input: { gate: PlanningGate; where: GateWhere }): Promise<Result<Reading, PortError>>
  /** a port whose reads one pass shares: the pass asks once and uses the answer for all its gates */
  forPass?(): GatePort
}

/** The ports by kind. A kind with no port is never checked: its gate stays closed. */
export type GatePorts = Partial<Record<GateKind, GatePort>>

/** A gate that waits on the world outside the factory is looked at this often, never in every pass. */
export const GATE_CHECK_MS = 15 * 60_000

type GateTerms = Pick<PlanningGate, 'kind' | 'ref'> & Partial<Pick<PlanningGate, 'defaultAnswer' | 'due'>>

/** Whether a reading ends the gate. Pure: the same gate and reading give the same answer; a reading of another kind never does. */
export function passes(gate: GateTerms, reading: Reading): boolean {
  if (reading.kind !== gate.kind) return false
  switch (reading.kind) {
    case 'date': {
      const at = notBeforeMs(gate.ref)
      return !Number.isNaN(at) && reading.now.getTime() >= at
    }
    case 'owner': {
      const at = defaultsAt(gate)
      return at !== null && reading.now.getTime() >= at.getTime()
    }
    case 'pr':
      return reading.state !== 'open' || reading.approved
    case 'release':
      return released(gate.ref, reading.versions, reading.now) !== undefined
  }
}

/** What a reading that ends a gate found, as the woken lead reads it; null for a date, which says it itself. */
export function outcomeOf(gate: GateTerms, reading: Reading): string | null {
  if (!passes(gate, reading)) return null
  switch (reading.kind) {
    case 'date':
      return null
    case 'owner':
      return gate.defaultAnswer ?? null
    case 'pr':
      return reading.state === 'open' ? 'approved' : reading.state === 'merged' ? 'merged' : 'closed without merging'
    case 'release':
      return `released ${released(gate.ref, reading.versions, reading.now)}`
  }
}

/** A gate the pass has not yet passed. */
export const isOpen = (gate: Pick<PlanningGate, 'passedAt'>): boolean => gate.passedAt === null

/** Whether the pass looks at this gate now: a date and an owner gate cost nothing to read, every other kind waits `GATE_CHECK_MS` since its last look. */
export function checkDue(gate: Pick<PlanningGate, 'kind' | 'checkedAt'>, now: Date): boolean {
  if (gate.kind === 'date' || gate.kind === 'owner' || gate.checkedAt === null) return true
  return now.getTime() - gate.checkedAt.getTime() >= GATE_CHECK_MS
}

/**
 * When this gate may end next: a date's own time, an owner gate's default date, any other kind's last look plus
 * `GATE_CHECK_MS`, and now for one never looked at (never before `now`). Null for an owner gate with no default or no
 * date: only an answer ends it.
 */
export function nextCheck(
  gate: Pick<OpenGate, 'kind' | 'ref' | 'checkedAt' | 'defaultAnswer' | 'due'>,
  now: Date,
): Date | null {
  if (gate.kind === 'owner') {
    const at = defaultsAt(gate)
    return at === null ? null : new Date(Math.max(at.getTime(), now.getTime()))
  }
  if (gate.kind === 'date') {
    const at = notBeforeMs(gate.ref)
    return new Date(Number.isNaN(at) ? now.getTime() : Math.max(at, now.getTime()))
  }
  return new Date(
    gate.checkedAt === null ? now.getTime() : Math.max(now.getTime(), gate.checkedAt.getTime() + GATE_CHECK_MS),
  )
}
