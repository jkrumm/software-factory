/**
 * The upgrade plan of a `deps` finding: which outdated packages wait out a cooldown, which move together, which major goes
 * alone, which an exact peer pin or a hold the project records keeps back, and the procedure a light lead follows. Pure: the
 * release dates and the pins are looked up by the probe and handed in.
 */
import type { DependencyHold } from '@software-factory/contract/project'
import { COOLDOWN_DAYS, MAJOR_COOLDOWN_DAYS } from '../../kernel/release-cooldown.ts'

export type Bump = 'major' | 'minor' | 'patch'

/** One outdated dependency. `releasedAt` is when `latest` was published, absent when it could not be looked up. */
export interface UpgradeRow {
  name: string
  current: string
  latest: string
  size: Bump
  releasedAt?: Date
  /** the package manager already holds it back (bun's release-age cooldown) */
  heldBack?: boolean
  /** `latest` is the version `basalt-server` holds the package at: it waits the short cooldown, a major too */
  candidate?: boolean
  /** the installed packages whose exact peer dependency on this one is below `latest` */
  pins?: PeerPin[]
  /** why the row is not taken whatever its age (`applyHolds`) */
  hold?: string
  /** the ecosystem of a dependency row; a `runtime` row is a pin of `bun` or `node` and moves with every other pin of it */
  ecosystem?: DependencyHold['ecosystem']
  /** where a runtime pin is written: `Dockerfile: oven/bun`, `.bun-version` */
  at?: string
  /** a runtime pin that moves (`latest`, `1-alpine`): `latest` is the exact pin to write instead */
  floating?: boolean
}

/** An installed package `by` (at `byVersion`) that peer-depends on exactly `version` of another. */
export interface PeerPin {
  by: string
  byVersion: string
  version: string
}

const DAY = 86_400_000
/** The most packages a plan names; the rest are one line. */
const MAX_PLAN_ROWS = 40

export interface Batch {
  kind: 'runtime' | 'together' | 'major' | 'rest'
  /** what the batch is: every pin of a runtime, the group that moves together, the one major, or the patches and minors left */
  label: string
  rows: UpgradeRow[]
}

export interface HeldRow {
  row: UpgradeRow
  /** the first day the version is old enough; absent on a row with a `hold`, which no day opens, and on one of unknown date */
  until?: Date
}

export interface UpgradePlan {
  batches: Batch[]
  held: HeldRow[]
}

/** The cooldown of a bump, in days: a major waits twice as long, a candidate of any size does not. */
const cooldownDays = (row: UpgradeRow): number =>
  row.size === 'major' && !row.candidate ? MAJOR_COOLDOWN_DAYS : COOLDOWN_DAYS

/** The first day a row's version is past its cooldown; undefined when its release date is not known. */
export function cooldownEnd(row: UpgradeRow): Date | undefined {
  return row.releasedAt ? new Date(row.releasedAt.getTime() + cooldownDays(row) * DAY) : undefined
}

/** Still inside its cooldown. The release date decides; without one, the package manager's own mark does. */
export const isCooling = (row: UpgradeRow, now: Date): boolean => {
  const until = cooldownEnd(row)
  return until ? until.getTime() > now.getTime() : row.heldBack === true
}

/** Whether a version is of the line a hold names: `4` covers `4.2.1`, `4.0.0-rc.1` and `4-alpine`, never `40.0.0`. */
function onLine(version: string, line: string): boolean {
  const plain = version.replace(/^v/, '')
  return plain === line || plain.startsWith(`${line}.`) || plain.startsWith(`${line}-`)
}

const pinText = (pin: PeerPin): string => `${pin.by} ${pin.byVersion} pins it exactly at ${pin.version}`

/**
 * The rows, in order, each with its `hold` where it has one. A recorded hold (`hygiene.holds`) holds the version line it
 * names. An exact peer pin holds while its pinner has nothing to take: with a newer version of the pinner ready, the two
 * stay in the plan to move together. Pinners that pin each other move together.
 */
export function applyHolds<T extends UpgradeRow & { ecosystem?: DependencyHold['ecosystem'] }>(
  rows: readonly T[],
  holds: readonly DependencyHold[],
  now: Date,
): T[] {
  const ecosystemOf = (row: T): DependencyHold['ecosystem'] => row.ecosystem ?? 'npm'
  const recorded = (row: T): DependencyHold | undefined =>
    holds.find(
      (hold) => hold.ecosystem === ecosystemOf(row) && hold.name === row.name && onLine(row.latest, hold.version),
    )
  const takeable = (row: T, seen: ReadonlySet<string>): boolean =>
    !isCooling(row, now) && !recorded(row) && !blockingPin(row, seen)
  const blockingPin = (row: T, seen: ReadonlySet<string>): PeerPin | undefined => {
    const path = new Set([...seen, row.name])
    return row.pins?.find(
      (pin) =>
        !path.has(pin.by) &&
        !rows.some((other) => ecosystemOf(other) === 'npm' && other.name === pin.by && takeable(other, path)),
    )
  }
  return rows.map((row) => {
    const own = recorded(row)
    if (own) return { ...row, hold: `recorded in project.yaml: ${own.reason}` }
    const pin = blockingPin(row, new Set())
    return pin ? { ...row, hold: pinText(pin) } : row
  })
}

