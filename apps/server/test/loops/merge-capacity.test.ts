import { describe, expect, test } from 'bun:test'
import { type MergeFigures, mergeCapacityOf } from '../../src/kernel/merge-capacity.ts'

describe('what the repo can merge', () => {
  const figures = (over: Partial<MergeFigures>): MergeFigures => ({
    days: 1,
    windows: 20,
    merges: 18,
    heldMinutes: 300,
    holdMedianMinutes: 16,
    waitMedianMinutes: 0,
    waitP90Minutes: 4,
    ciQueueMedianMinutes: 3,
    ciRunMedianMinutes: 16,
    ...over,
  })

  test('the merges a day are read against what the median hold allows', () => {
    const c = mergeCapacityOf(figures({}))
    expect(c).toMatchObject({
      mergesPerDay: 18,
      allowedPerDay: 75,
      perMergeMinutes: 19,
      busyShare: 0.21,
      saturated: false,
    })
    // CI outside the window: a 3 min hold with a 16 min CI run is still 16 minutes a merge
    expect(mergeCapacityOf(figures({ holdMedianMinutes: 3, ciQueueMedianMinutes: 0 }))).toMatchObject({
      perMergeMinutes: 16,
      allowedPerDay: 90,
    })
    expect(mergeCapacityOf(figures({ windows: 0, merges: 0 }))).toBeNull()
  })

  test('a window held half the day, or a tenth of calls waiting half an hour, is saturated', () => {
    expect(mergeCapacityOf(figures({ heldMinutes: 720 }))?.saturated).toBe(true)
    expect(mergeCapacityOf(figures({ waitP90Minutes: 31 }))?.saturated).toBe(true)
    expect(mergeCapacityOf(figures({ heldMinutes: 719, waitP90Minutes: 29 }))?.saturated).toBe(false)
  })
})
