import { bumpOf, compareVersions } from '../../kernel/bump-title.ts'
import { type DriftParts, type Library, LIBRARIES } from './drift.ts'

/**
 * The bump Issues of the Basalt Maintainer's drift job, as rules (row tm-basalt-bumps): who is behind within its major, who
 * is a major behind (no bump: a line for the shift's weekly Decision batch), and what a bump Issue says, quoted from the
 * library's own migration rows and notes at the release tag, so no model reads a library to file one. Pure.
 */

/** The finder the bump Issues are filed under (`loop_findings`, loop `basalt`). */
export const BUMP_FINDER = 'basalt-bump'

/** The owner's seat mix: a bump is Haiku work. */
export const BUMP_SEAT = { tier: 'haiku', effort: 'high' } as const

/** The ledger key of one asked target: a target any bump Issue of the consumer carried is not asked again. */
export const bumpKey = (library: Library, to: string): string => `${BUMP_FINDER}:${library}@${to}`

/** The libraries a library project publishes itself: its own workspace pins are no bump. */
const PUBLISHES: Readonly<Record<string, readonly Library[]>> = {
  'basalt-ui': ['basalt-ui'],
  'basalt-server': ['basalt-server', 'basalt-config'],
}

/** The project whose repo holds a library's release tags and notes. */
export const libraryProject = (library: Library): string => (library === 'basalt-config' ? 'basalt-server' : library)

/** The package's directory where one repo publishes two: its release holds only the commits under it. Null: the whole repo. */
export const releasePath = (library: Library): string | null => {
  if (library === 'basalt-server') return 'packages/server'
  return library === 'basalt-config' ? 'packages/basalt-config' : null
}

/** The signal source a `filed` event says filed the Issue; null where it names none. */
export const filedSource = (payload: unknown): string | null =>
  (payload as { filer?: { source?: string } } | undefined)?.filer?.source ?? null

/** The bump a library's own release asked for: its title and the signal source of the project that publishes it. */
export function releaseBumpOf(title: string, source: string | null): { pkg: Library; version: string } | null {
  const bump = bumpOf(title)
  const library = LIBRARIES.find((one) => one === bump?.pkg)
  if (!bump?.version || !library || source !== `agent:${libraryProject(library)}`) return null
  return { pkg: library, version: bump.version }
}

/** The newest version the text gives the package (`basalt-ui 3.71.0`, `basalt-ui@3.71.0`, `… from 3.67.0 to 3.71.0`). */
export function statedVersion(text: string, library: Library): string | null {
  const version = String.raw`v?\d+\.\d+\.\d+`
  const named = new RegExp(
    String.raw`(?<![\w-])${library}(?![\w-])(?:\s*@\s*|\s+(?:(?:at|version|from\s+${version}|${version}(?=\s*(?:->|→|to\b)))\s+)*(?:(?:to|->|→)\s*)?)v?(\d+\.\d+\.\d+)`,
    'gi',
  )
  const found = [...text.replaceAll('`', '').matchAll(named)].flatMap((match) => (match[1] ? [match[1]] : []))
  return found.toSorted(compareVersions).at(-1) ?? null
}

/** A consumer takes at most one release bump of a package in this long after its last one shipped. */
export const BUMP_GAP_MS = 24 * 60 * 60_000

/** The git tag of a library's release. */
export const releaseTag = (library: Library, version: string): string =>
  library === 'basalt-ui' ? `v${version}` : `${library}@${version}`

/** The `git describe --match` glob of a library's release tags: its own tags only, never another package's in the same repo. */
export const releaseTagGlob = (library: Library): string => releaseTag(library, '*')

type Triple = readonly [number, number, number]

/** One pinned version of a consumer and how far npm is past it, in words. */
export interface Pin {
  library: Library
  pin: string
  /** `current`, `2 minor behind`, or `lag unknown` when the pin or npm's version is no `x.y.z` to compare */
  lag: string
}

function lagOf(pin: string, npm: string): string {
  const [at, newest] = [triple(pin), triple(npm)]
  if (!at || !newest) return 'lag unknown'
  if (order(at, newest) >= 0) return 'current'
  const place = [0, 1, 2].find((i) => at[i] !== newest[i]) ?? 2
  return `${(newest[place] ?? 0) - (at[place] ?? 0)} ${['major', 'minor', 'patch'][place]} behind`
}