/** `@scope/pkg` -> `@scope`, `eslint-plugin-x` -> `eslint`, anything else (`@types/*` and `owner/repo` included) -> itself. */
export function groupOf(name: string): string {
  if (name.startsWith('@types/') || (name.includes('/') && !name.startsWith('@'))) return name
  if (name.startsWith('@')) return name.split('/')[0] ?? name
  return name.split(/[-_]/)[0] ?? name
}

const byName = (a: UpgradeRow, b: UpgradeRow): number => a.name.localeCompare(b.name)

/**
 * Held: a row with a `hold`, or one younger than the cooldown. Every pin of one runtime (Bun, Node) in the repo is one batch,
 * whatever its size, so no file is left on another version. Then each major alone (the majors of one group of packages
 * that move together are one batch, still apart from every minor); a group of two or more non-majors is a batch; the patches
 * and minors left over are one batch.
 */
export function planUpgrades(rows: UpgradeRow[], now: Date): UpgradePlan {
  const held: HeldRow[] = []
  const ready: UpgradeRow[] = []
  for (const row of rows) {
    const until = cooldownEnd(row)
    if (row.hold !== undefined) held.push({ row })
    else if (isCooling(row, now)) held.push(until ? { row, until } : { row })
    else ready.push(row)
  }
  const groupBy = (list: UpgradeRow[], key: (name: string) => string): Map<string, UpgradeRow[]> => {
    const out = new Map<string, UpgradeRow[]>()
    for (const row of list) out.set(key(row.name), [...(out.get(key(row.name)) ?? []), row])
    return out
  }
  // Only a shared scope proves two majors move together; a shared name stem does not, so those majors stay alone.
  const majorGroup = (name: string): string => (name.startsWith('@') ? groupOf(name) : name)
  const batches: Batch[] = []
  for (const [runtime, pins] of groupBy(
    ready.filter((row) => row.ecosystem === 'runtime'),
    (name) => name,
  )) {
    batches.push({ kind: 'runtime', label: runtime, rows: pins })
  }
  const packages = ready.filter((row) => row.ecosystem !== 'runtime')
  const majors = packages.filter((row) => row.size === 'major')
  for (const [group, members] of groupBy(majors, majorGroup)) {
    const sorted = members.sort(byName)
    batches.push({
      kind: 'major',
      label: sorted.length > 1 ? `${group}, majors that move together` : (sorted[0]?.name ?? group),
      rows: sorted,
    })
  }
  const others = packages.filter((row) => row.size !== 'major')
  const rest: UpgradeRow[] = []
  for (const [group, members] of groupBy(others, groupOf)) {
    if (members.length > 1) batches.push({ kind: 'together', label: group, rows: members.sort(byName) })
    else rest.push(...members)
  }
  if (rest.length) batches.push({ kind: 'rest', label: 'patches and minors', rows: rest.sort(byName) })
  batches.sort((a, b) => order(a.kind) - order(b.kind) || a.label.localeCompare(b.label))
  held.sort((a, b) => a.row.name.localeCompare(b.row.name))
  return { batches, held }
}

const order = (kind: Batch['kind']): number =>
  kind === 'runtime' ? 0 : kind === 'rest' ? 1 : kind === 'together' ? 2 : 3

const day = (date: Date): string => date.toISOString().slice(0, 10)

const stepText = (row: UpgradeRow): string => `${row.name} ${row.current} -> ${row.latest} (${row.size})`

const pinNote = (row: UpgradeRow): string =>
  (row.pins ?? [])
    .map((pin) => `; ${pinText(pin)}: take it only with a ${pin.by} whose peerDependencies name this version`)
    .join('')

const rowText = (row: UpgradeRow): string =>
  `${stepText(row)}${row.at ? `, in ${row.at}` : ''}${row.floating ? `, a tag that moves: pin it exactly at ${row.latest}` : ''}${row.candidate ? ', the version basalt-server holds: take exactly it' : ''}${row.releasedAt ? `, released ${day(row.releasedAt)}` : ', release date unknown: check it before editing'}${pinNote(row)}`

const UNDATED_HOLD = 'held back by the package manager, release date unknown'

