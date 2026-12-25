import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { passStop } from '../../../kernel/pass-stop.ts'
import { npmRegistry } from '../../npm/registry.ts'
import { EXIT_TIMEOUT } from '../../process.ts'
import { exec, gitOut, type Tools } from '../git.ts'
import type { DependencyEcosystem, DependencyRow, ProbeFinding } from '../../../domains/hygiene/hygiene-model.ts'
import {
  type PeerPin,
  type UpgradePlan,
  type UpgradeRow,
  applyHolds,
  isCooling,
  planUpgrades,
} from '../../../domains/hygiene/upgrades.ts'
import type { DependencyHold } from '@software-factory/contract/project'
import { type Outcome, clean, failed, finding, found, skipped, unjudging } from './finding.ts'
import {
  type RuntimePin,
  imagePins,
  latestRelease,
  miseToolPins,
  packageManagerPins,
  runtimeOfImage,
  runtimeReleases,
  toolVersionsPins,
  versionFilePins,
  workflowPins,
} from './runtime-pins.ts'
import {
  SECTIONS,
  type Workspace,
  asRecord,
  candidateVersions,
  exactPeerPins,
  installedVersion,
  workspaces,
} from './workspaces.ts'

const INSTALL_TIMEOUT_MS = 10 * 60_000
const OUTDATED_TIMEOUT_MS = 120_000

export interface OutdatedRow {
  name: string
  current: string
  latest: string
  /** the latest is not the true latest: the release-age cooldown holds it back */
  heldBack: boolean
  /** the package manager lists it as a dev dependency */
  dev: boolean
  /** the `Workspace` cell of `bun outdated --recursive`: a package name, '' for an unnamed root; absent without the column */
  workspace?: string
  /** `latest` is the version an installed `basalt-server` holds the package at, not the registry's newest */
  candidate?: boolean
  /** the exact peer pins below `latest` (`exactPeerPins`) */
  pins?: PeerPin[]
}

/** Rows of the `| Package | Current | Update | Latest | Workspace |` table of `bun outdated`; separators and the header are skipped. */
export function parseOutdated(output: string): OutdatedRow[] {
  const rows: OutdatedRow[] = []
  for (const line of output.split('\n')) {
    if (!line.startsWith('|') || line.startsWith('|-')) continue
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim())
    const [name, current, , latest, workspace] = cells
    if (cells.length < 4 || !name || !current || !latest || name === 'Package') continue
    rows.push({
      // bun marks a dev, peer or optional dependency on its name: every comparison and `bun add` take the bare one
      name: name.replace(/\s*\((?:dev|peer|optional)\)$/, ''),
      dev: name.endsWith('(dev)'),
      current: current.replace(/\s*\*$/, ''),
      latest: latest.replace(/\s*\*$/, ''),
      heldBack: latest.endsWith('*'),
      ...(workspace === undefined ? {} : { workspace }),
    })
  }
  return rows
}

/**
 * Every package of `held` leaves `bun outdated`'s rows and gets one row per workspace that declares it below the held version.
 * They are read from each `package.json`: `bun outdated` lists no row for a package at the registry's `latest`, and a candidate is
 * usually a pre-release past it. A workspace at or past the held version has no row: the refresh never goes past it.
 */
function holdRows(
  path: string,
  all: readonly Workspace[],
  held: ReadonlyMap<string, string>,
  rows: OutdatedRow[],
): OutdatedRow[] {
  const candidates = all.flatMap(({ dir, name: workspace, pkg }) =>
    SECTIONS.flatMap((section) =>
      Object.entries(asRecord(pkg[section]) ?? {}).flatMap(([name, spec]): OutdatedRow[] => {
        const target = held.get(name)
        if (target === undefined || typeof spec !== 'string') return []
        const current = installedVersion(path, dir, name) ?? /^\^?(\d+\.\d+\.\d+\S*)$/.exec(spec)?.[1]
        if (current === undefined || Bun.semver.order(target, current) <= 0) return []
        const dev = section === 'devDependencies'
        return [{ name, current, latest: target, heldBack: false, dev, workspace, candidate: true }]
      }),
    ),
  )
  return [...candidates, ...rows.filter((row) => !held.has(row.name))]
}

/**
 * A row whose `latest` is past an exact peer pin carries the pins it is past (`applyHolds` says whether they hold it). One
 * installed below its lowest pin is offered exactly that version, which the installed pinner asks for. A candidate carries
 * none: `basalt-server` names the version to run, and the repo's check says whether another pinner disagrees.
 */
function pinRow(row: OutdatedRow, pins: ReadonlyMap<string, PeerPin[]>): OutdatedRow {
  if (row.candidate) return row
  const past = (pins.get(row.name) ?? [])
    .filter((pin) => Bun.semver.order(row.latest, pin.version) > 0)
    .sort((a, b) => Bun.semver.order(a.version, b.version))
  const [lowest] = past
  if (!lowest) return row
  return Bun.semver.order(lowest.version, row.current) > 0
    ? { ...row, latest: lowest.version, heldBack: false }
    : { ...row, pins: past }
}

/** What is outdated in every workspace right now, a held package at its held version; a string is why it could not be read. */
async function outdatedRows(tools: Tools, path: string): Promise<OutdatedRow[] | string> {
  const result = await exec([tools.bun, 'outdated', '--recursive'], OUTDATED_TIMEOUT_MS, path)
  if (result.exitCode === EXIT_TIMEOUT) return `bun outdated did not finish in ${OUTDATED_TIMEOUT_MS / 1000} s`
  if (result.exitCode !== 0) return `bun outdated failed (exit ${result.exitCode})`
  const rows = parseOutdated(result.stdout).filter((row) => row.current !== row.latest)
  const all = await workspaces(tools, path)
  const held = candidateVersions(path, all)
  const pins = exactPeerPins(path, all)
  return (held.size ? holdRows(path, all, held, rows) : rows).map((row) => pinRow(row, pins))
}

