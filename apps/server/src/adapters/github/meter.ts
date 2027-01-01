import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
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
  /** where a kept answer that cannot be written is reported; the server's warning line when none is given */
  warn?: (line: string) => void
}

export interface GithubMeter {
  /** The fetch one caller uses: a GET GitHub answered before is conditional (a 304 spends nothing), and every request is counted. */
  fetchFor(caller: GithubCaller): typeof fetch
  /** whether a window still open has less than the floor left */
  low(): boolean
  /**
   * Hands over the windows seen and the requests counted since the last time; null when there are none to hand over. Once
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
  let windows: GithubWindow[] = []
  let calls = new Map<string, GithubCalls>()
  let sampledAt: number | null = null

  function observe(used: number, limit: number, resetSeconds: number): void {
    if (!(used > 0 && limit > 0 && resetSeconds > 0)) return
    const resetAt = new Date(resetSeconds * 1000)
    const known = windows.find((w) => Math.abs(w.resetAt.getTime() - resetAt.getTime()) <= GITHUB_SAME_WINDOW_MS)
    if (known) known.used = Math.max(known.used, used)
    else windows.push({ resetAt, used, limit })
  }

  function observeHeaders(headers: Headers): void {
    if (headers.get('x-ratelimit-resource') !== 'core') return
    const of = (name: string) => Number(headers.get(`x-ratelimit-${name}`))
    observe(of('used'), of('limit'), of('reset'))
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

  function count(caller: GithubCaller, kind: keyof GithubCalls): void {
    const at = calls.get(caller) ?? { counted: 0, free: 0, refused: 0 }
    at[kind]++
    calls.set(caller, at)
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
        observeHeaders(response.headers)
        const unchanged = before !== undefined && response.status === 304
        count(caller, unchanged ? 'free' : rateLimited(response) ? 'refused' : 'counted')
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
      if (sampledAt === null || now() - sampledAt >= SAMPLE_EVERY_MS) {
        sampledAt = now()
        await readBudget()
      } else if (calls.size === 0) return null
      if (windows.length === 0) return null
      const spend: GithubSpend = {
        windows: windows.map((w) => ({ ...w })),
        calls: Object.fromEntries(calls),
      }
      calls = new Map()
      windows = windows.filter((w) => w.resetAt.getTime() > now())
      return spend
    },
  }
}