/** The pin table: every consumer with each pin of a library it does not publish itself, by name; one with none is left out. */
export function pinTable(parts: Pick<DriftParts, 'npm' | 'pins'>): { project: string; pins: Pin[] }[] {
  return Object.keys(parts.pins)
    .toSorted()
    .flatMap((project) => {
      const pins = LIBRARIES.filter((library) => !PUBLISHES[project]?.includes(library)).flatMap((library) =>
        (parts.pins[project]?.[library] ?? '')
          .split(',')
          .filter(Boolean)
          .map((pin): Pin => ({ library, pin, lag: lagOf(pin, parts.npm[library] ?? '') })),
      )
      return pins.length > 0 ? [{ project, pins }] : []
    })
}

/** A stable `x.y.z`, else null: `workspace:*`, a path or a prerelease is no pin to bump. */
function triple(version: string): Triple | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

const order = (a: Triple, b: Triple): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

/** Whether `version` lies above `from` and at or below `to`. */
function between(version: string, from: string, to: string): boolean {
  const [v, a, b] = [triple(version), triple(from), triple(to)]
  return v !== null && a !== null && b !== null && order(v, a) > 0 && order(v, b) <= 0
}

export interface Step {
  library: Library
  /** the oldest pin within the target's major */
  from: string
  to: string
}

export interface Behind {
  project: string
  steps: Step[]
}

/** A consumer a major behind: one line for the Maintainer's weekly Decision batch, never a bump Issue. */
export interface MajorLine {
  project: string
  library: Library
  line: string
}

/** The words of an open plan row of a project: what may already be moving one of its pins. */
export interface Claim {
  project: string
  text: string
}

/**
 * Whether the text bumps `library` to `to` or newer: a bump verb, the library, then the target (`to`, `->`, `@` or nothing
 * between them; an old version before it is stepped over). A row that names no version claims nothing.
 */
function claims(text: string, library: Library, to: Triple): boolean {
  const version = String.raw`v?\d+\.\d+\.\d+`
  const named = new RegExp(
    String.raw`\b(?:bump|pin|upgrade|update)\w*[^\n]{0,40}?(?<![\w-])${library}(?![\w-])(?:\s+(?:exactly|from\s+${version}|${version}(?=\s*(?:->|→|to\b))))*\s*(?:to\b|->|→|@)?\s*v?(\d+\.\d+\.\d+)`,
    'gi',
  )
  return [...text.replaceAll('`', '').matchAll(named)].some((found) => {
    const target = triple(found[1] ?? '')
    return target !== null && order(target, to) >= 0
  })
}

/**
 * Who is behind npm's newest release, from the stored drift parts: bumps within a major, lines across one. A step an open
 * plan row of the consumer already takes that far is no bump.
 */
export function planBumps(
  parts: Pick<DriftParts, 'npm' | 'pins'>,
  taken: readonly Claim[] = [],
): { bumps: Behind[]; majors: MajorLine[] } {
  const bumps: Behind[] = []
  const majors: MajorLine[] = []
  for (const project of Object.keys(parts.pins).toSorted()) {
    const steps: Step[] = []
    for (const library of LIBRARIES) {
      if (PUBLISHES[project]?.includes(library)) continue
      const to = parts.npm[library] ?? ''
      const target = triple(to)
      if (!target) continue
      const pins = (parts.pins[project]?.[library] ?? '')
        .split(',')
        .flatMap((pin) => {
          const v = triple(pin)
          return v ? [{ pin, v }] : []
        })
        .toSorted((a, b) => order(a.v, b.v))
      const older = pins.filter((p) => p.v[0] < target[0])
      if (older.length > 0) {
        const at = older.map((p) => p.pin).join(', ')
        majors.push({ project, library, line: `${project} pins ${library} ${at}, npm has ${to}: a major port` })
      }
      const behind = pins.find((p) => p.v[0] === target[0] && order(p.v, target) < 0)
      if (behind && !taken.some((c) => c.project === project && claims(c.text, library, target))) {
        steps.push({ library, from: behind.pin, to })
      }
    }
    if (steps.length > 0) bumps.push({ project, steps })
  }
  return { bumps, majors }
}

/** What a library's repo says at the release tag. */
export interface ReleaseNotes {
  /** basalt-ui's `migrations/areas/*.json`, by file name; empty for a library with none */
  areas: { name: string; text: string }[]
  /** basalt-ui's CHANGELOG.md, the others' MIGRATING.md */
  notes: string
}

interface Entry {
  since?: string
  profiles?: string[]
  id?: string
  kind?: string
  from?: string
  to?: string
  token?: string
  key?: string
  action?: string
  store?: string
  old?: string
  new?: string
  manual?: boolean
  note?: string
}

interface AreaFile {
  from?: string
  profiles?: string[]
  rows?: Entry[]
  tokens?: { renamed?: Entry[]; valueShifts?: Entry[] }
  storage?: Entry[]
  urls?: Entry[]
  attrs?: Entry[]
  rules?: Entry[]
}

