import { passStop } from '../../../kernel/pass-stop.ts'
import { npmRegistry } from '../../npm/registry.ts'
import { asRecord } from './workspaces.ts'

/**
 * The runtime pins of a repo: where a checkout names the Bun or Node it runs on (`packageManager`, version files, the
 * setup-bun and setup-node inputs of a workflow, the tags of the `oven/bun` and `node` images) and the registries that say
 * which version is newest. The parsers are pure; the `deps` probe judges what they return as the `runtime` ecosystem.
 */

export type Runtime = 'bun' | 'node'

export interface RuntimePin {
  runtime: Runtime
  /** the pin as written: `1.4.3`, `1.4-alpine`, `latest` */
  current: string
  /** the version or line it names (`1.4.3`, `1.4`, `22`); '' for an alias with no number (`latest`, `lts/*`) */
  version: string
  /** a tag, alias or range that moves: it names no exact version */
  floating: boolean
  /** the image variant the exact pin keeps (`-alpine`); '' outside an image */
  suffix: string
  /** where it is written: `Dockerfile: oven/bun`, `.bun-version` */
  at: string
}

const EXACT = /^\d+\.\d+\.\d+$/
const LINE = /^\d+(?:\.\d+)?(?:\.(?:x|\*))*$/
const RANGE = /^(?:\^|~|>=?)\s*(\d+(?:\.\d+){0,2})/
const ALIAS = /^(?:latest|lts|lts\/\*|node|stable|current|canary|\*|x)$/i
/** What follows the version in an image tag: the OS or the image flavour. */
const VARIANT = /^(?:alpine[\d.]*|slim|bookworm|bullseye|buster|trixie|debian|distroless|noble|jammy)(?:-|$)/

interface Spec {
  version: string
  floating: boolean
}

/** A version as a file or an input writes it; undefined for text that names no runtime version this probe can judge. */
function parseSpec(raw: string): Spec | undefined {
  const text = raw
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/^v(?=\d)/, '')
    .replace(/\+.*$/, '')
  if (EXACT.test(text)) return { version: text, floating: false }
  if (LINE.test(text)) return { version: text.replace(/(?:\.(?:x|\*))+$/, ''), floating: true }
  const range = RANGE.exec(text)?.[1]
  if (range) return { version: range, floating: true }
  return ALIAS.test(text) ? { version: '', floating: true } : undefined
}

const pin = (runtime: Runtime, raw: string, at: string, suffix = ''): RuntimePin[] => {
  const spec = parseSpec(raw)
  return spec ? [{ runtime, current: `${raw.trim().replace(/^["']|["']$/g, '')}${suffix}`, ...spec, suffix, at }] : []
}

/** `packageManager: "bun@1.4.3"` of a `package.json`, the root's or a workspace's. */
export function packageManagerPins(text: string, file: string): RuntimePin[] {
  try {
    const value = asRecord(JSON.parse(text))?.packageManager
    const match = typeof value === 'string' ? /^bun@(.+)$/.exec(value.trim()) : null
    return match?.[1] ? pin('bun', match[1], `${file}: packageManager`) : []
  } catch {
    return []
  }
}

const FILE_RUNTIME: Record<string, Runtime> = { '.bun-version': 'bun', '.nvmrc': 'node', '.node-version': 'node' }

/** `.bun-version`, `.nvmrc` or `.node-version`: the first line that is not blank or a comment. */
export function versionFilePins(text: string, file: string): RuntimePin[] {
  const runtime = FILE_RUNTIME[file.split('/').at(-1) ?? file]
  const line = text.split('\n').find((candidate) => candidate.trim() && !candidate.trim().startsWith('#'))
  return runtime && line ? pin(runtime, line, file) : []
}

const TOOL_RUNTIME: Record<string, Runtime> = { bun: 'bun', node: 'node', nodejs: 'node' }

