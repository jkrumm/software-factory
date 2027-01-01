import * as z from 'zod'
import { releasePath, releaseTag, releaseTagGlob, type ReleaseNotes } from '../../domains/basalt/bumps.ts'
import type { Waivers, Library, LibraryState } from '../../domains/basalt/drift.ts'
import { LIBRARIES } from '../../domains/basalt/drift.ts'
import type { BumpSources, ConsumerRead, DriftSources, UnreleasedSource } from '../../domains/basalt/ports.ts'
import { fragmentIssues, type PendingAsks, type PendingFragment } from '../../domains/basalt/release-due.ts'
import { PassStopped, passStop } from '../../kernel/pass-stop.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'
import { CannotExecute } from '../process.ts'
import { originDefault, type RepoLocator } from '../hygiene/checkout.ts'
import { defaultTools, gitOut, gitTry, ProcessFailed, type Tools } from '../hygiene/git.ts'

/** basalt-ui's own file in a consumer (its name is basalt-ui's word, not ours). */
export const BASALT_RECORD = '.basalt/manifest.json'
const FETCH_TIMEOUT_MS = 90_000
const NPM_TIMEOUT_MS = 15_000
/** A workspace repo has a handful of package.json files; more than this is not read. */
const MAX_PACKAGES = 60
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const
/** Directives that waive a lint rule; the reason follows after `--`. */
const WAIVER_DIRECTIVE = '(oxlint|eslint|stylelint|basalt)-disable'
/** The mark `basalt-ui`'s doctor check 15 matches (`docs/release.md` of basalt-ui). */
const UPSTREAM_MARK = /\bupstream:(?:issue_)?\d+\b/

const BasaltFile = z.object({
  roots: z.record(z.string(), z.unknown()).default({}),
  ejected: z.record(z.string(), z.object({ reason: z.string().nullish() }).passthrough()).default({}),
})
export const Profiles = z.object({
  profile: z.string().optional(),
  roots: z.record(z.string(), z.string()).default({}),
})
const Latest = z.object({ version: z.string().min(1) })

/** `^1.5.0`, `~1.5.0`, `>=1.5.0` -> `1.5.0`; a protocol (`workspace:*`) or a tag stays as written. */
export const pinOf = (range: string): string => range.replace(/^[\^~>=<\s]+/, '')

/** The versions each library is pinned at across the package.json texts; several pins of one library are joined by a comma. */
export function pinsOf(packageJsons: readonly unknown[]): Partial<Record<Library, string>> {
  const found = new Map<Library, Set<string>>()
  for (const basaltFile of packageJsons) {
    if (basaltFile === null || typeof basaltFile !== 'object') continue
    for (const field of DEPENDENCY_FIELDS) {
      const deps = (basaltFile as Record<string, unknown>)[field]
      if (deps === null || typeof deps !== 'object') continue
      for (const lib of LIBRARIES) {
        const range = (deps as Record<string, unknown>)[lib]
        if (typeof range === 'string') found.set(lib, (found.get(lib) ?? new Set()).add(pinOf(range)))
      }
    }
  }
  return Object.fromEntries([...found].map(([lib, versions]) => [lib, [...versions].sort().join(',')]))
}

/** The reason of a deliberate waiver that names no gap in basalt-ui (the charter's wording): counted apart from untagged. */
const NO_GAP_MARK = /\bno basalt-ui gap\s*(?:\*\/\}?)?\s*$/

/** Waivers in the text of `git grep -n` lines, and in the reasons of ejected parts: tagged, no gap named, or untagged. */
export function waiversOf(grepLines: readonly string[], ejectedReasons: readonly string[]): Waivers {
  const reasons = [...grepLines.filter(Boolean), ...ejectedReasons]
  return {
    total: reasons.length,
    withUpstream: reasons.filter((r) => UPSTREAM_MARK.test(r)).length,
    noGap: reasons.filter((r) => !UPSTREAM_MARK.test(r) && NO_GAP_MARK.test(r)).length,
  }
}

/** The newest tag of one library reachable from `ref`; git naming none (exit 128) is null, any other failure is the read's. */
async function newestTagOf(tools: Tools, dir: string, library: Library, ref: string): Promise<string | null> {
  try {
    const out = await gitOut(tools, dir, ['describe', '--tags', '--abbrev=0', '--match', releaseTagGlob(library), ref])
    return out.trim() || null
  } catch (error) {
    if (error instanceof ProcessFailed && error.message.endsWith('(exit 128)')) return null
    throw error
  }
}

/** `use` in the repo's directory; what git or the filesystem refuses is the port's error, the pass's stop is not. */
async function inRepo<T>(repos: RepoLocator, repo: string, use: (dir: string) => Promise<T>): Promise<Result<T>> {
  const located = await repos.locate(repo)
  if (!located.ok) return located
  try {
    return ok(await use(located.value))
  } catch (error) {
    if (error instanceof PassStopped) throw error
    if (error instanceof ProcessFailed) return err(portError(error.kind, error.message))
    if (error instanceof CannotExecute) return err(portError('gone', error.message))
    return err(portError('gone', `reading ${repo} failed: ${String(error)}`))
  }
}

