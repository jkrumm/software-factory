import { expect, test } from 'bun:test'
import type { ShippedLine } from '@software-factory/contract'
import { daysOf, type ShippedAsk, shippedSearch } from '../src/lib/shipped.ts'

const NOW = Date.parse('2026-03-10T12:00:00Z')
const ask = (more: Partial<ShippedAsk> = {}): ShippedAsk => ({
  window: '24h',
  from: '',
  to: '',
  product: '',
  seenBy: '',
  q: '',
  ...more,
})
const query = (more: Partial<ShippedAsk> = {}) => new URLSearchParams(shippedSearch(ask(more), NOW, ''))

test('with nothing picked the read lists what a person sees, newest first', () => {
  expect([query().get('seenBy'), query().get('order'), query().get('outcome')]).toEqual(['person', 'newest', null])
})

test('a product, a search or a stretch lists every change', () => {
  expect(query({ product: 'App' }).get('seenBy')).toBe('all')
  expect(query({ q: 'mail' }).get('seenBy')).toBe('all')
  expect(query({ from: '2026-03-10T08:00:00Z' }).get('seenBy')).toBe('all')
  expect(query({ seenBy: 'all' }).get('seenBy')).toBe('all')
})

test('the dropped changes are an outcome, with no group and no order', () => {
  const asked = query({ seenBy: 'dropped' })
  expect([asked.get('outcome'), asked.get('seenBy'), asked.get('order')]).toEqual(['dropped', null, null])
})

test('the rows run by day, today and yesterday by name', () => {
  const at = (hours: number) => ({ issue: `issue_${hours}`, at: new Date(NOW - hours * 3_600_000).toISOString() })
  const days = daysOf([at(1), at(24), at(72)] as ShippedLine[], NOW, () => 'Sat, 7 Mar')
  expect(days.map((day) => [day.label, day.lines.length])).toEqual([
    ['Today', 1],
    ['Yesterday', 1],
    ['Sat, 7 Mar', 1],
  ])
})
