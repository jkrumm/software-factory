import { expect, test } from 'bun:test'
import { type HeldEdge, OWNER_WAIT_MS, sweepEdges } from '../../src/domains/planning/edge-need.ts'
import { EDGE_STOP_MIN, type EdgeNeed, notNeededShare, stopsEdges } from '../../src/kernel/edge-need.ts'
import type { IssueId } from '../../src/kernel/ids.ts'

const id = (n: number) => `issue_${n}` as IssueId
const NOW = new Date('2026-11-17T12:00:00Z')
const held = (over: Partial<HeldEdge> = {}): HeldEdge => ({
  issue: id(2),
  after: id(1),
  inferredBy: 'queue: the same files',
  issueState: 'queued',
  blockerState: 'working',
  blockerWait: null,
  blockerSince: new Date('2026-11-17T09:00:00Z'),
  issuePaths: null,
  blockerPaths: null,
  ...over,
})

test('an edge whose Issues both shipped and share no file is taken back, the shared aggregator and lockfiles do not count', () => {
  const removals = sweepEdges(
    [
      held({
        issuePaths: ['a.ts', 'docs/plan.yaml', 'bun.lock'],
        blockerPaths: ['b.ts', 'docs/plan.yaml', 'bun.lock'],
      }),
    ],
    NOW,
  )
  expect(removals).toMatchObject([{ issue: id(2), after: id(1), kind: 'disjoint' }])
  expect(removals[0]?.reason).toContain('disjoint')
})

test('a shared file keeps the edge; an Issue that shipped nothing is no evidence', () => {
  expect(sweepEdges([held({ issuePaths: ['a.ts'], blockerPaths: ['a.ts', 'b.ts'] })], NOW)).toEqual([])
  expect(sweepEdges([held({ issuePaths: ['a.ts'], blockerPaths: null })], NOW)).toEqual([])
  expect(sweepEdges([held({ issuePaths: null, blockerPaths: ['b.ts'] })], NOW)).toEqual([])
})

test('a blocker that waited on the owner past the limit releases the edge; a shorter wait or a machine wait does not', () => {
  const since = (ms: number) => new Date(NOW.getTime() - ms)
  const waiting = (wait: string, ms: number) =>
    held({ blockerState: 'waiting', blockerWait: wait, blockerSince: since(ms) })
  expect(sweepEdges([waiting('decision', OWNER_WAIT_MS + 60_000)], NOW)).toMatchObject([{ kind: 'owner_wait' }])
  expect(sweepEdges([waiting('review', OWNER_WAIT_MS + 60_000)], NOW)).toMatchObject([{ kind: 'owner_wait' }])
  expect(sweepEdges([waiting('errand', OWNER_WAIT_MS + 60_000)], NOW)).toMatchObject([{ kind: 'owner_wait' }])
  expect(sweepEdges([waiting('decision', OWNER_WAIT_MS - 60_000)], NOW)).toEqual([])
  expect(sweepEdges([waiting('timer', OWNER_WAIT_MS * 4)], NOW)).toEqual([])
  expect(sweepEdges([waiting('wall', OWNER_WAIT_MS * 4)], NOW)).toEqual([])
  expect(sweepEdges([waiting('decision', 3_600_000)], NOW, { ownerWaitMs: 1_800_000 })).toMatchObject([
    { kind: 'owner_wait' },
  ])
})

test('only an edge somebody inferred and only a queued Issue is swept', () => {
  const old = {
    blockerState: 'waiting',
    blockerWait: 'decision',
    blockerSince: new Date(NOW.getTime() - 99 * 3_600_000),
  }
  expect(sweepEdges([held({ ...old, inferredBy: '' })], NOW)).toEqual([])
  expect(sweepEdges([held({ ...old, issueState: 'working' })], NOW)).toEqual([])
})

const need = (over: Partial<EdgeNeed> = {}): EdgeNeed => ({
  source: 'triage',
  added: 20,
  needed: 2,
  notNeeded: 10,
  unknown: 8,
  removed: 0,
  ...over,
})

test('the share counts only measured edges; no measured edge has no share', () => {
  expect(notNeededShare(need())).toBeCloseTo(10 / 12)
  expect(notNeededShare(need({ needed: 0, notNeeded: 0 }))).toBeNull()
})

test('a source is stopped only when enough edges were measured and most were not needed', () => {
  expect(stopsEdges(need())).toBe(true)
  expect(stopsEdges(need({ notNeeded: EDGE_STOP_MIN - 3, needed: 2 }))).toBe(false)
  expect(stopsEdges(need({ notNeeded: 6, needed: 6 }))).toBe(false)
  expect(stopsEdges(need({ notNeeded: 7, needed: 5 }))).toBe(false)
  expect(stopsEdges(need({ notNeeded: 8, needed: 4 }))).toBe(true)
  expect(stopsEdges(undefined)).toBe(false)
})