/** Origin's default branch after a fetch that may fail (the last fetch's refs stand). */
async function branchOf(tools: Tools, dir: string): Promise<string> {
  await gitTry(tools, dir, ['fetch', '-q', 'origin'])
  const branch = await originDefault(tools, dir)
  if (!branch) throw new ProcessFailed(`no origin default branch in ${dir}`, 'refused')
  return branch
}

const filesOf = async (tools: Tools, dir: string, ref: string): Promise<string[]> =>
  (await gitOut(tools, dir, ['ls-tree', '-r', '--name-only', ref], FETCH_TIMEOUT_MS)).split('\n').filter(Boolean)

const FRAGMENT = /\.changes\/unreleased\/[^/]+\.ya?ml$/
/** A changie fragment names its package on a `project:` line; a single-project repo's fragments name none. */
const FRAGMENT_PROJECT = /^project:\s*['"]?([^'"\s]+)/m

/** Whether a fragment is this library's: its `project:` names it, or it names none. */
const ofLibrary = (text: string, library: Library): boolean => {
  const project = FRAGMENT_PROJECT.exec(text)?.[1]
  return project === undefined || project === library
}

/**
 * The pending fragments of one library: those added since its newest tag (every fragment with no tag), of its own
 * project or of none. A batch deletes nothing, so the tree's files alone would count what a release already shipped.
 */
async function fragmentsOf(
  tools: Tools,
  dir: string,
  ref: string,
  library: Library,
  tag: string | null,
): Promise<number> {
  const paths = tag
    ? (
        await gitOut(
          tools,
          dir,
          [
            'diff',
            '--name-only',
            '--no-renames',
            '--diff-filter=A',
            `${tag}..${ref}`,
            '--',
            ':(glob)**/.changes/unreleased/*',
          ],
          FETCH_TIMEOUT_MS,
        )
      ).split('\n')
    : await filesOf(tools, dir, ref)
  const texts = await Promise.all(
    paths
      .filter((path) => FRAGMENT.test(path))
      .map((path) => gitOut(tools, dir, ['show', `${ref}:${path}`], FETCH_TIMEOUT_MS)),
  )
  return texts.filter((text) => ofLibrary(text, library)).length
}

/** The fragments added past `tag` that are still on `ref` and are basalt-ui's (its own, or none named), asked or not. */
async function pendingFragmentsOf(tools: Tools, dir: string, ref: string, tag: string): Promise<PendingFragment[]> {
  const log = await gitOut(
    tools,
    dir,
    [
      'log',
      '--no-renames',
      '--diff-filter=A',
      '--name-only',
      '--format=@%ct',
      `${tag}..${ref}`,
      '--',
      ':(glob)**/.changes/unreleased/*',
    ],
    FETCH_TIMEOUT_MS,
  )
  const present = new Set(await filesOf(tools, dir, ref))
  const added = new Map<string, Date>()
  let at = new Date(0)
  for (const line of log.split('\n')) {
    if (line.startsWith('@')) at = new Date(Number(line.slice(1)) * 1000)
    else if (FRAGMENT.test(line) && present.has(line) && !added.has(line)) added.set(line, at)
  }
  const fragments = await Promise.all(
    [...added].map(async ([path, committedAt]) => ({
      committedAt,
      text: await gitOut(tools, dir, ['show', `${ref}:${path}`], FETCH_TIMEOUT_MS),
    })),
  )
  return fragments
    .filter((f) => ofLibrary(f.text, 'basalt-ui'))
    .map((f) => ({ committedAt: f.committedAt, issues: fragmentIssues(f.text) }))
}

/** `git grep`'s lines; exit 1 is "no match" (no waiver), any other failure is the read's (the last stored value stands). */
async function grepOut(tools: Tools, dir: string, args: string[]): Promise<string> {
  try {
    return await gitOut(tools, dir, args, FETCH_TIMEOUT_MS)
  } catch (error) {
    if (error instanceof ProcessFailed && error.message.endsWith('(exit 1)')) return ''
    throw error
  }
}

const showJson = async (tools: Tools, dir: string, ref: string, path: string): Promise<unknown> => {
  const text = await gitTry(tools, dir, ['show', `${ref}:${path}`])
  if (text === undefined) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * The drift job's reads, all from origin's default branch (a fetch first, then `git ls-tree`, `show`, `log` and `grep` on the
 * ref: no checkout is touched) and npm's registry. A repo is read only because the loop named it, and the loop names no work
 * repo. Every git process has a timeout.
 */
export function createBasaltSources(options: {
  repos: RepoLocator
  git?: string
  fetch?: typeof fetch
}): DriftSources & BumpSources & UnreleasedSource {
  const tools = defaultTools(options.git)
  const get = options.fetch ?? fetch
  return {
    async newest(library) {
      try {
        const timeout = AbortSignal.timeout(NPM_TIMEOUT_MS)
        const stop = passStop()
        const response = await get(`https://registry.npmjs.org/${library}/latest`, {
          headers: { accept: 'application/json' },
          signal: stop ? AbortSignal.any([timeout, stop]) : timeout,
        })
        if (!response.ok) return err(portError('gone', `npm answered ${response.status} for ${library}`))
        const parsed = Latest.safeParse(await response.json())
        return parsed.success
          ? ok(parsed.data.version)
          : err(portError('unreadable', `npm's answer for ${library} has no version`))
      } catch (error) {
        if (error instanceof PassStopped) throw error
        return err(portError('gone', `npm read of ${library} failed: ${String(error)}`))
      }
    },

    consumer(repo) {
      return inRepo<ConsumerRead>(options.repos, repo, async (dir) => {
        const ref = await branchOf(tools, dir)
        const files = await filesOf(tools, dir, ref)
        // a fixture's or a spike's package.json pins nothing the repo runs
        const packages = files
          .filter((f) => /(^|\/)package\.json$/.test(f) && !/(^|\/)(fixtures|spikes)\//.test(f))
          .slice(0, MAX_PACKAGES)
        const pins = pinsOf(await Promise.all(packages.map((path) => showJson(tools, dir, ref, path))))
        if (Object.keys(pins).length === 0) return { pins, basaltHead: null, waivers: { total: 0, withUpstream: 0 } }
        const basaltFile = BasaltFile.safeParse(await showJson(tools, dir, ref, BASALT_RECORD))
        const roots = basaltFile.success ? Object.keys(basaltFile.data.roots) : []
        const ejected = basaltFile.success ? Object.values(basaltFile.data.ejected).map((e) => e.reason ?? '') : []
        const paths = ['.basalt', ...roots, ':(glob)**/DESIGN.md', '.oxlintrc.basalt.json', '.stylelintrc.basalt.json']
        const head = (await gitOut(tools, dir, ['log', '-1', '--format=%H', ref, '--', ...paths])).trim()
        const grep =
          roots.length === 0 ? '' : await grepOut(tools, dir, ['grep', '-nE', WAIVER_DIRECTIVE, ref, '--', ...roots])
        return { pins, basaltHead: head || null, waivers: waiversOf(grep.split('\n'), ejected) }
      })
    },

    release(repo, library, version) {
      return inRepo<ReleaseNotes>(options.repos, repo, async (dir) => {
        await branchOf(tools, dir)
        const tag = `refs/tags/${releaseTag(library, version)}`
        const show = (path: string) => gitOut(tools, dir, ['show', `${tag}:${path}`])
        if (library !== 'basalt-ui') return { areas: [], notes: await show('MIGRATING.md') }
        const root = 'packages/basalt-ui'
        const names = (await filesOf(tools, dir, tag)).filter(
          (f) => f.startsWith(`${root}/migrations/areas/`) && f.endsWith('.json'),
        )
        const areas = await Promise.all(names.map(async (name) => ({ name, text: await show(name) })))
        return { areas, notes: await show(`${root}/CHANGELOG.md`) }
      })
    },

    profiles(repo) {
      return inRepo<string[]>(options.repos, repo, async (dir) => {
        const ref = await branchOf(tools, dir)
        const records = (await filesOf(tools, dir, ref)).filter(
          (f) => (f === BASALT_RECORD || f.endsWith(`/${BASALT_RECORD}`)) && !/(^|\/)(fixtures|spikes)\//.test(f),
        )
        const found = new Set<string>()
        for (const path of records) {
          const record = Profiles.safeParse(await showJson(tools, dir, ref, path))
          if (!record.success) continue
          for (const profile of [record.data.profile, ...Object.values(record.data.roots)]) {
            if (profile) found.add(profile)
          }
        }
        return [...found].toSorted()
      })
    },

    unreleased(repo, library) {
      return inRepo<string[]>(options.repos, repo, async (dir) => {
        const ref = await branchOf(tools, dir)
        const tag = await newestTagOf(tools, dir, library, ref)
        if (!tag) throw new ProcessFailed(`no release tag of ${library}`, 'refused')
        const path = releasePath(library)
        const past = await gitOut(tools, dir, ['rev-list', `${tag}..${ref}`, '--', ...(path ? [path] : [])])
        return past.split('\n').filter(Boolean)
      })
    },

    asked(repo) {
      return inRepo<PendingAsks>(options.repos, repo, async (dir) => {
        const ref = await branchOf(tools, dir)
        const tag = await newestTagOf(tools, dir, 'basalt-ui', ref)
        if (!tag) throw new ProcessFailed('no release tag of basalt-ui', 'refused')
        return { tag, fragments: await pendingFragmentsOf(tools, dir, ref, tag) }
      })
    },

    library(repo, library) {
      return inRepo<LibraryState>(options.repos, repo, async (dir) => {
        const ref = await branchOf(tools, dir)
        const tag = await newestTagOf(tools, dir, library, ref)
        const path = releasePath(library)
        const past = tag
          ? (await gitOut(tools, dir, ['rev-list', '--count', `${tag}..${ref}`, '--', ...(path ? [path] : [])])).trim()
          : '0'
        const fragments = await fragmentsOf(tools, dir, ref, library, tag)
        return { tag, commitsPast: Number(past) || 0, fragments, countsSinceTag: true }
      })
    },
  }
}