function lineOf(list: string, e: Entry): string {
  const to = (value: string | undefined): string => (value === undefined ? '' : ` -> ${value}`)
  const what =
    list === 'rows'
      ? `${e.id} [${e.kind}] ${e.from}${to(e.to)}${e.manual ? ' (manual)' : ''}${e.note ? `: ${e.note}` : ''}`
      : list === 'valueShifts'
        ? `token ${e.token} value ${e.from}${to(e.to)}`
        : list === 'storage'
          ? `storage key ${e.key}: ${e.action}${to(e.to)}`
          : list === 'urls'
            ? `url state of ${e.store} changed`
            : list === 'rules'
              ? `lint rule ${e.old}${to(e.new)}`
              : `${list === 'attrs' ? 'selector' : 'token'} ${e.from}${to(e.to)}`
  return `- ${e.since} ${what}`
}

/**
 * The migration entries newer than `from` and at or below `to`, for the consumer's profiles (none known: every profile),
 * as `basalt-ui migrate` selects them. A file that cannot be parsed throws: a bump with silently missing rows is worse than
 * one filed a day later.
 */
export function migrationLines(
  areas: ReleaseNotes['areas'],
  step: Pick<Step, 'from' | 'to'>,
  profiles: readonly string[],
): string[] {
  const applies = (only: readonly string[] | undefined): boolean =>
    only === undefined || profiles.length === 0 || only.some((p) => profiles.includes(p))
  return areas.flatMap(({ text }) => {
    const file = JSON.parse(text) as AreaFile
    // a file with a `from` range migrates off an older major (the 1.x floor): a bump never leaves its major
    if (file.from !== undefined || !applies(file.profiles)) return []
    const lists: [string, Entry[] | undefined][] = [
      ['rows', file.rows],
      ['renamed', file.tokens?.renamed],
      ['valueShifts', file.tokens?.valueShifts],
      ['storage', file.storage],
      ['urls', file.urls],
      ['attrs', file.attrs],
      ['rules', file.rules],
    ]
    return lists.flatMap(([list, entries]) =>
      (entries ?? [])
        .filter((e) => e.since !== undefined && between(e.since, step.from, step.to) && applies(e.profiles))
        .map((e) => lineOf(list, e)),
    )
  })
}