type MergedRow = Omit<OutdatedRow, 'workspace'> & { workspaces: (string | undefined)[] }

/** One row per package and version step, naming every workspace it is in; dev only when it is dev in all of them. */
function mergeWorkspaces(rows: OutdatedRow[]): MergedRow[] {
  const merged = new Map<string, MergedRow>()
  for (const { workspace, ...row } of rows) {
    const id = `${row.name} ${row.current} ${row.latest}`
    const seen = merged.get(id)
    if (!seen) merged.set(id, { ...row, workspaces: [workspace] })
    else {
      seen.dev &&= row.dev
      seen.heldBack ||= row.heldBack
      seen.workspaces.push(workspace)
    }
  }
  return [...merged.values()]
}

type Severity = 'major' | 'minor' | 'patch'
const SEVERITIES: Severity[] = ['major', 'minor', 'patch']

export function severity(current: string, latest: string): Severity {
  const [a = [], b = []] = [current, latest].map((v) => v.split(/[.+-]/).map((part) => Number.parseInt(part, 10)))
  if (a[0] !== b[0]) return 'major'
  return a[1] !== b[1] ? 'minor' : 'patch'
}

// ---- the other ecosystems: package files are read here, the registry look-ups are one injectable function ----

export type Ecosystem = 'cargo' | 'python' | 'swift' | 'docker' | 'actions' | 'runtime'
/** The ecosystems read from package files one dependency at a time; the `runtime` pins are judged together (`judgeRuntime`). */
type ListedEcosystem = Exclude<Ecosystem, 'runtime'>

/** One declared dependency. `name` is the registry name, a git url (Swift), `owner/repo` (Actions) or an image; `current` its lower bound. */
export interface Dependency {
  name: string
  current: string
  /** a tool the build uses and the product does not run (a dev dependency); absent is a runtime dependency */
  dev?: boolean
  /** a commit pin whose comment states one or two version parts (`# v1`): its patch is unknown, so any newer release is a row */
  imprecise?: boolean
}

/** The newest version of a dependency, or undefined / a throw when it cannot be looked up (soft: counted, never a finding). */
export type Lookup = (query: { ecosystem: Ecosystem; name: string; current: string }) => Promise<string | undefined>

/** `dev`: every dependency of the ecosystem is a build tool (a workflow's actions run in CI, never in the product). */
const ECOSYSTEMS: { ecosystem: ListedEcosystem; label: string; dev: boolean }[] = [
  { ecosystem: 'cargo', label: 'Cargo', dev: false },
  { ecosystem: 'python', label: 'Python', dev: false },
  { ecosystem: 'swift', label: 'Swift', dev: false },
  { ecosystem: 'docker', label: 'Docker', dev: false },
  { ecosystem: 'actions', label: 'GitHub Actions', dev: true },
]

const MAX_LOOKUPS = 40
const CONCURRENCY = 8
const LOOKUP_TIMEOUT_MS = 15_000
const USER_AGENT = 'software-factory-hygiene'

/** The numeric lower bound of a version requirement (`^1.2`, `1.2`, `>=1.2,<2`, `~=1.2`); undefined for `*`, `<2` or no digits. */
export function lowerBound(requirement: string): string | undefined {
  for (const part of requirement.split(',')) {
    const bit = part.trim()
    if (bit.startsWith('<') || bit.startsWith('!=')) continue
    const match = /^[~^=>\s]*v?(\d+(?:\.\d+)*)/.exec(bit)
    if (match?.[1]) return match[1]
  }
  return undefined
}

function parseToml(text: string): Record<string, unknown> | undefined {
  try {
    return asRecord(Bun.TOML.parse(text))
  } catch {
    return undefined
  }
}

const CARGO_SECTIONS = ['dependencies', 'dev-dependencies', 'build-dependencies']
const CARGO_DEV_SECTIONS = new Set(['dev-dependencies', 'build-dependencies'])

/** The versioned crates.io dependencies of a `Cargo.toml`; path and git dependencies and ones without a version are left out. */
export function cargoDependencies(text: string): Dependency[] {
  const toml = parseToml(text)
  if (!toml) return []
  const tables: { table: unknown; dev: boolean }[] = [
    ...CARGO_SECTIONS.map((section) => ({ table: toml[section], dev: CARGO_DEV_SECTIONS.has(section) })),
    { table: asRecord(toml.workspace)?.dependencies, dev: false },
    ...Object.values(asRecord(toml.target) ?? {}).flatMap((target) =>
      CARGO_SECTIONS.map((section) => ({ table: asRecord(target)?.[section], dev: CARGO_DEV_SECTIONS.has(section) })),
    ),
  ]
  const out: Dependency[] = []
  for (const { table, dev } of tables) {
    for (const [key, value] of Object.entries(asRecord(table) ?? {})) {
      const spec = asRecord(value)
      const requirement = typeof value === 'string' ? value : spec?.version
      if (typeof requirement !== 'string' || spec?.path !== undefined || spec?.git !== undefined) continue
      const current = lowerBound(requirement)
      const name = typeof spec?.package === 'string' ? spec.package : key
      if (current) out.push({ name, current, ...(dev ? { dev } : {}) })
    }
  }
  return out
}

/** `name[extra]>=1.2; marker` -> the name and lower bound; a direct reference (`@ url`) or an unversioned line is left out. */
function pythonRequirement(raw: string, dev = false): Dependency | undefined {
  const line = raw.split(';')[0]?.split(' #')[0]?.trim() ?? ''
  const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*([<>=!~^][^@]*)$/.exec(line)
  const current = match?.[2] ? lowerBound(match[2]) : undefined
  return match?.[1] && current ? { name: match[1], current, ...(dev ? { dev } : {}) } : undefined
}

