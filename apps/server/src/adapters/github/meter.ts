import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import * as z from 'zod'
import { GITHUB_SAME_WINDOW_MS } from '@software-factory/contract'
import type { GithubCalls, GithubSpend, GithubWindow } from '../../domains/improve/ports.ts'
import { GITHUB_SAMPLE_EVERY_MS } from '../../kernel/github-cadence.ts'
import { reportLine } from '../../kernel/telemetry.ts'
import { githubHeaders, rateLimited } from './checks.ts'

/** Under this share of the hour's core budget the factory's own polls wait for the reset, so a lead's land is not refused. */
const FLOOR = 0.15
/** How often `rate_limit` is read; what was counted is handed over at every pass, so a restart costs a minute of counts. */
export const SAMPLE_EVERY_MS = GITHUB_SAMPLE_EVERY_MS
/** A larger answer is not kept: it is a busy repo's run list, which changes between two reads. */
const MAX_ENTRY_CHARS = 512 * 1024
const MAX_CACHE_CHARS = 32 * 1024 * 1024
const HTTP_TIMEOUT_MS = 15_000

/** A spooled `gh` call older than this belongs to a window that is gone: the server was down when it ran. */
const SPOOL_MAX_AGE_MS = 3_600_000
/** One line of the spool a factory session's `gh` writes: epoch seconds, the requests it costs, what ran. */
const SPOOL_LINE = /^(\d+) (\d{1,3}) (gh [a-z ]{1,40})$/

/** Requests of one caller and the reset of the window they were spent in, as far as an answer said. */
interface Spent {
  caller: string
  kind: keyof GithubCalls
  count: number
  resetSeconds: number | null
}

/** Who in the server asks GitHub. */
export type GithubCaller = 'intake' | 'ci' | 'batch' | 'ci-ledger' | 'ci-live' | 'ci-times' | 'branches'

const Core = z.looseObject({
  resources: z.looseObject({
    core: z.looseObject({ limit: z.number(), used: z.number(), reset: z.number() }),
  }),
})

/** One GET answer kept for its ETag: the body is sent again on a 304. */
interface KeptAnswer {
  etag: string
  body: string
  type: string
}

const KeptFile = z.record(z.string(), z.object({ etag: z.string(), body: z.string(), type: z.string() }))

/** The kept answers of `file`, oldest first. A file that does not read is no cache: the first pass pays in full, as before it existed. */
function readKept(file: string | undefined): Map<string, KeptAnswer> {
  if (!file) return new Map()
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return new Map()
  }
  const parsed = KeptFile.safeParse(raw)
  return new Map(parsed.success ? Object.entries(parsed.data) : [])
}

function writeKept(file: string, kept: Map<string, KeptAnswer>): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(kept)))
  renameSync(`${file}.tmp`, file)
}

export interface GithubMeterOptions {
  /** the API base; only requests under it are counted and kept */
  apiUrl: string
  /** `FACTORY_GITHUB_TOKEN`; without it the budget is not read */
  token: string | null
  fetch?: typeof fetch
  now?: () => number
  /** where the kept answers are written when a 200 adds or changes one, so a restart keeps the ETag cache; none: memory only */
  cacheFile?: string
  /** where a factory session's `gh` notes what it spent (`integrations/claude-code/bin/gh`); none: not read */
  spoolFile?: string
  /** where a kept answer or a spool that cannot be written or read is reported; the server's warning line when none is given */
  warn?: (line: string) => void
}

export interface GithubMeter {
  /** The fetch one caller uses: a GET GitHub answered before is conditional (a 304 spends nothing), and every request is counted. */
  fetchFor(caller: GithubCaller): typeof fetch
  /** whether a window still open has less than the floor left */
  low(): boolean
  /**
   * Hands over the windows seen, each with the requests spent in it since the last time; null when there are none to hand over. Once
   * per `SAMPLE_EVERY_MS` it first reads `rate_limit` (free), and then hands over the windows even with no request counted.
   * A window's `used` is the highest any answer said, because GitHub's replicas disagree and one that knows nothing of a
   * window answers 0.
   */
  sample(): Promise<GithubSpend | null>
}