/** A markdown text cut at its `## ` headings. */
const sections = (markdown: string): { heading: string; body: string }[] =>
  markdown
    .split(/^## /m)
    .slice(1)
    .map((part) => {
      const [heading = '', ...rest] = part.split('\n')
      return { heading, body: rest.join('\n').trim() }
    })

/** The Issues the CHANGELOG's releases in the step name as closed, `<!-- upstream: 12011 -->` under each heading. */
export function upstreamIssues(changelog: string, step: Pick<Step, 'from' | 'to'>): number[] {
  const found = sections(changelog).flatMap(({ heading, body }) => {
    const version = /^\[?(\d+\.\d+\.\d+)/.exec(heading)?.[1]
    if (!version || !between(version, step.from, step.to)) return []
    const marks = [...body.matchAll(/<!--\s*upstream:([^>]*?)-->/g)]
    return marks.flatMap((mark) => (mark[1]?.match(/\d+/g) ?? []).map(Number))
  })
  return [...new Set(found)]
}

/** Of those Issues, what the consumer asked for: filed by its agents or by a plan row of its project. */
export const ownAsksOf = (
  project: string,
  filers: readonly { number: number; source: string | null; plan: string | null }[],
): number[] =>
  filers
    .filter((f) => f.source === `agent:${project}` || f.plan?.startsWith(`${project}:`))
    .map((f) => f.number)
    .toSorted((a, b) => a - b)

/** The `### Breaking` entries of the CHANGELOG releases in the step. */
export function breakingEntries(changelog: string, step: Pick<Step, 'from' | 'to'>): string[] {
  return sections(changelog).flatMap(({ heading, body }) => {
    const version = /^\[?(\d+\.\d+\.\d+)/.exec(heading)?.[1]
    if (!version || !between(version, step.from, step.to)) return []
    const breaking = body.split(/^### /m).find((part) => part.startsWith('Breaking'))
    if (!breaking) return []
    return [`${version}: ${breaking.slice('Breaking'.length).trim()}`]
  })
}

/**
 * The MIGRATING.md sections of a library that fall in the step: a heading that names `<library> x.y.z` (a list of versions
 * too), or `the release after <library> x.y.z`. A section that names no version of the library is not quoted.
 */
export function migratingSections(markdown: string, step: Step): string[] {
  const named = new RegExp(`${step.library} (\\d+\\.\\d+\\.\\d+(?:(?:, | and )\\d+\\.\\d+\\.\\d+)*)`)
  return sections(markdown).flatMap(({ heading, body }) => {
    const match = named.exec(heading)
    if (!match) return []
    const versions = (match[1] ?? '').split(/, | and /)
    const after = heading.includes(`release after ${step.library} `)
    const [at, from, to] = [triple(versions[0] ?? ''), triple(step.from), triple(step.to)]
    const falls = after
      ? at !== null && from !== null && to !== null && order(at, from) >= 0 && order(at, to) < 0
      : versions.some((v) => between(v, step.from, step.to))
    return falls ? [`### ${heading}\n${body}`] : []
  })
}

/** What the facts may quote in all: under the 24 KB a filing's facts may take. */
const QUOTE_BUDGET = 14_000

/** Whole entries up to the budget; the rest are counted, never cut in the middle. */
function bounded(entries: readonly string[], budget: number): string {
  const kept: string[] = []
  let used = 0
  for (const entry of entries) {
    if (used + entry.length > budget) break
    kept.push(entry)
    used += entry.length + 1
  }
  const left = entries.length - kept.length
  if (left > 0) kept.push(`(${left} more not quoted here: read them in the installed package's notes)`)
  return kept.join('\n')
}

function quoted(step: Step, release: ReleaseNotes, profiles: readonly string[], budget: number): string {
  const range = `${step.library} above ${step.from} up to ${step.to}`
  if (step.library !== 'basalt-ui') {
    const found = migratingSections(release.notes, step)
    return found.length === 0
      ? `MIGRATING.md names no step for ${range}.`
      : `MIGRATING.md, ${range}:\n${bounded(found, budget)}`
  }
  const rows = migrationLines(release.areas, step, profiles)
  const breaking = breakingEntries(release.notes, step)
  return [
    rows.length === 0 ? `No migration row for ${range}.` : `Migration rows, ${range}:\n${bounded(rows, budget * 0.7)}`,
    ...(breaking.length === 0 ? [] : [`Breaking entries of CHANGELOG.md:\n${bounded(breaking, budget * 0.3)}`]),
  ].join('\n')
}

export interface BumpSheet {
  title: string
  name: string
  facts: Record<'why' | 'what' | 'change' | 'acceptance' | 'decided' | 'not', string>
}

/** The Issue of one consumer: its facts in the plan's format, the library's own words quoted. */
export function bumpSheet(
  behind: Behind,
  releases: ReadonlyMap<Library, ReleaseNotes>,
  profiles: readonly string[],
  ownAsks: readonly number[] = [],
): BumpSheet {
  const moves = behind.steps.map((s) => `${s.library} ${s.from} -> ${s.to}`).join(', ')
  const budget = QUOTE_BUDGET / behind.steps.length
  const ui = behind.steps.find((s) => s.library === 'basalt-ui')
  const recheck = ui
    ? `After bumping basalt-ui, run \`./node_modules/.bin/basalt-ui migrate --from ${ui.from} --profile ${profiles.join('|') || '<profile>'} --json\` in each app directory with its own profile, as the repo's AGENTS.md says: it names the rows the app touches.`
    : ''
  const doctor = ui
    ? 'After the bump, run `./node_modules/.bin/basalt-ui doctor` and end each waiver it names as fixed.'
    : ''
  const asked = ownAsks.length > 0 ? `Use each of these, or say why not: ${ownAsks.join(', ')}` : ''
  return {
    title: `Bump ${behind.steps.map((s) => s.library).join(', ')}`,
    name: behind.steps.length === 1 ? `Bump ${behind.steps[0]?.library}` : 'Bump the basalt libraries',
    facts: {
      why: `${behind.project} is behind npm's newest release: ${moves}. The factory's drift job files one bump a day per consumer, with basalt-ui in it at most once a week.`,
      what: `Every package.json of ${behind.project} that pins ${behind.steps.map((s) => `${s.library} on ${s.to.split('.')[0]}.x`).join(' or ')}, and its lockfile.`,
      change: [
        `Pin exactly: ${moves}.`,
        recheck,
        doctor,
        asked,
        ...behind.steps.map((s) => {
          const release = releases.get(s.library)
          return release ? quoted(s, release, profiles, budget) : ''
        }),
      ]
        .filter(Boolean)
        .join('\n\n'),
      acceptance: `Pins updated (${moves}); the rows are applied, or waived with an \`upstream:<id>\` mark; \`make check\` passes.`,
      decided:
        'One bump per consumer per day, basalt-ui at most once in 7 days (the owner, 2026-12-25), to the newest release within the pinned major, on Haiku high.',
      not: 'A major port: a pin on an older major stays as it is. A workaround for a library gap: file it on the library.',
    },
  }
}