/** A requirements file named for development (`requirements-dev.txt`, `dev-requirements.txt`, `requirements/test.txt`, lint, docs). */
const DEV_REQUIREMENTS = /(?:^|[/_.-])(?:dev|test|tests|lint|docs|ci)(?:[/_.-]|$)/i

/** The dependencies of a `pyproject.toml` (PEP 621, dependency groups, Poetry) or, for a `requirements*.txt`, its pins. Dependency groups, Poetry groups and development requirements files are dev. */
export function pythonDependencies(text: string, file = 'pyproject.toml'): Dependency[] {
  if (!file.endsWith('.toml')) {
    const dev = DEV_REQUIREMENTS.test(file)
    return text
      .split('\n')
      .filter((line) => !line.trim().startsWith('-') && !line.includes('://'))
      .flatMap((line) => pythonRequirement(line, dev) ?? [])
  }
  const toml = parseToml(text)
  if (!toml) return []
  const project = asRecord(toml.project)
  const poetry = asRecord(asRecord(toml.tool)?.poetry)
  const lists: { list: unknown; dev: boolean }[] = [
    { list: project?.dependencies, dev: false },
    ...Object.values(asRecord(project?.['optional-dependencies']) ?? {}).map((list) => ({ list, dev: false })),
    ...Object.values(asRecord(toml['dependency-groups']) ?? {}).map((list) => ({ list, dev: true })),
  ]
  const out = lists.flatMap(({ list, dev }) =>
    (Array.isArray(list) ? list : []).flatMap((item) =>
      typeof item === 'string' ? (pythonRequirement(item, dev) ?? []) : [],
    ),
  )
  const poetryTables = [
    { table: poetry?.dependencies, dev: false },
    ...Object.values(asRecord(poetry?.group) ?? {}).map((group) => ({
      table: asRecord(group)?.dependencies,
      dev: true,
    })),
  ]
  for (const { table, dev } of poetryTables) {
    for (const [name, value] of Object.entries(asRecord(table) ?? {})) {
      const requirement = typeof value === 'string' ? value : asRecord(value)?.version
      const current = typeof requirement === 'string' ? lowerBound(requirement) : undefined
      if (name !== 'python' && current) out.push({ name, current, ...(dev ? { dev } : {}) })
    }
  }
  return out
}

