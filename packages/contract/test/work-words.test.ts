import { describe, expect, test } from 'bun:test'
import {
  addIssue,
  emptyWorkCounts,
  openOfCounts,
  REASON_WORDS,
  standingOf,
  trendSeriesOfState,
  sumWorkCounts,
  workCountsOf,
  WORK_TREND_STATES,
  workTrendOfState,
} from '../src/work-words.ts'
import { STORED_QUEUE_KINDS } from '../src/capacity.ts'
import { type ReasonKind, REASONS, reasonOf } from '../src/reasons.ts'
import { type WorkInput } from '../src/work-words.ts'

/** The stored facts that put an Issue under one row of the reason table. */
function inputOfKind(kind: ReasonKind): WorkInput {
  if (kind === 'settling' || kind === 'working' || kind === 'watching') return { state: kind }
  if (kind === 'none') return { state: 'queued' }
  if ((STORED_QUEUE_KINDS as readonly string[]).includes(kind)) return { state: 'queued', queueKind: kind }
  return { state: 'waiting', waitReason: kind }
}

describe('reasonOf', () => {
  const standing = (input: WorkInput) => {
    const row = reasonOf(input)
    return row && { count: row.count, reason: row.word }
  }

  test('a started Issue is In work, a shipped one is Checking, an unstarted one is Not started', () => {
    expect(standing({ state: 'working' })).toEqual({ count: 'inWork', reason: 'running' })
    expect(standing({ state: 'watching' })).toEqual({ count: 'checking', reason: 'the watch' })
    expect(standing({ state: 'waiting', waitReason: 'timer' })).toEqual({ count: 'inWork', reason: 'waits for a date' })
    expect(standing({ state: 'waiting', waitReason: 'dependency' })).toEqual({
      count: 'inWork',
      reason: 'waits for a change',
    })
    expect(standing({ state: 'waiting', waitReason: 'external' })).toEqual({ count: 'inWork', reason: 'on a reviewer' })
    for (const reason of ['wall', 'unreported', 'blocked', 'lead_gone', 'regressed']) {
      expect(standing({ state: 'waiting', waitReason: reason })).toEqual({ count: 'inWork', reason: 'stalled' })
    }
  })

  test('every owner wait is on you, his own pause never', () => {
    for (const reason of ['decision', 'review', 'errand'])
      expect(standing({ state: 'waiting', waitReason: reason })?.reason).toBe('waits for you')
    expect(standing({ state: 'waiting', waitReason: 'paused' })?.reason).toBe('paused by you')
  })

  test('settling and a queued Issue are Not started, with the reason that keeps them', () => {
    expect(standing({ state: 'settling' })).toEqual({ count: 'notStarted', reason: 'being filed' })
    expect(standing({ state: 'queued' })).toEqual({ count: 'notStarted', reason: 'next in line' })
    expect(standing({ state: 'queued', queueKind: 'chain' })?.reason).toBe('waits for a change')
    expect(standing({ state: 'queued', queueKind: 'line' })?.reason).toBe('a stopped line')
    expect(standing({ state: 'queued', queueKind: 'drain' })?.reason).toBe('paused by you')
    expect(standing({ state: 'queued', queueKind: 'spec' })?.reason).toBe('waits for you')
    const host = {
      memory: 'host memory',
      disk: 'free disk',
      load: 'host load',
      aim: 'the pace of starts',
      boot: 'the boot grace',
    }
    for (const [kind, word] of Object.entries(host))
      expect(standing({ state: 'queued', queueKind: kind })?.reason).toBe(word)
    expect(standing({ state: 'queued', queueKind: 'tests' })?.reason).toBe('its test place is taken')
    expect(standing({ state: 'queued', queueKind: 'lane' })?.reason).toBe("a lane's cap")
    for (const kind of ['window', 'cap'])
      expect(standing({ state: 'queued', queueKind: kind })?.reason).toBe('subscriptions')
  })

  test('a kind with no row is an error, never a word', () => {
    expect(() => reasonOf({ state: 'queued', queueKind: 'brand_new' })).toThrow('brand_new')
    expect(() => reasonOf({ state: 'waiting', waitReason: 'brand_new' })).toThrow('brand_new')
    expect(() => reasonOf({ state: 'waiting', waitReason: null })).toThrow()
  })

  test('every queue reason lands in Not started, and a closed Issue in none', () => {
    for (const kind of STORED_QUEUE_KINDS)
      expect(reasonOf({ state: 'queued', queueKind: kind })?.count).toBe('notStarted')
    expect(reasonOf({ state: 'closed' })).toBeNull()
  })
})