export function githubMeter(options: GithubMeterOptions): GithubMeter {
  const api = options.apiUrl.replace(/\/+$/, '')
  const inner = options.fetch ?? fetch
  const now = options.now ?? Date.now
  const warn = options.warn ?? ((line: string) => reportLine('warn', line, 'github.cache_fault'))
  const kept = readKept(options.cacheFile)
  let keptChars = [...kept.values()].reduce((sum, entry) => sum + entry.body.length, 0)
  let dirty = false
  let windows: Omit<GithubWindow, 'calls'>[] = []
  let spent: Spent[] = []
  // GitHub keeps more than one core window, by endpoint; `gh run` spends the one the Actions endpoints answer from
  let actionsReset: number | null = null
  let sampledAt: number | null = null

  const windowOf = (resetSeconds: number) =>
    windows.find((w) => Math.abs(w.resetAt.getTime() - resetSeconds * 1000) <= GITHUB_SAME_WINDOW_MS)

  function observe(used: number, limit: number, resetSeconds: number): void {
    if (!(used > 0 && limit > 0 && resetSeconds > 0)) return
    const resetAt = new Date(resetSeconds * 1000)
    const known = windowOf(resetSeconds)
    if (known) known.used = Math.max(known.used, used)
    else windows.push({ resetAt, used, limit })
  }

  /** The reset of the core window the answer was counted in; null when it names none. */
  function observeHeaders(headers: Headers): number | null {
    if (headers.get('x-ratelimit-resource') !== 'core') return null
    const of = (name: string) => Number(headers.get(`x-ratelimit-${name}`))
    observe(of('used'), of('limit'), of('reset'))
    return of('reset') || null
  }

  /** Whether an answer was kept under `url` and is gone now. */
  function forget(url: string): boolean {
    const entry = kept.get(url)
    if (!entry) return false
    keptChars -= entry.body.length
    kept.delete(url)
    return true
  }

  /** Kept last, so the first in the map is the one used longest ago. Whether the kept answers changed. */
  function keep(url: string, entry: KeptAnswer): boolean {
    if (entry.body.length > MAX_ENTRY_CHARS) return forget(url)
    forget(url)
    kept.set(url, entry)
    keptChars += entry.body.length
    for (const oldest of kept.keys()) {
      if (keptChars <= MAX_CACHE_CHARS) break
      forget(oldest)
    }
    return true
  }

  /** Takes what factory sessions' `gh` noted since the last pass. The rename first: a line written meanwhile is kept. */
  function drainSpool(): void {
    if (!options.spoolFile) return
    const taken = `${options.spoolFile}.reading`
    let text: string
    try {
      renameSync(options.spoolFile, taken)
      text = readFileSync(taken, 'utf8')
      unlinkSync(taken)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        warn(`github: what gh spent is not read from ${options.spoolFile} (${String(error)})`)
      return
    }
    for (const line of text.split('\n')) {
      const [, at, count, caller] = SPOOL_LINE.exec(line) ?? []
      if (!caller || now() - Number(at) * 1000 > SPOOL_MAX_AGE_MS) continue
      spent.push({ caller, kind: 'counted', count: Number(count), resetSeconds: actionsReset })
    }
  }

  /** Each window with what was spent in it; requests of a window no answer described go with the newest. */
  function handOver(): GithubWindow[] {
    const newest = windows.toSorted((a, b) => b.resetAt.getTime() - a.resetAt.getTime())[0]
    const out = new Map(windows.map((w): [typeof w, GithubWindow] => [w, { ...w, calls: {} }]))
    for (const { caller, kind, count, resetSeconds } of spent) {
      const window = (resetSeconds === null ? undefined : windowOf(resetSeconds)) ?? newest
      const calls = window && out.get(window)?.calls
      if (!calls) continue
      const at = (calls[caller] ??= { counted: 0, free: 0, refused: 0 })
      at[kind] += count
    }
    spent = []
    return [...out.values()]
  }

  /** Writes the kept answers when a 200 added or changed one since the last write. */
  function persist(): void {
    if (!dirty || !options.cacheFile) return
    try {
      writeKept(options.cacheFile, kept)
      dirty = false
    } catch (error) {
      // the cache costs a full pass after a restart; the poll that asked for the write goes on, and the next pass tries again
      warn(`github: the ETag cache is not written to ${options.cacheFile} (${String(error)})`)
    }
  }

  const fetchFor = (caller: GithubCaller): typeof fetch =>
    Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
        const url = input instanceof Request ? input.url : String(input)
        // a job log's redirect leads away from the API and costs no budget
        if (!url.startsWith(`${api}/`)) return inner(input, init)
        const get = (init?.method ?? 'GET') === 'GET'
        const before = get ? kept.get(url) : undefined
        const response = await inner(
          input,
          before
            ? { ...init, headers: { ...(init?.headers as Record<string, string>), 'If-None-Match': before.etag } }
            : init,
        )
        const resetSeconds = observeHeaders(response.headers)
        if (resetSeconds !== null && url.includes('/actions/')) actionsReset = resetSeconds
        const unchanged = before !== undefined && response.status === 304
        const kind = unchanged ? 'free' : rateLimited(response) ? 'refused' : 'counted'
        spent.push({ caller, kind, count: 1, resetSeconds })
        if (unchanged) {
          keep(url, before)
          return new Response(before.body, { status: 200, headers: { 'content-type': before.type } })
        }
        const etag = response.headers.get('etag')
        if (get && response.status === 200 && etag) {
          const body = await response.clone().text()
          if (keep(url, { etag, body, type: response.headers.get('content-type') ?? 'application/json' })) dirty = true
        }
        return response
      },
      { preconnect: inner.preconnect },
    )

  async function readBudget(): Promise<void> {
    if (!options.token) return
    try {
      const response = await inner(`${api}/rate_limit`, {
        headers: githubHeaders(options.token),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      })
      observeHeaders(response.headers)
      const body = Core.safeParse(await response.json())
      if (!body.success) return
      const { used, limit, reset } = body.data.resources.core
      observe(used, limit, reset)
    } catch {
      // the headers of the polls say it too: a budget that cannot be read costs this one reading
    }
  }

  return {
    fetchFor,
    low: () => windows.some((w) => w.resetAt.getTime() > now() && w.limit - w.used < w.limit * FLOOR),
    async sample() {
      persist()
      drainSpool()
      if (sampledAt === null || now() - sampledAt >= SAMPLE_EVERY_MS) {
        sampledAt = now()
        await readBudget()
      } else if (spent.length === 0) return null
      if (windows.length === 0) return null
      const spend: GithubSpend = { windows: handOver() }
      windows = windows.filter((w) => w.resetAt.getTime() > now())
      return spend
    },
  }
}
