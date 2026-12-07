import { expect, test } from 'bun:test'
import { type DoneLine, emptyUpkeep } from '@software-factory/contract'
import {
  DONE_SHOWN,
  doneGroups,
  groupCount,
  moreWords,
  totalWords,
  upkeepLine,
  windowLabel,
  windowStart,
} from '../src/lib/done-page.ts'

const line = (n: number, product: string): DoneLine => ({
  product,
  project: product,
  row: `row-${n}`,
  title: `Title ${n}`,
  issue: `issue_${n}`,
  at: new Date(Date.UTC(2026, 11, 6, 8, n)).toISOString(),
})

test('groups the completions by product in name order, newest first', () => {
  const { groups, more } = doneGroups([line(1, 'orion'), line(2, 'argo'), line(3, 'orion')])
  expect(groups.map((group) => [group.product, group.total, group.lines.map((l) => l.row)])).toEqual([
    ['argo', 1, ['row-2']],
    ['orion', 2, ['row-3', 'row-1']],
  ])
  expect(more).toBe(0)
})

test('shares the eight rows between the products, so a busy one never crowds another out', () => {
  const busy = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((n) => line(n, 'orion'))
  const { groups, more } = doneGroups([line(1, 'argo'), line(2, 'argo'), ...busy])
  expect(groups.flatMap((group) => group.lines)).toHaveLength(DONE_SHOWN)
  expect(more).toBe(4)
  expect(groups.map((group) => [group.product, group.lines.length])).toEqual([
    ['argo', 2],
    ['orion', 6],
  ])
  expect(groups.map(groupCount)).toEqual(['2', '6 of 10'])
  expect(groups[1]?.lines[0]?.row).toBe('row-14')
  expect(moreWords(more)).toBe('4 more in Work')
})

test('the upkeep line names the classes that are not zero, the largest first', () => {
  const byClass = { ...emptyUpkeep(), you: 4, alerts: 6, hygiene: 38 }
  expect(upkeepLine({ count: 48, byClass })).toBe('Upkeep 48: hygiene findings 38, alerts 6, filed by you 4')
  expect(upkeepLine({ count: 0, byClass: emptyUpkeep() })).toBe('No upkeep shipped')
  expect(totalWords({ shipped: 42, dropped: 3, failed: 1 })).toEqual(['42 shipped', '3 dropped', '1 failed'])
})

test('the window label states the fixed start', () => {
  const from = new Date(2026, 11, 6, 7, 0).toISOString()
  expect(windowLabel(undefined, 0)).toBe('Done since 07:00 yesterday')
  expect(windowLabel(from, new Date(2026, 11, 7, 1, 0).getTime())).toBe('Done since 07:00 yesterday')
  expect(windowLabel(from, new Date(2026, 11, 6, 9, 0).getTime())).toBe('Done since 07:00 today')
  expect(windowLabel(from, new Date(2026, 11, 9, 9, 0).getTime())).toBe('Done since 07:00 on Sun')
  expect(windowStart(from)).toStartWith('From Sun')
  expect(windowStart(from)).toContain('07:00')
})