const SWIFT_FROM =
  /\.package\(\s*(?:name:\s*"[^"]*"\s*,\s*)?url:\s*"([^"]+)"\s*,\s*(?:from:|exact:|\.upToNext(?:Major|Minor)\(\s*from:|\.exact\()\s*"([^"]+)"/g
const SWIFT_RANGE = /\.package\(\s*(?:name:\s*"[^"]*"\s*,\s*)?url:\s*"([^"]+)"\s*,\s*"([^"]+)"\s*\.\.[.<]/g

/** The `.package(url:, from:)` dependencies of a `Package.swift` (`from`, `exact`, `upToNext...`, a range's lower end); `name` is the url. */
export function swiftPackages(text: string): Dependency[] {
  const out: Dependency[] = []
  for (const match of [...text.matchAll(SWIFT_FROM), ...text.matchAll(SWIFT_RANGE)]) {
    const current = lowerBound(match[2] ?? '')
    if (match[1] && current) out.push({ name: match[1], current })
  }
  return out
}

const HUB_PREFIX = /^(?:docker\.io|registry-1\.docker\.io)\//

/** Docker Hub only: a first path segment with a dot or a port, or `localhost`, names another registry. */
function onDockerHub(image: string): boolean {
  const [first = '', ...rest] = image.replace(HUB_PREFIX, '').split('/')
  return !(rest.length && (/[.:]/.test(first) || first === 'localhost'))
}

/** An image reference Docker Hub can judge: one of its own images, at a tag that states a version. */
const judgedByHub = (dep: Dependency): boolean => onDockerHub(dep.name) && IMAGE_TAG.test(dep.current)

/** `registry/name:tag` -> `{ name, current: tag }`; `latest`, no tag, a variable or a digest-only reference is not judged. */
function imageReference(reference: string): Dependency | undefined {
  if (reference.includes('$')) return undefined
  const withoutDigest = reference.split('@')[0] ?? ''
  const slash = withoutDigest.lastIndexOf('/')
  const colon = withoutDigest.indexOf(':', slash + 1)
  if (colon < 0) return undefined
  const name = withoutDigest.slice(0, colon)
  const tag = withoutDigest.slice(colon + 1)
  return name && tag && tag !== 'latest' ? { name, current: tag } : undefined
}

/** The image names a compose file builds itself (`image:` beside `build:`): no registry has them to be asked about. */
function builtImages(text: string): Set<unknown> {
  let parsed: unknown
  try {
    parsed = parseYaml(text, { merge: true, logLevel: 'error' })
  } catch {
    return new Set() // nothing is left out: a look-up that then fails stays counted as not looked up
  }
  const services = Object.values(asRecord(asRecord(parsed)?.services) ?? {})
  return new Set(services.flatMap((service) => (asRecord(service)?.build ? [asRecord(service)?.image] : [])))
}

/**
 * The image references of a Dockerfile (`FROM`, stage aliases and `scratch` skipped) or a compose file (`image:`, without the
 * ones it builds), as written.
 */
function imageReferences(text: string, file = 'Dockerfile'): string[] {
  const isCompose = /\.ya?ml$/.test(file)
  const built = isCompose ? builtImages(text) : new Set()
  const stages = new Set<string>()
  const out: string[] = []
  for (const line of text.split('\n')) {
    if (isCompose) {
      const image = /^\s*image:\s*["']?([^\s"'#]+)/.exec(line)?.[1]
      if (image && !built.has(image)) out.push(image)
      continue
    }
    const from = /^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(line)
    if (!from?.[1]) continue
    const reference = from[1]
    if (reference.toLowerCase() !== 'scratch' && !stages.has(reference.toLowerCase())) out.push(reference)
    if (from[2]) stages.add(from[2].toLowerCase())
  }
  return out
}

/** The base images of a Dockerfile or a compose file with a tag to judge; the Bun and Node images are `runtime` pins, not these. */
export function dockerImages(text: string, file = 'Dockerfile'): Dependency[] {
  return imageReferences(text, file).flatMap((reference) => {
    const dependency = imageReference(reference)
    return dependency && !runtimeOfImage(dependency.name) ? [dependency] : []
  })
}

/** One `uses: owner/repo@ref` line: the ref and its trailing comment. */
const USES = /^\s*(?:-\s+)?uses:\s*["']?([\w.-]+\/[\w.-]+)(?:\/[^@\s"']*)?@([^\s"'#]+)["']?[ \t]*(?:#[ \t]*(.*))?$/gm
const VERSION_REF = /^v?(\d+(?:\.\d+)*)$/
const COMMIT_REF = /^[0-9a-f]{40}$/
/** the comment that states a commit pin's version (`# v4`, `# v1.2.3`, `# 1.2.3`); a bare number is prose */
const VERSION_COMMENT = /^(?:v(\d+(?:\.\d+)*)|(\d+(?:\.\d+)+))(?:\s|$)/

/**
 * The `uses:` references of a workflow with a version to judge: a version tag, or a commit with the version in its comment.
 * `bare` counts the commit pins without one, which nothing can look up. Branches, local and docker actions are not judged.
 */
function usesPins(text: string): { dependencies: Dependency[]; bare: number } {
  const dependencies: Dependency[] = []
  let bare = 0
  for (const [, name = '', ref = '', comment = ''] of text.matchAll(USES)) {
    const commit = COMMIT_REF.test(ref)
    const stated = commit ? VERSION_COMMENT.exec(comment) : VERSION_REF.exec(ref)
    const current = stated?.[1] ?? stated?.[2]
    // a commit does not move: a comment that states only `v1` or `1.9` hides the release it is at
    const imprecise = commit && current !== undefined && current.split('.').length < 3
    if (current) dependencies.push({ name, current, ...(imprecise ? { imprecise: true } : {}) })
    else if (commit) bare++
  }
  return { dependencies, bare }
}

export const actionUses = (text: string): Dependency[] => usesPins(text).dependencies

/** A commit pin whose comment states no patch: the release it is at is unknown, so any newer release is at least a minor behind. */
const unstatedPatch = (dep: Dependency, latest: string): 'minor' | undefined =>
  dep.imprecise && compareVersions(latest, dep.current) > 0 ? 'minor' : undefined

const numbers = (version: string): number[] =>
  version
    .replace(/^v/, '')
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0)

/** The gap between `current` and `latest` judged only down to the precision `current` states (`v4` is current at `4.2.1`); patch gaps are none. */
export function gap(current: string, latest: string): 'major' | 'minor' | undefined {
  const [a, b] = [numbers(current), numbers(latest)]
  if ((b[0] ?? 0) > (a[0] ?? 0)) return 'major'
  if ((b[0] ?? 0) === (a[0] ?? 0) && a.length > 1 && (b[1] ?? 0) > (a[1] ?? 0)) return 'minor'
  return undefined
}

const compareVersions = (x: string, y: string): number => {
  const [a, b] = [numbers(x), numbers(y)]
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0)
    if (d) return d
  }
  return 0
}

/** The newest plain release in a list of tag names (`v1.2.3`, `1.2`); pre-releases are left out. */
export function newestRelease(tags: string[]): string | undefined {
  return tags
    .map((tag) => /^v?(\d+(?:\.\d+)*)$/.exec(tag)?.[1])
    .filter((tag): tag is string => tag !== undefined)
    .sort(compareVersions)
    .at(-1)
}

const IMAGE_TAG = /^(v?)(\d+(?:\.\d+)*)(-[A-Za-z][\w.-]*)?$/

/**
 * The newest tag of the same shape (prefix, number of version parts, variant suffix) as `current`, prefix and suffix kept.
 * When the image publishes tags one part deeper (`9.1.3` beside `9.1`), a candidate counts only if such a tag exists under it:
 * a bare `9.2` with no `9.2.N` is a pre-release line (its `9.2.0-rc2` has another suffix), not an upgrade.
 */
export function newestSameShape(current: string, tags: string[]): string | undefined {
  const own = IMAGE_TAG.exec(current)
  if (!own) return undefined
  const [, prefix = '', digits = '', suffix = ''] = own
  const parts = digits.split('.').length
  const versions = (size: number): string[] =>
    tags.flatMap((tag) => {
      const m = IMAGE_TAG.exec(tag)
      return m !== null && (m[1] ?? '') === prefix && (m[3] ?? '') === suffix && (m[2] ?? '').split('.').length === size
        ? [m[2] ?? '']
        : []
    })
  const deeper = versions(parts + 1)
  const released = (version: string): boolean => !deeper.length || deeper.some((full) => full.startsWith(`${version}.`))
  const newest = versions(parts).filter(released).sort(compareVersions).at(-1)
  return newest === undefined ? undefined : `${prefix}${newest}${suffix}`
}

async function fetchJson(url: string): Promise<Record<string, unknown>> {
  const timeout = AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
  const stop = passStop()
  const response = await fetch(url, {
    headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
    signal: stop ? AbortSignal.any([timeout, stop]) : timeout,
  })
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return asRecord(await response.json()) ?? {}
}

async function gitTags(tools: Tools, url: string): Promise<string[]> {
  const result = await exec([tools.git, 'ls-remote', '--tags', '--refs', '--', url], LOOKUP_TIMEOUT_MS)
  if (result.exitCode !== 0) throw new Error(`git ls-remote ${url} failed (exit ${result.exitCode})`)
  return result.stdout.split('\n').flatMap((line) => line.split('\trefs/tags/')[1]?.trim() ?? [])
}

/** Docker Hub only (the registries behind other hosts are not looked up); at most 3 pages of the most recently updated tags. */
async function hubTags(image: string, suffix: string): Promise<string[]> {
  const repo = image.replace(HUB_PREFIX, '')
  if (!onDockerHub(repo)) throw new Error(`${image}: not a Docker Hub image`)
  const path = repo.includes('/') ? repo : `library/${repo}`
  const filter = suffix ? `&name=${encodeURIComponent(suffix.slice(1))}` : ''
  let url: string | undefined =
    `https://hub.docker.com/v2/repositories/${path}/tags?page_size=100&ordering=last_updated${filter}`
  const names: string[] = []
  for (let page = 0; url && page < 3; page++) {
    const body = await fetchJson(url)
    const results = Array.isArray(body.results) ? body.results : []
    names.push(
      ...results.flatMap((row) => (typeof asRecord(row)?.name === 'string' ? [asRecord(row)?.name as string] : [])),
    )
    url = typeof body.next === 'string' ? body.next : undefined
  }
  return names
}

/** When a Docker Hub tag was last pushed (an official tag is moved by each patch, so this is the newest build under it). */
async function hubPushed(image: string, tag: string): Promise<Date | undefined> {
  const repo = image.replace(HUB_PREFIX, '')
  const path = repo.includes('/') ? repo : `library/${repo}`
  const body = await fetchJson(`https://hub.docker.com/v2/repositories/${path}/tags/${encodeURIComponent(tag)}`)
  return asDate(body.tag_last_pushed ?? body.last_updated)
}

/** The real registries: crates.io, PyPI, `git ls-remote --tags` (Swift, Actions) and Docker Hub. */
export const registryLookup =
  (tools: Tools): Lookup =>
  async ({ ecosystem, name, current }) => {
    switch (ecosystem) {
      case 'cargo': {
        const crate = asRecord((await fetchJson(`https://crates.io/api/v1/crates/${encodeURIComponent(name)}`)).crate)
        const latest = crate?.max_stable_version ?? crate?.max_version
        return typeof latest === 'string' ? latest : undefined
      }
      case 'python': {
        const latest = asRecord(
          (await fetchJson(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`)).info,
        )?.version
        return typeof latest === 'string' ? latest : undefined
      }
      case 'swift':
        return newestRelease(await gitTags(tools, name))
      case 'actions':
        return newestRelease(await gitTags(tools, `https://github.com/${name}`))
      case 'docker': {
        const suffix = IMAGE_TAG.exec(current)?.[3] ?? ''
        return newestSameShape(current, await hubTags(name, suffix))
      }
      case 'runtime':
        return name === 'bun' || name === 'node'
          ? latestRelease(name, current, await runtimeReleases(name))?.version
          : undefined
    }
  }

/** When a version was published, or undefined / a throw when it cannot be looked up (soft: the plan says the date is unknown). */
export type Released = (query: {
  ecosystem: 'npm' | 'cargo' | 'python' | 'docker' | 'runtime'
  name: string
  version: string
}) => Promise<Date | undefined>

const asDate = (value: unknown): Date | undefined => {
  const date = typeof value === 'string' ? new Date(value) : undefined
  return date && !Number.isNaN(date.getTime()) ? date : undefined
}

/** The publish dates the registries state: npm's `time`, crates.io's `created_at`, PyPI's upload time, Docker Hub's tag push time, a runtime release's own date. Swift and Actions have no date look-up. */
export const registryReleased: Released = async ({ ecosystem, name, version }) => {
  switch (ecosystem) {
    case 'docker':
      return hubPushed(name, version)
    case 'runtime': {
      if (name !== 'bun' && name !== 'node') return undefined
      const exact = /^\d+\.\d+\.\d+/.exec(version)?.[0]
      return (await runtimeReleases(name)).find((release) => release.version === exact)?.releasedAt
    }
    case 'npm': {
      const read = await npmRegistry().versions(name)
      return read.ok ? read.value.find((listed) => listed.version === version)?.publishedAt : undefined
    }
    case 'cargo':
      return asDate(
        asRecord(
          (
            await fetchJson(
              `https://crates.io/api/v1/crates/${encodeURIComponent(name)}/${encodeURIComponent(version)}`,
            )
          ).version,
        )?.created_at,
      )
    case 'python': {
      const urls = (
        await fetchJson(`https://pypi.org/pypi/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`)
      ).urls
      return asDate(asRecord(Array.isArray(urls) ? urls[0] : undefined)?.upload_time_iso_8601)
    }
  }
}

/** The rows with the day their latest version was published, where the registry says it (the first `MAX_LOOKUPS`). The refresh plans the cooldown from it. */
async function withReleased(
  rows: DependencyRow[],
  dated: 'npm' | 'cargo' | 'python' | 'docker' | 'runtime' | undefined,
  released: Released,
): Promise<DependencyRow[]> {
  const known = await pool(rows.slice(0, MAX_LOOKUPS), async (row) => {
    if (!dated) return row
    const releasedAt = await released({ ecosystem: dated, name: row.name, version: row.latest }).catch(() => undefined)
    return releasedAt ? { ...row, releasedAt } : row
  })
  return [...known, ...rows.slice(MAX_LOOKUPS)]
}

/** One ecosystem's evidence; the refresh (`foldDependencies`) turns every ecosystem's finding into the one `deps` finding. */
async function ecosystemFinding(
  ecosystem: DependencyEcosystem,
  rows: DependencyRow[],
  dated: 'npm' | 'cargo' | 'python' | 'docker' | 'runtime' | undefined,
  released: Released,
): Promise<ProbeFinding> {
  const dependencies = await withReleased(rows, dated, released)
  const now = new Date()
  const lines = dependencies.map(
    (row) =>
      `${row.name} ${row.current} -> ${row.latest} (${row.size})${row.at ? `, in ${row.at}` : ''}${row.floating ? ', a tag that moves' : ''}${row.heldBack && isCooling(row, now) ? ', held back by the release-age cooldown' : ''}`,
  )
  return {
    ...finding(
      'deps',
      ecosystem === 'npm' ? 'deps' : `deps:${ecosystem}`,
      'Hygiene: outdated dependencies',
      lines,
      rows.length,
    ),
    rows: dependencies,
  }
}

async function pool<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = Array.from<R>({ length: items.length })
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
      while (next < items.length) {
        const index = next++
        results[index] = await work(items[index] as T)
      }
    }),
  )
  return results
}

const DOCKERFILE = /(?:^|\/)(?:Dockerfile[^/]*|[^/]*\.dockerfile)$/
const COMPOSE = /(?:^|\/)(?:docker-)?compose[^/]*\.ya?ml$/
const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/
const REQUIREMENTS = /(?:^|\/)requirements[^/]*\.txt$/
const SKIPPED_DIRS = new Set(['node_modules', 'vendor', 'target', 'Pods', '.build'])

const readTracked = (path: string, file: string): string => {
  try {
    return readFileSync(join(path, file), 'utf8')
  } catch {
    return ''
  }
}

const WORKFLOW_FILE = /^\.github\/(?:workflows\/[^/]+|actions\/.+\/action)\.ya?ml$/

/** `docs/evidence/` is the frozen record of a measured run: its pins are never built or shipped, so none of them is outdated. */
const FROZEN_RECORD = /^docs\/evidence\//

/** The tracked files of the checkout the probe reads, without vendored directories and frozen records. */
async function trackedFiles(tools: Tools, path: string): Promise<string[]> {
  return (await gitOut(tools, path, ['ls-files', '-z']).catch(() => ''))
    .split('\0')
    .filter((file) => file && !FROZEN_RECORD.test(file) && !file.split('/').some((part) => SKIPPED_DIRS.has(part)))
}

/**
 * Every Bun and Node pin the tracked files hold: `packageManager` of each `package.json`, the version files, `.tool-versions`,
 * `mise.toml`, the setup-bun and setup-node inputs of the workflows and composite actions, and the image tags of the
 * Dockerfiles and compose files. The same pin written twice in one place is one.
 */
function runtimePins(path: string, tracked: readonly string[]): RuntimePin[] {
  const base = (file: string): string => file.split('/').at(-1) ?? file
  const pins = tracked.flatMap((file): RuntimePin[] => {
    const name = base(file)
    if (name === 'package.json') return packageManagerPins(readTracked(path, file), file)
    if (name === '.bun-version' || name === '.nvmrc' || name === '.node-version')
      return versionFilePins(readTracked(path, file), file)
    if (name === '.tool-versions') return toolVersionsPins(readTracked(path, file), file)
    if (name === 'mise.toml' || name === '.mise.toml') return miseToolPins(readTracked(path, file), file)
    if (WORKFLOW_FILE.test(file)) return workflowPins(readTracked(path, file), file)
    if (DOCKERFILE.test(file) || COMPOSE.test(file))
      return imagePins(imageReferences(readTracked(path, file), file), file)
    return []
  })
  const seen = new Set<string>()
  return pins.filter((found) => {
    const id = `${found.runtime}|${found.current}|${found.at}`
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

/** What each ecosystem declares in the tracked files; an empty list is an ecosystem the repo does not use. */
function declared(path: string, tracked: readonly string[]): Record<ListedEcosystem, Dependency[]> {
  const of = (match: (file: string) => boolean, parse: (text: string, file: string) => Dependency[]): Dependency[] =>
    tracked.filter(match).flatMap((file) => parse(readTracked(path, file), file))
  const base = (file: string): string => file.split('/').at(-1) ?? file
  return {
    cargo: of((file) => base(file) === 'Cargo.toml', cargoDependencies),
    python: lockedPython(
      of((file) => base(file) === 'pyproject.toml' || REQUIREMENTS.test(file), pythonDependencies),
      of((file) => base(file) === 'uv.lock', uvLocked),
    ),
    swift: of((file) => base(file) === 'Package.swift', swiftPackages),
    docker: of((file) => DOCKERFILE.test(file) || COMPOSE.test(file), dockerImages),
    actions: of((file) => WORKFLOW.test(file), actionUses),
  }
}

/** The locked `[[package]]` versions of a `uv.lock`, as dependencies. */
function uvLocked(text: string): Dependency[] {
  const packages = parseToml(text)?.package
  return (Array.isArray(packages) ? packages : []).flatMap((entry) => {
    const row = asRecord(entry)
    return typeof row?.name === 'string' && typeof row.version === 'string'
      ? [{ name: row.name, current: row.version }]
      : []
  })
}

/** A declared Python dependency is judged at its locked version when a `uv.lock` has one. */
function lockedPython(declaredDeps: Dependency[], locked: Dependency[]): Dependency[] {
  const normal = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, '-')
  const versions = new Map(locked.map((dep) => [normal(dep.name), dep.current]))
  return declaredDeps.map((dep) => ({ ...dep, current: versions.get(normal(dep.name)) ?? dep.current }))
}

interface EcosystemRun {
  outcome: 'found' | 'clean' | 'failed'
  detail: string
  findings: ProbeFinding[]
  /** the finding key the run could not judge: its part failed, or some of its look-ups did */
  unjudged?: string[]
}

/**
 * The runtime pins judged against the newest release of their runtime (`lookup`): an exact pin behind it is a row, and so is a
 * floating one (a tag, alias or range names no version, so it is no pin): its `latest` is the exact version to write. All pins of
 * one runtime are rows of the one `runtime` finding; the refresh plans them as one batch.
 */
async function judgeRuntime(pins: RuntimePin[], lookup: Lookup, released: Released): Promise<EcosystemRun> {
  const asked = new Map<string, Promise<string | undefined>>()
  const latestOf = (pin: RuntimePin): Promise<string | undefined> => {
    const id = `${pin.runtime}|${pin.version}`
    const known = asked.get(id)
    if (known) return known
    const answer = lookup({ ecosystem: 'runtime', name: pin.runtime, current: pin.version }).catch(() => undefined)
    asked.set(id, answer)
    return answer
  }
  const answers = await pool(pins, latestOf)
  const notLooked = answers.filter((latest) => latest === undefined).length
  if (answers.every((latest) => latest === undefined)) {
    return {
      outcome: 'failed',
      detail: `Runtime pins: no look-up worked (${notLooked} not looked up)`,
      findings: [],
      unjudged: ['deps'],
    }
  }
  const rows = pins.flatMap((pin, index): DependencyRow[] => {
    const latest = answers[index]
    if (latest === undefined) return []
    // a floating pin is a row unless its line is past what is judged (a Node line newer than the newest LTS is no step down)
    const filled = pin.version.split('.').concat(['0', '0']).slice(0, 3).join('.')
    const ahead = pin.version !== '' && Bun.semver.order(filled, latest) > 0
    if (pin.floating ? ahead : Bun.semver.order(pin.version, latest) >= 0) return []
    const size = pin.floating
      ? ((pin.version ? gap(pin.version, latest) : undefined) ?? 'patch')
      : severity(pin.version, latest)
    return [
      {
        name: pin.runtime,
        current: pin.current,
        latest: `${latest}${pin.suffix}`,
        size,
        ecosystem: 'runtime',
        dev: false,
        at: pin.at,
        ...(pin.floating ? { floating: true } : {}),
      },
    ]
  })
  const note = notLooked ? `, ${notLooked} not looked up` : ''
  const unjudged = notLooked ? { unjudged: ['deps'] } : {}
  if (!rows.length)
    return { outcome: 'clean', detail: `Runtime pins: nothing behind${note}`, findings: [], ...unjudged }
  rows.sort((a, b) => a.name.localeCompare(b.name) || (a.at ?? '').localeCompare(b.at ?? ''))
  const counts = [...Map.groupBy(rows, (row) => row.name)].map(([name, group]) => `${name} x${group.length}`)
  return {
    outcome: 'found',
    detail: `Runtime pins, ${rows.length} behind (${counts.join(', ')})${note}`,
    findings: [await ecosystemFinding('runtime', rows, 'runtime', released)],
    ...unjudged,
  }
}

async function judgeEcosystem(
  entry: (typeof ECOSYSTEMS)[number],
  dependencies: Dependency[],
  lookup: Lookup,
  released: Released,
  /** what the files hold that no look-up can judge, for the detail */
  unread = '',
): Promise<EcosystemRun> {
  // one dependency named in a dev group and a runtime table is a runtime dependency
  const merged = new Map<string, Dependency>()
  for (const dep of dependencies) {
    // a commit pin and a tag of one version are two dependencies: the mark keeps them apart
    const id = `${dep.name}@${dep.current}${dep.imprecise ? ' commit' : ''}`
    const seen = merged.get(id)
    merged.set(id, seen ? { ...seen, dev: seen.dev === true && dep.dev === true } : dep)
  }
  const all = [...merged.values()].sort((a, b) => a.name.localeCompare(b.name))
  // no look-up can ever judge these: counted apart, or the key would stay unjudged for good
  const unique = entry.ecosystem === 'docker' ? all.filter(judgedByHub) : all
  const skippedCount = all.length - unique.length
  const unjudgeable = `${skippedCount ? `, ${skippedCount} not judged (not on Docker Hub or no version tag)` : ''}${unread}`
  const batch = unique.slice(0, MAX_LOOKUPS)
  const answers = await pool(batch, (dep) =>
    lookup({ ecosystem: entry.ecosystem, name: dep.name, current: dep.current }).then(
      (latest) => latest,
      () => undefined,
    ),
  )
  const notLooked = unique.length - batch.length + answers.filter((latest) => latest === undefined).length
  if (answers.length > 0 && answers.every((latest) => latest === undefined)) {
    return {
      outcome: 'failed',
      detail: `${entry.label}: no look-up worked (${notLooked} not looked up)${unjudgeable}`,
      findings: [],
      unjudged: ['deps'],
    }
  }
  const rows = batch.flatMap((dep, index): DependencyRow[] => {
    const latest = answers[index]
    const size = latest === undefined ? undefined : (gap(dep.current, latest) ?? unstatedPatch(dep, latest))
    return latest !== undefined && size
      ? [
          {
            name: dep.name,
            current: dep.current,
            latest,
            size,
            ecosystem: entry.ecosystem,
            dev: entry.dev || dep.dev === true,
          },
        ]
      : []
  })
  rows.sort((a, b) => a.size.localeCompare(b.size) || a.name.localeCompare(b.name))
  const note = `${notLooked ? `, ${notLooked} not looked up` : ''}${unjudgeable}`
  if (!rows.length)
    return {
      outcome: 'clean',
      detail: `${entry.label}: nothing a minor or major behind${note}`,
      findings: [],
      ...(notLooked ? { unjudged: ['deps'] } : {}),
    }
  return {
    outcome: 'found',
    detail: `${entry.label}, ${rows.length} outdated${note}`,
    // a row whose look-up failed is unknown, not current: a run that raises nothing for want of it is no green verdict
    ...(notLooked ? { unjudged: ['deps'] } : {}),
    findings: [
      await ecosystemFinding(
        entry.ecosystem,
        rows,
        entry.ecosystem === 'cargo' || entry.ecosystem === 'python' || entry.ecosystem === 'docker'
          ? entry.ecosystem
          : undefined,
        released,
      ),
    ],
  }
}

/**
 * Installs the checkout's packages when it has a `package.json` and no `node_modules` yet; returns why it could not, undefined
 * when there was nothing to do or it worked. The `check` and `deadcode` probes read the installed tree, so a pass that does not
 * run the `deps` probe (a steady one) installs them itself.
 */
export async function installPackages(tools: Tools, path: string): Promise<string | undefined> {
  if (!existsSync(join(path, 'package.json')) || existsSync(join(path, 'node_modules'))) return undefined
  const install = await exec([tools.bun, 'install', '--frozen-lockfile'], INSTALL_TIMEOUT_MS, path)
  if (install.exitCode === 0) return undefined
  return install.exitCode === EXIT_TIMEOUT
    ? `bun install did not finish in ${INSTALL_TIMEOUT_MS / 60_000} min`
    : `bun install --frozen-lockfile failed (exit ${install.exitCode})`
}

async function bunRun(tools: Tools, path: string, released: Released): Promise<EcosystemRun | undefined> {
  if (!existsSync(join(path, 'package.json'))) return undefined
  const installFailure = await installPackages(tools, path)
  if (installFailure !== undefined) {
    return { outcome: 'failed', detail: installFailure, findings: [], unjudged: ['deps'] }
  }
  const read = await outdatedRows(tools, path)
  if (typeof read === 'string') return { outcome: 'failed', detail: read, findings: [], unjudged: ['deps'] }
  const outdated = mergeWorkspaces(read)
    .map((row) => ({ ...row, severity: severity(row.current, row.latest) }))
    .sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.name.localeCompare(b.name))
  if (!outdated.length) return { outcome: 'clean', detail: 'bun outdated: everything is at its latest', findings: [] }
  return {
    outcome: 'found',
    detail: `bun outdated, ${outdated.length} packages`,
    findings: [
      await ecosystemFinding(
        'npm',
        outdated.map((row) => ({
          name: row.name,
          current: row.current,
          latest: row.latest,
          size: row.severity,
          heldBack: row.heldBack,
          ecosystem: 'npm' as const,
          dev: row.dev,
          ...(row.candidate ? { candidate: true } : {}),
          ...(row.pins ? { pins: row.pins } : {}),
        })),
        'npm',
        released,
      ),
    ],
  }
}

/**
 * The upgrade plan of the checkout's `bun outdated` right now: every outdated package with the day its latest version was
 * published (a row whose date could not be looked up has none) and the plan's batches and held rows; `where` names the
 * workspaces each row is in. A string is why it could not be read. The scripted fix of the `deps` probe reads it, the probe's
 * own finding is made from the same rows.
 */
export async function bunPlan(
  tools: Tools,
  path: string,
  released: Released,
  now: Date,
  holds: readonly DependencyHold[] = [],
): Promise<{ rows: UpgradeRow[]; plan: UpgradePlan; where: Map<UpgradeRow, (string | undefined)[]> } | string> {
  // The held versions are read from the installed tree: without it a package would be offered past its hold.
  const installFailure = await installPackages(tools, path)
  if (installFailure !== undefined) return installFailure
  const read = await outdatedRows(tools, path)
  if (typeof read === 'string') return read
  // Every row is looked up: a cap would hide the patches listed after it from the scripted fix, at every pass.
  const merged = mergeWorkspaces(read)
  const looked = await pool(merged, async (row): Promise<UpgradeRow> => {
    const base = { name: row.name, current: row.current, latest: row.latest, size: severity(row.current, row.latest) }
    const releasedAt = await released({ ecosystem: 'npm', name: row.name, version: row.latest }).catch(() => undefined)
    return {
      ...base,
      heldBack: row.heldBack,
      ...(row.candidate ? { candidate: true } : {}),
      ...(row.pins ? { pins: row.pins } : {}),
      ...(releasedAt ? { releasedAt } : {}),
    }
  })
  const rows = applyHolds(looked, holds, now)
  const where = new Map(rows.map((row, index) => [row, merged[index]?.workspaces ?? []]))
  return { rows, plan: planUpgrades(rows, now), where }
}

/**
 * Outdated dependencies: `bun outdated` for a package.json, registry look-ups (`lookup`) for Cargo, Python, Swift, Docker and
 * Actions. One finding per ecosystem, each carrying its rows; `foldDependencies` decides whether anything is filed.
 */
export async function depsProbe(
  tools: Tools,
  path: string,
  lookup: Lookup = registryLookup(tools),
  released: Released = registryReleased,
): Promise<Outcome> {
  const tracked = await trackedFiles(tools, path)
  const lists = declared(path, tracked)
  const pins = runtimePins(path, tracked)
  // counted apart, never unjudged: no later run could judge them either, so the key would not heal
  const bare = tracked
    .filter((file) => WORKFLOW.test(file))
    .reduce((sum, file) => sum + usesPins(readTracked(path, file)).bare, 0)
  const unread = bare ? `, ${bare} commit pin${bare === 1 ? '' : 's'} without a version comment not looked up` : ''
  const runs = [
    await bunRun(tools, path, released),
    ...(pins.length ? [await judgeRuntime(pins, lookup, released)] : []),
    ...(await Promise.all(
      ECOSYSTEMS.map(async (entry) => {
        const note = entry.ecosystem === 'actions' ? unread : ''
        return lists[entry.ecosystem].length || note
          ? judgeEcosystem(entry, lists[entry.ecosystem], lookup, released, note)
          : undefined
      }),
    )),
  ].filter((run): run is EcosystemRun => run !== undefined)
  if (!runs.length) return skipped('no package file')
  const findings = runs.flatMap((run) => run.findings)
  const detail = runs.map((run) => run.detail).join('; ')
  const unjudged = runs.flatMap((run) => run.unjudged ?? [])
  const partly = runs.some((run) => run.outcome === 'failed') ? { partlyRun: true } : {}
  if (findings.length) return { ...unjudging(found(detail, findings), unjudged), ...partly }
  if (runs.some((run) => run.outcome === 'clean')) return { ...unjudging(clean(detail), unjudged), ...partly }
  return failed(detail)
}
