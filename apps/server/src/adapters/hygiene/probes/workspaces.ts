import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PeerPin } from '../../../domains/hygiene/upgrades.ts'
import { gitOut, type Tools } from '../git.ts'

/** One package of a bun repo: the root (`dir` is '') or a workspace member, with its `package.json` as read. */
export interface Workspace {
  dir: string
  /** the `name` in its `package.json`, '' when it has none (only the root may): what `bun outdated` prints as the row's workspace */
  name: string
  pkg: Record<string, unknown>
}

export const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const
export type Section = (typeof SECTIONS)[number]

export const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    return asRecord(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return undefined
  }
}

const workspaceOf = (dir: string, pkg: Record<string, unknown>): Workspace => ({
  dir,
  name: typeof pkg.name === 'string' ? pkg.name : '',
  pkg,
})

/**
 * The root and every workspace member: the tracked `package.json` files whose directory the root's `workspaces` patterns
 * (the list, or its `packages`) match. Empty when the root's `package.json` cannot be read.
 */
export async function workspaces(tools: Tools, path: string): Promise<Workspace[]> {
  const root = readJson(join(path, 'package.json'))
  if (!root) return []
  const declared = Array.isArray(root.workspaces) ? root.workspaces : asRecord(root.workspaces)?.packages
  const patterns = (Array.isArray(declared) ? declared : []).filter((item): item is string => typeof item === 'string')
  if (!patterns.length) return [workspaceOf('', root)]
  const clean = (pattern: string): string => pattern.replace(/^\.\//, '').replace(/\/$/, '')
  const globs = (negated: boolean): Bun.Glob[] =>
    patterns
      .filter((pattern) => pattern.startsWith('!') === negated)
      .map((pattern) => new Bun.Glob(clean(negated ? pattern.slice(1) : pattern)))
  const [included, excluded] = [globs(false), globs(true)]
  const members = (await gitOut(tools, path, ['ls-files', '-z']))
    .split('\0')
    .filter((file) => file.endsWith('/package.json') && !file.split('/').includes('node_modules'))
    .map((file) => file.slice(0, -'/package.json'.length))
    .filter((dir) => included.some((glob) => glob.match(dir)) && !excluded.some((glob) => glob.match(dir)))
    .flatMap((dir) => {
      const pkg = readJson(join(path, dir, 'package.json'))
      return pkg ? [workspaceOf(dir, pkg)] : []
    })
  return [workspaceOf('', root), ...members]
}

/**
 * The workspace a row of `bun outdated --recursive` names. A name no `package.json` carries is the root's: bun prints the root
 * as `bun.lock` names it, and a renamed root keeps its old name there. A `catalog` cell is no workspace's.
 */
export function workspaceNamed(all: readonly Workspace[], name: string | undefined): Workspace | undefined {
  const named = all.find((workspace) => workspace.name === name)
  return named ?? (name?.startsWith('catalog') ? undefined : all[0])
}

/** The installed `package.json` of a package as a workspace resolves it: its own `node_modules`, else the root's. */
function installedPackage(path: string, dir: string, name: string): Record<string, unknown> | undefined {
  for (const from of dir ? [dir, ''] : ['']) {
    const pkg = readJson(join(path, from, 'node_modules', name, 'package.json'))
    if (typeof pkg?.version === 'string') return pkg
  }
  return undefined
}

/** The installed version of a package as a workspace resolves it. */
export function installedVersion(path: string, dir: string, name: string): string | undefined {
  return installedPackage(path, dir, name)?.version as string | undefined
}

const VERSIONS_FILE = join('node_modules', 'basalt-server', 'versions.json')
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

/** The packages `basalt-server` may hold at its candidate; every other follows `bun outdated`. */
const holdable = (name: string): boolean => name === 'elysia' || name.startsWith('@elysia/')

/**
 * The exact peer dependencies of the installed packages the root and the workspaces declare, by the package they pin. A
 * range pins nothing, and a workspace's own package is the repo's to move.
 */
export function exactPeerPins(path: string, all: readonly Workspace[]): Map<string, PeerPin[]> {
  const own = new Set(all.map((workspace) => workspace.name))
  const pins = new Map<string, PeerPin[]>()
  const seen = new Set<string>()
  for (const { dir, pkg } of all) {
    for (const by of SECTIONS.flatMap((section) => Object.keys(asRecord(pkg[section]) ?? {}))) {
      const installed = own.has(by) ? undefined : installedPackage(path, dir, by)
      if (!installed) continue
      const byVersion = installed.version as string
      for (const [name, version] of Object.entries(asRecord(installed.peerDependencies) ?? {})) {
        const id = `${by}@${byVersion} ${name}`
        if (typeof version !== 'string' || !EXACT_VERSION.test(version) || seen.has(id)) continue
        seen.add(id)
        pins.set(name, [...(pins.get(name) ?? []), { by, byVersion, version }])
      }
    }
  }
  return pins
}

/**
 * The versions an installed `basalt-server` names for `elysia` and `@elysia/*` (`versions.json`: an object of package name to
 * exact version), read from the root's and every workspace's `node_modules`; where two installs differ the lower one holds.
 * A missing or unreadable file, and any entry that is not an exact version, holds nothing.
 */
export function candidateVersions(path: string, all: readonly Workspace[]): Map<string, string> {
  const held = new Map<string, string>()
  for (const { dir } of all) {
    const file = join(path, dir, VERSIONS_FILE)
    if (!existsSync(file)) continue
    for (const [name, version] of Object.entries(readJson(file) ?? {})) {
      if (!holdable(name) || typeof version !== 'string' || !EXACT_VERSION.test(version)) continue
      const other = held.get(name)
      if (other === undefined || Bun.semver.order(version, other) < 0) held.set(name, version)
    }
  }
  return held
}