/** The plan as text lines, longest lists cut at `MAX_PLAN_ROWS` packages. */
export function planLines(plan: UpgradePlan, now: Date): string[] {
  const lines = [`Upgrade plan as of ${day(now)} (cooldown ${COOLDOWN_DAYS} days, ${MAJOR_COOLDOWN_DAYS} for a major):`]
  let shown = 0
  let cut = 0
  const take = (row: UpgradeRow, prefix: string, text = rowText(row)): void => {
    if (shown >= MAX_PLAN_ROWS) cut++
    else lines.push(`${prefix}${text}`)
    shown++
  }
  // The held rows come first: they are the ones a lead must not miss, so a long plan cuts batch rows, never them.
  if (plan.held.length) {
    lines.push('Held back, do not upgrade yet:')
    for (const { row, until } of plan.held) {
      if (until) take(row, `  until ${day(until)} (${cooldownDays(row)}-day cooldown): `)
      else take(row, '  ', `${stepText(row)}: ${row.hold ?? UNDATED_HOLD}`)
    }
  }
  if (!plan.batches.length) lines.push('Batches: none, every outdated version is held or still inside its cooldown.')
  plan.batches.forEach((batch, index) => {
    const how =
      batch.kind === 'major'
        ? batch.rows.length > 1
          ? 'one batch, apart from every other'
          : 'alone'
        : batch.kind === 'runtime'
          ? 'every pin of the runtime in this repo moves in one commit'
          : batch.kind === 'together'
            ? 'move together'
            : 'one batch'
    // past the cap a batch is only counted: its header would stand empty and cost the brief's clip budget
    if (shown < MAX_PLAN_ROWS) lines.push(`Batch ${index + 1} (${batch.label}; ${how}):`)
    for (const row of batch.rows) take(row, '  ')
  })
  if (cut) lines.push(`  and ${cut} more: run the ecosystem's own outdated command for them`)
  return lines
}

/** The procedure every dependency Issue carries: one numbered line per rule, in the order a lead works. */
export function procedureLines(): string[] {
  return [
    'Procedure (light seat; follow it in order):',
    `1. Cooldown: skip a version younger than ${COOLDOWN_DAYS} days (${MAJOR_COOLDOWN_DAYS} for a major) unless it fixes an advisory (the \`advisories\` finding or \`bun audit\` names it). The held list above is the plan's answer; a version with an unknown release date is checked by hand first (\`npm view <name> time.<version>\`, the registry page or the tag date).`,
    "2. Batches: work the batches above in order, one commit each. Patches and minors of one ecosystem go together, packages that move together (a framework and its plugins, a monorepo's packages) go together, every major goes alone (the majors of one scope that must move together are one batch of their own). If a batch is red, split it by halves to find the package that breaks it.",
    '3. Read before you edit, never from memory: for every minor and every major, and for every runtime-pin bump (Bun, Node, a base image) at any level, a patch included, read the release notes and the migration guide through `/research`, one call per batch that names every package of it with both versions. A batch that fails is read again for the package you split out. Write the breaking changes, deprecations and behaviour changes you met into the commit body, each with a source link ("none found" with the link is an answer). The patches of ordinary packages need no research call: scan each release\'s notes for a breaking or behaviour-change entry, and research that package if one turns up.',
    "4. Prove it: after each batch run the repo's fast check (`make check-fast`, else its `make check`), at the end the full check. A passing check does not verify the application: for a deployed service the dependency ship ends in deploy and the repo's verify (`make verify`, else the project's verify), and the ship note states what was exercised (the routes, jobs or screens the bumped packages touch). A red verify reverts the batch per step 5. A dependency commit is reviewed like any other: run `/review` on the range before the ship (the order 'Land' of your brief), a `chore(deps)` commit included.",
    '5. Never leave half done: a batch that cannot be made green, or whose verify is red after the deploy, is reverted (the revert deployed) and filed as its own signal with the error (`factory signal file --from agent:<repo> --repo <repo> --title "Upgrade <batch> fails: <error>" --text "<package versions, the failing command, the output>"`).',
    "6. Stay inside the runtime pins: never upgrade past what the repo pins allow (engines, `.bun-version`, `rust-version`, `requires-python`, the Swift tools version, a base image's OS, a runner label); name such a version as held and why. A version the repo cannot take for a reason no pin states (a library it builds on does not support it yet) is recorded in this Issue under `hygiene.holds` of `project.yaml` (name, version line, reason), or the refresh files it again.",
    '7. Report: the ship note lists per batch the packages and versions, the breaking and behaviour changes found (or that none were, with the source), the held-back versions with their release date and the day they open, anything held by a pin or an unreadable changelog, and the check and verify results. The next pass does not redo this research: it starts from that list.',
  ]
}
