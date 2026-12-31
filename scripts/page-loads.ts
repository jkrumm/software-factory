#!/usr/bin/env bun
/**
 * Loads the Console's ten main pages as a browser does (each page's reads at once) and says how long they waited.
 * A load fails when every read of it took over the limit: the whole server stood still, not one heavy read. The server's
 * route p95 covers five minutes, so it is read at every load and the worst one of the run is judged.
 *
 *   bun scripts/page-loads.ts [--loads 50] [--minutes 60] [--url http://127.0.0.1:<console port>] [--chat <n>]
 */
import { setTimeout as sleep } from 'node:timers/promises'

const flag = (name: string, fallback: string): string => {
  const at = process.argv.indexOf(`--${name}`)
  return at === -1 ? fallback : (process.argv[at + 1] ?? fallback)
}

const loads = Number(flag('loads', '50'))
const minutes = Number(flag('minutes', '60'))
const base = flag('url', 'http://127.0.0.1:7795')
const chat = flag('chat', '')
const LIMIT_MS = 500
const P95_LIMIT_MS = 150

/** A path ending in `|poll` is asked as the Console's polls ask it. */
const SHELL = ['needs|poll', 'yours|poll', 'now?window=24h', 'at-work', 'limits?hours=26', 'accounts', 'threads|poll']
const PAGES: Record<string, string[]> = {
  overview: ['places', 'changes?days=2', 'look-at', 'settled|poll', 'plan-roadmap|poll', 'faults|poll', 'limit'],
  yours: ['settled|poll', 'marks?state=deferred'],
  work: ['flow|poll', 'chain'],
  flow: ['flow-map'],
  results: ['shipped'],
  limits: ['bottleneck', 'ci-products'],
  subscriptions: ['kpis?days=7', 'week-spend?weeks=4|poll'],
  chats: ['threads/tiers', 'threads?ended=365|poll'],
  documents: ['artifacts?limit=500', 'artifact-collections'],
  products: ['pulse|poll', 'projects|poll', 'machines'],
}
if (chat) PAGES.chat = [`threads/${chat}`, `sessions/thread-${chat}/story`, `artifacts?thread=${chat}`, 'threads/tiers']

interface Read {
  path: string
  ms: number
  status: number
}

/** One answer, read to its end. Undefined for any failure on the way (a restart cuts a body): it never ends the run. */
const ask = async (path: string, headers: Record<string, string> = {}) => {
  try {
    const answer = await fetch(`${base}${path}`, { headers })
    return { status: answer.status, body: await answer.text() }
  } catch {
    return undefined
  }
}

const read = async (spec: string): Promise<Read> => {
  const [path = '', poll] = spec.split('|')
  const began = performance.now()
  const answer = await ask(`/v1/${path}`, poll ? { 'x-factory-poll': '1' } : {})
  return { path, ms: Math.round(performance.now() - began), status: answer?.status ?? 0 }
}

/** `/health`'s route p95: undefined when it cannot be read, null while it has no samples. */
const routeP95 = async (): Promise<number | null | undefined> => {
  const answer = await ask('/health')
  if (!answer) return undefined
  try {
    return (JSON.parse(answer.body) as { heartbeat: { routeP95Ms?: number | null } }).heartbeat.routeP95Ms
  } catch {
    return undefined
  }
}

const names = Object.keys(PAGES)
const gap = (minutes * 60_000) / loads
let stalled = 0
let failed = 0
const fastest: number[] = []
const p95s: number[] = []
let p95Unread = 0
for (let at = 0; at < loads; at += 1) {
  const began = Date.now()
  const page = names[at % names.length] as string
  const reads = await Promise.all([...SHELL, ...(PAGES[page] ?? [])].map(read))
  const sorted = reads.toSorted((a, b) => a.ms - b.ms)
  const min = sorted[0] as Read
  const slowest = sorted.at(-1) as Read
  const bad = reads.filter((one) => one.status === 0 || one.status >= 400)
  failed += bad.length
  if (min.ms > LIMIT_MS) stalled += 1
  fastest.push(min.ms)
  const p95 = await routeP95()
  if (p95 === undefined) p95Unread += 1
  else if (p95 !== null) p95s.push(p95)
  console.log(
    `${new Date(began).toISOString()} ${page} fastest ${min.ms} ms (${min.path}) slowest ${slowest.ms} ms (${slowest.path})${bad.length > 0 ? ` failed ${bad.map((one) => `${one.path}:${one.status}`).join(' ')}` : ''}`,
  )
  const rest = gap - (Date.now() - began)
  if (at < loads - 1 && rest > 0) await sleep(rest)
}
const worstP95 = p95s.length > 0 ? Math.max(...p95s) : null
console.log(
  `${loads} loads: ${stalled} with every read over ${LIMIT_MS} ms, ${failed} failed reads, worst fastest read ${Math.max(...fastest)} ms, worst route p95 ${worstP95 ?? 'unknown'} ms over ${p95s.length} readings (${p95Unread} unreadable)`,
)
// a load whose /health could not be read is a load not judged, never one that passed
const slowRoutes = worstP95 === null || worstP95 >= P95_LIMIT_MS || p95Unread > 0
process.exit(stalled > 0 || failed > 0 || slowRoutes ? 1 : 0)
