import { expect, test } from 'bun:test'
import {
  applyHolds,
  cooldownEnd,
  groupOf,
  isCooling,
  planLines,
  planUpgrades,
  type UpgradeRow,
} from '../../src/domains/hygiene/upgrades.ts'

const now = new Date('2026-11-17T12:00:00Z')
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000)
const row = (name: string, size: UpgradeRow['size'], age?: number): UpgradeRow => ({
  name,
  current: '1.0.0',
  latest: size === 'major' ? '2.0.0' : '1.1.0',
  size,
  ...(age === undefined ? {} : { releasedAt: daysAgo(age) }),
})

test('groups: a scope, a name stem, never @types or a bare owner/repo', () => {
  expect(groupOf('@mantine/core')).toBe('@mantine')
  expect(groupOf('eslint-plugin-react')).toBe('eslint')
  expect(groupOf('@types/node')).toBe('@types/node')
  expect(groupOf('actions/checkout')).toBe('actions/checkout')
  expect(groupOf('hono')).toBe('hono')
})

test('cooldown: 7 days, 14 for a major; the day it opens is the release plus the cooldown', () => {
  expect(cooldownEnd(row('a', 'minor', 3))?.toISOString()).toBe('2026-11-21T12:00:00.000Z')
  expect(cooldownEnd(row('a', 'major', 3))?.toISOString()).toBe('2026-11-28T12:00:00.000Z')
  expect(cooldownEnd(row('a', 'minor'))).toBeUndefined()
})

test('a version of exactly the cooldown is old enough; a younger one is held and in no batch', () => {
  const plan = planUpgrades([row('old', 'minor', 7), row('new', 'minor', 6), row('major-new', 'major', 13)], now)
  expect(plan.held.map((h) => h.row.name)).toEqual(['major-new', 'new'])
  expect(plan.batches.flatMap((b) => b.rows.map((r) => r.name))).toEqual(['old'])
})

test("the known release date decides what is held; without one the package manager's mark does", () => {
  const old = { ...row('old', 'patch', 30), heldBack: true }
  const undated = { ...row('undated', 'patch'), heldBack: true }
  expect(isCooling(old, now)).toBe(false)
  const plan = planUpgrades([old, undated], now)
  expect(plan.batches.flatMap((batch) => batch.rows.map((item) => item.name))).toEqual(['old'])
  expect(plan.held).toEqual([{ row: undated }])
  const lines = planLines(plan, now)
  expect(lines).toContain('  undated 1.0.0 -> 1.1.0 (patch): held back by the package manager, release date unknown')
})

test('batches: the rest first, then groups, then each major alone; a group of majors is one batch', () => {
  const plan = planUpgrades(
    [
      row('zeta', 'patch'),
      row('hono', 'minor'),
      row('vite', 'minor'),
      row('vite-plugin-x', 'patch'),
      row('left-pad', 'major'),
      row('@a/one', 'major'),
      row('@a/two', 'major'),
    ],
    now,
  )
  expect(plan.batches.map((b) => [b.kind, b.label, b.rows.map((r) => r.name)])).toEqual([
    ['rest', 'patches and minors', ['hono', 'zeta']],
    ['together', 'vite', ['vite', 'vite-plugin-x']],
    ['major', '@a, majors that move together', ['@a/one', '@a/two']],
    ['major', 'left-pad', ['left-pad']],
  ])
})

test('a long plan is cut at 40 packages and says so; an all-held plan says there is no batch', () => {
  const many = Array.from({ length: 70 }, (_, i) => row(`p${String(i).padStart(2, '0')}`, 'minor'))
  const lines = planLines(planUpgrades(many, now), now)
  expect(lines.filter((l) => l.startsWith('  p')).length).toBe(40)
  expect(lines.at(-1)).toContain('and 30 more')
  expect(planLines(planUpgrades([row('x', 'minor', 1)], now), now).join('\n')).toContain('none, every outdated version')
})

test('a long plan cuts batch rows, never the held ones', () => {
  const many = Array.from({ length: 50 }, (_, i) => row(`p${String(i).padStart(2, '0')}`, 'minor'))
  const lines = planLines(planUpgrades([...many, row('young', 'minor', 1)], now), now)
  expect(lines.filter((l) => l.includes('young'))).toHaveLength(1)
  expect(lines.at(-1)).toContain('and 11 more')
})

test('past the cap no empty batch header is printed', () => {
  const majors = Array.from({ length: 50 }, (_, i) => row(`m${String(i).padStart(2, '0')}`, 'major'))
  const lines = planLines(planUpgrades(majors, now), now)
  expect(lines.filter((l) => l.startsWith('Batch '))).toHaveLength(40)
  expect(lines.at(-1)).toContain('and 10 more')
})

test('pinners that pin each other move together; a pin down a chain holds while its head waits', () => {
  const pin = (by: string) => [{ by, byVersion: '1.0.0', version: '1.0.0' }]
  const mutual = [
    { ...row('a', 'minor', 30), pins: pin('b') },
    { ...row('b', 'minor', 30), pins: pin('a') },
  ]
  expect(applyHolds(mutual, [], now).map((r) => r.hold)).toEqual([undefined, undefined])
  const chain = [
    { ...row('a', 'minor', 30), pins: pin('b') },
    { ...row('b', 'minor', 30), pins: pin('c') },
    row('c', 'minor', 2),
  ]
  const held = applyHolds(chain, [], now)
  expect(held.map((r) => r.hold !== undefined)).toEqual([true, true, false])
  const lines = planLines(planUpgrades(held, now), now)
  expect(lines).toContain('  a 1.0.0 -> 1.1.0 (minor): b 1.0.0 pins it exactly at 1.0.0')
})
