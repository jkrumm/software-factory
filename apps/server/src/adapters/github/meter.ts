import * as z from 'zod'
import { GITHUB_SAME_WINDOW_MS } from '@software-factory/contract'
import type { GithubCalls, GithubSpend, GithubWindow } from '../../domains/improve/ports.ts'
import { githubHeaders, rateLimited } from './checks.ts'

/** Under this share of the hour's core budget the factory's own polls wait for the reset, so a lead's land is not refused. */
const FLOOR = 0.15
/** How often `rate_limit` is read; what was counted is handed over at every pass, so a restart costs a minute of counts. */
export const SAMPLE_EVERY_MS = 5 * 60_000
/** A larger answer is not kept: it is a busy repo's run list, which changes between two reads. */
const MAX_ENTRY_CHARS = 512 * 1024
const MAX_CACHE_CHARS = 32 * 1024 * 1024
const HTTP_TIMEOUT_MS = 15_000

/** Who in the server asks GitHub. */
export type GithubCaller = 'intake' | 'ci' | 'ci-ledger' | 'ci-live' | 'ci-times' | 'branches'

const Core = z.looseObject({
  resources: z.looseObject({
    core: z.looseObject({ limit: z.number(), used: z.number(), reset: z.number() }),
  }),
})

export interface GithubMeterOptions {
  /** the API base; only requests under it are counted and kept */
  apiUrl: string
  /** `FACTORY_GITHUB_TOKEN`; without it the budget is not read */
  token: string | null
  fetch?: typeof fetch
  now?: () => number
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
  const kept = new Map<string, { etag: string; body: string; type: string }>()
  let keptChars = 0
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

  function forget(url: string): void {
    const entry = kept.get(url)
    if (!entry) return
    keptChars -= entry.body.length
    kept.delete(url)
  }

  /** Kept last, so the first in the map is the one used longest ago. */
  function keep(url: string, entry: { etag: string; body: string; type: string }): void {
    forget(url)
    if (entry.body.length > MAX_ENTRY_CHARS) return
    kept.set(url, entry)
    keptChars += entry.body.length
    for (const oldest of kept.keys()) {
      if (keptChars <= MAX_CACHE_CHARS) break
      forget(oldest)
    }
  }

  function count(caller: GithubCaller, kind: keyof GithubCalls): void {
    const at = calls.get(caller) ?? { counted: 0, free: 0, refused: 0 }
    at[kind]++
    calls.set(caller, at)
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
          keep(url, { etag, body, type: response.headers.get('content-type') ?? 'application/json' })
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