/** `.tool-versions` (asdf, mise): `bun 1.4.2`, `nodejs 22.11.0`; the first of several fallbacks. */
export function toolVersionsPins(text: string, file: string): RuntimePin[] {
  return text.split('\n').flatMap((line) => {
    const [tool = '', version] = line.split('#')[0]?.trim().split(/\s+/) ?? []
    const runtime = TOOL_RUNTIME[tool]
    return runtime && version ? pin(runtime, version, file) : []
  })
}

/** `mise.toml`: `[tools]` entries `bun = "1.4.2"`, `node = ["22", "20"]` or `bun = { version = "1.4" }`. */
export function miseToolPins(text: string, file: string): RuntimePin[] {
  let toml: Record<string, unknown> | undefined
  try {
    toml = asRecord(Bun.TOML.parse(text))
  } catch {
    return []
  }
  const tools = asRecord(toml?.tools) ?? {}
  return Object.entries(tools).flatMap(([name, value]) => {
    const runtime = TOOL_RUNTIME[name]
    const first = Array.isArray(value) ? value[0] : value
    const version = typeof first === 'string' ? first : asRecord(first)?.version
    return runtime && typeof version === 'string' ? pin(runtime, version, file) : []
  })
}

const SETUP: Record<string, { runtime: Runtime; input: string }> = {
  'oven-sh/setup-bun': { runtime: 'bun', input: 'bun-version' },
  'actions/setup-node': { runtime: 'node', input: 'node-version' },
}

const indentOf = (line: string): number => line.length - line.trimStart().length
const isDash = (line: string | undefined): boolean => /^\s*-\s/.test(line ?? '')

/** The `- ` line a step's key sits under: the line itself when it starts with the dash, else the nearest dash left of it. */
function stepStart(lines: readonly string[], index: number): number {
  const key = lines[index] ?? ''
  if (isDash(key)) return index
  let start = index
  while (start > 0 && !(isDash(lines[start]) && indentOf(lines[start] ?? '') < indentOf(key))) start--
  return start
}

/**
 * The `bun-version` of every `oven-sh/setup-bun` step and the `node-version` of every `actions/setup-node` step in a workflow
 * or composite action. A value that is an expression (`${{ matrix.node }}`) is not judged.
 */
