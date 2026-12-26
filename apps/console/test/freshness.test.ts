// scans: apps/console/src/
import { describe, expect, test } from 'bun:test'
import {
  pollInterval,
  refreshingRead,
  STALE_GRACE_MS,
  staleReads,
  UPDATE_STUCK_MS,
  updatePhase,
} from '../src/lib/freshness.ts'

const NOW = 1_800_000_000_000

describe('poll interval', () => {
  test('a number is the interval, a function cadence is asked with the query, anything else does not poll', () => {
    const query = { state: { status: 'success' } }
    expect(pollInterval(15_000, query)).toBe(15_000)
    expect(pollInterval((q: typeof query) => (q === query ? 60_000 : 1), query)).toBe(60_000)
    expect(pollInterval(() => false, query)).toBeNull()
    expect(pollInterval(false, query)).toBeNull()
    expect(pollInterval(undefined, query)).toBeNull()
    expect(pollInterval(0, query)).toBeNull()
  })
})

describe('stale reads', () => {
  test('a read is stale only past its poll interval and the grace', () => {
    const read = (ageMs: number) => ({ key: ['needs'], updatedAt: NOW - ageMs, intervalMs: 15_000, refreshing: false })
    expect(staleReads([read(15_000 + STALE_GRACE_MS)], NOW)).toEqual([])
    expect(staleReads([read(15_000 + STALE_GRACE_MS + 1)], NOW)).toHaveLength(1)
  })

  test('a returning screen stays quiet during a refresh, but a failed refresh remains stale', () => {
    const state = { fetchStatus: 'fetching', status: 'success', fetchFailureCount: 0 } as const
    const read = { key: ['machine'], updatedAt: NOW - 120_000, intervalMs: 15_000, refreshing: refreshingRead(state) }
    expect(staleReads([read], NOW)).toEqual([])
    expect(staleReads([{ ...read, refreshing: refreshingRead({ ...state, fetchFailureCount: 1 }) }], NOW)).toEqual([
      { label: 'Host load', ageMs: 120_000 },
    ])
    expect(refreshingRead({ ...state, status: 'error' })).toBe(false)
    expect(refreshingRead({ ...state, fetchStatus: 'paused' })).toBe(false)
    expect(refreshingRead({ ...state, fetchStatus: 'idle' })).toBe(false)
    expect(staleReads([{ ...read, updatedAt: NOW, refreshing: false }], NOW)).toEqual([])
  })

  test('the open cards Needs you reads are named as that screen, whichever of its two reads is older', () => {
    const named = (needsAge: number, cardsAge: number) =>
      staleReads(
        [
          { key: ['needs'], updatedAt: NOW - needsAge, intervalMs: 60_000, refreshing: false },
          { key: ['issue-cards', 'open'], updatedAt: NOW - cardsAge, intervalMs: 60_000, refreshing: false },
        ],
        NOW,
      )
    expect(named(120_000, 121_000)).toEqual([{ label: 'Needs you', ageMs: 121_000 }])
    expect(named(121_000, 120_000)).toEqual([{ label: 'Needs you', ageMs: 121_000 }])
  })

  test('the kept marks Needs you reads are named as that screen, a project marks tab as Marks', () => {
    const read = (key: readonly unknown[], ageMs: number) => ({
      key,
      updatedAt: NOW - ageMs,
      intervalMs: 60_000,
      refreshing: false,
    })
    expect(staleReads([read(['needs'], 120_000), read(['marks', '', 'deferred'], 121_000)], NOW)).toEqual([
      { label: 'Needs you', ageMs: 121_000 },
    ])
    expect(staleReads([read(['marks', '', 'deferred'], 120_000), read(['needs'], 121_000)], NOW)).toEqual([
      { label: 'Needs you', ageMs: 121_000 },
    ])
    expect(staleReads([read(['marks', 'software-factory', 'all'], 120_000)], NOW)).toEqual([
      { label: 'Marks', ageMs: 120_000 },
    ])
  })

  test('a read that never landed is not stale, and the oldest comes first, one line for each name', () => {
    const reads = [
      { key: ['needs'], updatedAt: 0, intervalMs: 15_000, refreshing: false },
      { key: ['machine'], updatedAt: NOW - 120_000, intervalMs: 15_000, refreshing: false },
      { key: ['flow'], updatedAt: NOW - 300_000, intervalMs: 60_000, refreshing: false },
      { key: ['project-page', 'a'], updatedAt: NOW - 200_000, intervalMs: 60_000, refreshing: false },
      { key: ['project-page', 'b'], updatedAt: NOW - 100_000, intervalMs: 60_000, refreshing: false },
    ]
    const stale = staleReads(reads, NOW)
    expect(stale.map((read) => read.label)).toEqual(['Pulse', 'Project', 'Host load'])
  })
})

describe('the names in the stale notice', () => {
  // every declared read, polled or not: a read that starts to poll is named already
  test('every query root in src has a name, never its raw key', async () => {
    const src = new URL('../src/', import.meta.url).pathname
    const roots = new Set<string>()
    for (const path of new Bun.Glob('**/*.{ts,tsx}').scanSync(src)) {
      const text = await Bun.file(`${src}${path}`).text()
      const declared = text.match(/queryOptions\(\{/g)?.length ?? 0
      const read = text.match(/queryOptions\(\{\s*queryKey: \['/g)?.length ?? 0
      // a root this cannot read would slip through unnamed
      expect({ path, read }).toEqual({ path, read: declared })
      for (const match of text.matchAll(/queryKey: \['([^']+)'/g)) roots.add(String(match[1]))
    }
    expect(roots.size).toBeGreaterThan(20)
    const unnamed = [...roots].filter(
      (root) => staleReads([{ key: [root], updatedAt: 1, intervalMs: 1, refreshing: false }], NOW)[0]?.label === root,
    )
    expect(unnamed).toEqual([])
  })
})

describe('the update phase', () => {
  test('current without a waiting build, updating at first, stuck after two minutes', () => {
    expect(updatePhase(null, NOW)).toBe('current')
    expect(updatePhase(NOW - 1_000, NOW)).toBe('updating')
    expect(updatePhase(NOW - UPDATE_STUCK_MS, NOW)).toBe('stuck')
  })
})
