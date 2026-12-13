import { format } from 'node:util'
import { fileURLToPath } from 'node:url'
import { isQuiet, logEvent, quietly, telemetryOn } from '../../kernel/telemetry.ts'

export { quietly }

/**
 * Puts an ISO time in front of every line of what the process writes. A chunk need not end in a newline, so the stamper
 * remembers whether the next character starts a line. An empty line gets a time too: every line of the log has one.
 */
export function lineStamper(now: () => Date = () => new Date()): (text: string) => string {
  let atStart = true
  return (text) => {
    const parts = text.split('\n')
    let out = ''
    parts.forEach((part, index) => {
      if (part !== '') {
        if (atStart) out += `${now().toISOString()} `
        out += part
        atStart = false
      }
      if (index === parts.length - 1) return
      if (atStart) out += `${now().toISOString()} `
      out += '\n'
      atStart = true
    })
    return out
  }
}

const CONSOLE_METHODS = ['log', 'info', 'debug', 'warn', 'error'] as const

/** A stack frame: `at name (path:line:col)`, or `at path:line:col`; the path is the group, the line the next. */
const FRAME_IN_CALL = /^at .*? \((?:file:\/\/)?(.+):(\d+):\d+\)$/
const FRAME_BARE = /^at (?:file:\/\/)?(.+):(\d+):\d+$/
/** The files a site is never: this tap and the telemetry that records it. */
const OWN_FRAME = /\/(?:adapters\/otel\/console|kernel\/telemetry)\.ts$/
const INTERNAL_FRAME = /^(?:node|bun):|^internal\//
/** The repo's root directory, with its trailing slash: this file sits at apps/server/src/adapters/otel/console.ts under it. */
const REPO_ROOT = fileURLToPath(import.meta.url).slice(0, -'apps/server/src/adapters/otel/console.ts'.length)
const SITE_MAX = 64
/** A frame under `node_modules` starts at its last `node_modules/` segment: a Bun store path's directories never reach a site. */
const fromModules = (path: string): string | null => {
  const marked = `/${path}`
  const at = marked.lastIndexOf('/node_modules/')
  return at === -1 ? null : marked.slice(at + 1)
}
/** A package's head, `node_modules/<package>/` (a scope is `_` once the site is a safe word): a longer library site keeps it. */
const PACKAGE_HEAD = /^node_modules\/(?:_[^/]+\/)?[^/]+\//
/** A site over SITE_MAX: a library's keeps its head and elides the middle with `..`; any other is cut from the left. */
const fit = (site: string): string => {
  if (site.length <= SITE_MAX) return site
  const head = PACKAGE_HEAD.exec(site)?.[0]
  if (head && head.length + 2 < SITE_MAX) return `${head}..${site.slice(site.length - (SITE_MAX - head.length - 2))}`
  return site.slice(site.length - SITE_MAX)
}

/**
 * The first stack frame outside this tap, the telemetry and the runtime, as `path:line`: the path from the repo root on
 * (`apps/…`, `node_modules/…`), the file's name for a frame outside the repo, so no directory above the repo ever leaves. One
 * word of the safe characters, at most 64 (`fit`). No readable frame gives no site; it never throws.
 */
export function callSite(stack: string | undefined = new Error().stack, root = REPO_ROOT): string | undefined {
  try {
    for (const line of (stack ?? '').split('\n')) {
      const frame = FRAME_IN_CALL.exec(line.trim()) ?? FRAME_BARE.exec(line.trim())
      if (!frame) continue
      const path = (frame[1] ?? '').replace(/^file:\/\//, '')
      if (OWN_FRAME.test(path) || INTERNAL_FRAME.test(path)) continue
      const relative =
        fromModules(path) ?? (path.startsWith(root) ? path.slice(root.length) : (path.split('/').pop() ?? path))
      return fit(`${relative}:${frame[2]}`.replace(/[^A-Za-z0-9_.:/-]/g, '_'))
    }
  } catch {
    // a stack that cannot be read names no site
  }
  return undefined
}

type Write = (chunk: string | Uint8Array, ...rest: unknown[]) => boolean

interface Streams {
  stdout: { write: Write }
  stderr: { write: Write }
}

/**
 * Stamps what the process writes to stdout and stderr (`console.*` and direct writes alike: Bun's console does not go through
 * `process.stdout.write`, so the console methods are routed there). A `console.warn` or `console.error` that nothing
 * structured has reported also becomes one log record with the loop it happened in and the length of the line, no text:
 * every error line the server writes has a counterpart in ClickStack, with `site`: where in the server's source it was written. Returns what puts everything back.
 */
export function installStampedConsole(
  options: { now?: () => Date; streams?: Streams; target?: Console } = {},
): () => void {
  const streams = options.streams ?? process
  const target = options.target ?? console
  const originalWrites = { stdout: streams.stdout.write, stderr: streams.stderr.write }
  const originalConsole = CONSOLE_METHODS.map((method) => [method, Reflect.get(target, method) as unknown] as const)
  const wrap = (stream: 'stdout' | 'stderr') => {
    const stamp = lineStamper(options.now)
    const original = originalWrites[stream] as Write
    streams[stream].write = function (this: unknown, chunk: string | Uint8Array, ...rest: unknown[]) {
      const text = typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)
      return original.call(streams[stream], stamp(text), ...rest)
    }
  }
  wrap('stdout')
  wrap('stderr')
  const through =
    (stream: 'stdout' | 'stderr', level: 'warn' | 'error' | null) =>
    (...args: unknown[]) => {
      const line = format(...args)
      streams[stream].write(`${line}\n`)
      if (level && telemetryOn() && !isQuiet())
        logEvent(level, `console.${level}`, { chars: line.length, site: callSite() })
    }
  target.log = through('stdout', null)
  target.info = through('stdout', null)
  target.debug = through('stdout', null)
  target.warn = through('stderr', 'warn')
  target.error = through('stderr', 'error')
  return () => {
    streams.stdout.write = originalWrites.stdout
    streams.stderr.write = originalWrites.stderr
    for (const [method, original] of originalConsole) Reflect.set(target, method, original)
  }
}