export function workflowPins(text: string, file: string): RuntimePin[] {
  const lines = text.split('\n')
  const out: RuntimePin[] = []
  lines.forEach((line, index) => {
    const used = /^\s*(?:-\s+)?uses:\s*["']?([\w.-]+\/[\w.-]+)/.exec(line)?.[1]
    const setup = used ? SETUP[used] : undefined
    if (!setup) return
    // the step runs from its `- ` line to the next line at or left of that dash
    const start = stepStart(lines, index)
    const stepIndent = indentOf(lines[start] ?? '')
    for (let next = start + 1; next < lines.length; next++) {
      const candidate = lines[next] ?? ''
      if (candidate.trim() && !candidate.trim().startsWith('#') && indentOf(candidate) <= stepIndent) break
      const value = new RegExp(`^\\s*${setup.input}:\\s*(.+?)\\s*(?:\\s#.*)?$`).exec(candidate)?.[1]
      if (value && !value.includes('${{')) out.push(...pin(setup.runtime, value, `${file}: ${setup.input}`))
    }
  })
  return out
}

/** The runtime an image name is, with the registry prefix and `library/` left off. */
export function runtimeOfImage(name: string): Runtime | undefined {
  const plain = name.replace(/^(?:docker\.io|registry-1\.docker\.io)\//, '').replace(/^library\//, '')
  return plain === 'oven/bun' ? 'bun' : plain === 'node' ? 'node' : undefined
}

/** The `oven/bun` and `node` images among a Dockerfile's or compose file's image references; a tag with no number floats. */
export function imagePins(references: readonly string[], file: string): RuntimePin[] {
  return references.flatMap((reference) => {
    if (reference.includes('$')) return []
    const withoutDigest = reference.split('@')[0] ?? ''
    const colon = withoutDigest.indexOf(':', withoutDigest.lastIndexOf('/') + 1)
    const name = colon < 0 ? withoutDigest : withoutDigest.slice(0, colon)
    const runtime = runtimeOfImage(name)
    if (!runtime) return []
    const at = `${file}: ${name}`
    const tag = colon < 0 ? 'latest' : withoutDigest.slice(colon + 1)
    const [head = '', ...rest] = tag.split('-')
    const suffix = rest.length ? `-${rest.join('-')}` : ''
    if (/^v?\d/.test(head)) return pin(runtime, head, at, suffix)
    if (VARIANT.test(tag)) return [{ runtime, current: tag, version: '', floating: true, suffix: `-${tag}`, at }]
    return ALIAS.test(head) ? [{ runtime, current: tag, version: '', floating: true, suffix, at }] : []
  })
}

// ---- the registries ----

export interface Release {
  version: string
  releasedAt?: Date
  /** a Node release of a long-term-support line */
  lts?: boolean
}

const TIMEOUT_MS = 15_000
const CACHE_MS = 30 * 60_000
const cache = new Map<Runtime, { at: number; releases: Promise<Release[]> }>()

async function nodeReleases(): Promise<Release[]> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const stop = passStop()
  const response = await fetch('https://nodejs.org/dist/index.json', {
    headers: { accept: 'application/json' },
    signal: stop ? AbortSignal.any([timeout, stop]) : timeout,
  })
  if (!response.ok) throw new Error(`nodejs.org: HTTP ${response.status}`)
  const body: unknown = await response.json()
  return (Array.isArray(body) ? body : []).flatMap((entry): Release[] => {
    const row = asRecord(entry)
    const version = typeof row?.version === 'string' ? row.version.replace(/^v/, '') : ''
    if (!EXACT.test(version)) return []
    const date = typeof row?.date === 'string' ? new Date(row.date) : undefined
    return [
      {
        version,
        ...(date && !Number.isNaN(date.getTime()) ? { releasedAt: date } : {}),
        ...(typeof row?.lts === 'string' ? { lts: true } : {}),
      },
    ]
  })
}

async function bunReleases(): Promise<Release[]> {
  const read = await npmRegistry().versions('bun')
  if (!read.ok) throw new Error(read.error.detail)
  return read.value
    .filter(({ version }) => EXACT.test(version))
    .map(({ version, publishedAt }) => ({ version, releasedAt: publishedAt }))
}

/** Every stable release of a runtime: the npm `bun` package for Bun, nodejs.org's index for Node. Kept for half an hour: one sweep asks for the same list per repo. */
export function runtimeReleases(runtime: Runtime): Promise<Release[]> {
  const cached = cache.get(runtime)
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.releases
  const releases = runtime === 'bun' ? bunReleases() : nodeReleases()
  cache.set(runtime, { at: Date.now(), releases })
  releases.catch(() => cache.delete(runtime))
  return releases
}

const newest = (releases: readonly Release[]): Release | undefined =>
  [...releases].sort((a, b) => Bun.semver.order(a.version, b.version)).at(-1)

const majorOf = (version: string): number => Number.parseInt(version, 10)

/**
 * The version a pin on `version` (a version, a line, or '' for an alias) is judged against: for Bun the newest release; for Node
 * the newest release of the pin's own line while that line is one of the three newest long-term-support lines (the active one
 * and the two in maintenance: a line stays a little past its end of life, never short of it), otherwise the newest
 * long-term-support release (an older line is a major behind).
 */
export function latestRelease(runtime: Runtime, version: string, releases: readonly Release[]): Release | undefined {
  if (runtime === 'bun') return newest(releases)
  const lts = releases.filter((release) => release.lts)
  const supported = [...new Set(lts.map((release) => majorOf(release.version)))].sort((a, b) => b - a).slice(0, 3)
  const line = version ? majorOf(version) : undefined
  return line !== undefined && supported.includes(line)
    ? newest(releases.filter((release) => majorOf(release.version) === line))
    : newest(lts)
}