describe('the counts', () => {
  const issues = [
    { state: 'working' },
    { state: 'working' },
    { state: 'watching' },
    { state: 'waiting', waitReason: 'timer' },
    { state: 'waiting', waitReason: 'review' },
    { state: 'queued', queueKind: 'memory' },
    { state: 'queued', queueKind: 'line' },
    { state: 'queued' },
    { state: 'settling' },
    { state: 'closed' },
  ]

  test('the three counts and the running share', () => {
    expect(workCountsOf(issues)).toMatchObject({ notStarted: 4, inWork: 4, running: 2, checking: 1 })
  })

  test('three counts add up to the open Issues, and the reasons to Not started plus In work', () => {
    const counts = workCountsOf(issues)
    expect(counts).toMatchObject({ notStarted: 4, inWork: 4, checking: 1 })
    expect(openOfCounts(counts)).toBe(9)
    expect(Object.values(counts.reasons).reduce((a, b) => a + b, 0)).toBe(counts.notStarted + counts.inWork)
    expect(counts.reasons).toMatchObject({
      running: 2,
      'waits for a date': 1,
      'waits for you': 1,
      'host memory': 1,
      'a stopped line': 1,
    })
  })

  test('every row of the reason table lands under its word and its count', () => {
    for (const [kind, row] of Object.entries(REASONS) as [ReasonKind, (typeof REASONS)[ReasonKind]][]) {
      const counts = emptyWorkCounts()
      addIssue(counts, inputOfKind(kind))
      expect(standingOf(inputOfKind(kind))).toEqual({ count: row.count, reason: row.word })
      expect(counts[row.count]).toBe(1)
      expect(openOfCounts(counts)).toBe(1)
      if (row.count === 'checking') expect(Object.values(counts.reasons).reduce((a, b) => a + b, 0)).toBe(0)
      else expect(counts.reasons[row.word]).toBe(1)
    }
    expect(Object.keys(emptyWorkCounts().reasons)).toEqual([...REASON_WORDS])
    expect(REASON_WORDS).not.toContain('the watch')
    expect(standingOf({ state: 'closed' })).toBeNull()
  })

  test('two counts add up', () => {
    const sum = sumWorkCounts(workCountsOf(issues), workCountsOf(issues))
    expect(openOfCounts(sum)).toBe(18)
    expect(sum.running).toBe(4)
    expect(sum).toMatchObject({ notStarted: 8, inWork: 8, checking: 2 })
    expect(sum.reasons['host memory']).toBe(2)
  })

  test('the trend counts each stored state in one series, settling with queued', () => {
    expect(workTrendOfState('working')).toBe('running')
    expect(workTrendOfState('settling')).toBe('notStarted')
    expect(workTrendOfState('queued')).toBe('notStarted')
    expect(workTrendOfState('watching')).toBe('checking')
    expect(workTrendOfState('closed')).toBeNull()
    // In work is a series of its own over working and waiting
    expect(trendSeriesOfState('working')).toEqual(['running', 'inWork', 'withLead'])
    expect(trendSeriesOfState('waiting')).toEqual(['inWork', 'waiting'])
    expect(trendSeriesOfState('queued')).toEqual(['notStarted'])
    expect(trendSeriesOfState('closed')).toEqual([])
    expect(Object.values(WORK_TREND_STATES).flat().sort()).toEqual(['queued', 'settling', 'watching', 'working'])
  })
})
