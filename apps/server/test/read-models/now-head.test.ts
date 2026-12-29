import { expect, test } from 'bun:test'
import type { NowDate, NowLimit } from '@software-factory/contract'
import { type HeadFacts, headOf } from '../../src/read/now-head.ts'

const NOW = new Date('2026-12-26T08:30:00Z')
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)
const ahead = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString()

const limit = (patch: Partial<NowLimit> = {}): NowLimit => ({
  kind: 'merge',
  words: 'the merge line of Basalt UI',
  project: 'basalt-ui',
  since: ago(60).toISOString(),
  proof: [
    { words: 'lands in line', value: 4, unit: 'lands' },
    { words: 'the oldest has waited', value: 15, unit: 'min' },
  ],
  second: null,
  readAt: ago(1).toISOString(),
  ...patch,
})

const facts = (patch: Partial<HeadFacts> = {}): HeadFacts => ({
  now: NOW,
  zone: 'UTC',
  away: null,
  broken: [],
  stuck: [],
  limit: limit(),
  dates: [],
  ...patch,
})

const night = (patch: Partial<NonNullable<HeadFacts['away']>> = {}): NonNullable<HeadFacts['away']> => ({
  since: ago(9 * 60 + 20),
  shipped: 216,
  open: [],
  repaired: 0,
  plansDone: null,
  ...patch,
})

const reset: NowDate = {
  at: ahead(29),
  kind: 'reset_offer',
  words: 'your free reset ends',
  needsHim: true,
  target: 'https://claude.ai/settings/usage',
}

test('after a night: what came out, since when, and the clock that needs him', () => {
  expect(headOf(facts({ away: night(), dates: [reset] }))).toEqual({
    kind: 'away',
    title: '216 shipped, nothing is broken',
    line: 'since 23:10',
    under: {
      words: 'Your free reset ends in 29 minutes.',
      needsHim: true,
      action: { words: 'Open claude.ai', target: 'https://claude.ai/settings/usage' },
    },
  })
})

test('two hours less a minute is no absence, and no visit stored is none either', () => {
  expect(headOf(facts({ away: night({ since: ago(119) }) })).kind).toBe('limit')
  expect(headOf(facts({ away: night({ since: ago(120) }) })).kind).toBe('away')
  expect(headOf(facts({ away: null })).kind).toBe('limit')
})

test('what broke is named, and what broke and was repaired in the night is said', () => {
  const title = (patch: Parameters<typeof night>[0]) => headOf(facts({ away: night(patch) })).title
  expect(title({ open: ['Argo'] })).toBe('216 shipped, one is broken: Argo')
  expect(title({ open: [null] })).toBe('216 shipped, one is broken')
  expect(title({ open: [null, 'Argo', 'Iris'] })).toBe('216 shipped, 3 are broken: Argo and 2 more')
  expect(title({ open: ['Tailscale', 'Argo'] })).toBe('216 shipped, two are broken: Tailscale and Argo')
  expect(title({ open: ['Argo', 'Argo'] })).toBe('216 shipped, two are broken: Argo')
  expect(title({ open: [null, 'Argo'] })).toBe('216 shipped, two are broken: Argo and 1 more')
  // the faults were not read: nothing is said about what is broken
  expect(title({ open: null })).toBe('216 shipped')
  expect(title({ repaired: 1 })).toBe('216 shipped, one broke and is repaired')
  expect(title({ repaired: 2 })).toBe('216 shipped, two broke and are repaired')
})

test('without a clock that needs him the limit stands under it, and one that ended a minute ago is gone', () => {
  const ended = { ...reset, at: ago(1).toISOString() }
  const quiet = { ...reset, needsHim: false }
  for (const dates of [[ended], [quiet], []])
    expect(headOf(facts({ away: night(), dates })).under).toEqual({
      words: 'Limited by the merge line of Basalt UI',
      needsHim: false,
      action: null,
    })
})

test('a limit says what it means; what the factory does about it stands in a line of its own', () => {
  expect(headOf(facts())).toEqual({
    kind: 'limit',
    title: 'Limited by the merge line of Basalt UI',
    line: '4 changes stand in line to merge, the oldest for 15 minutes.',
    under: null,
  })
  const paced = limit({
    kind: 'ramp',
    words: 'the pace of starts',
    proof: [{ words: 'Issues waiting for room', value: 111, unit: 'Issues' }],
  })
  expect(headOf(facts({ limit: paced })).line).toBe('Only a few agents may start at a time, and 111 changes wait.')
})

test('nothing to do, and no reading', () => {
  expect(headOf(facts({ limit: limit({ kind: 'idle' }) })).title).toBe('Nothing holds it back. It has no work.')
  expect(headOf(facts({ limit: limit({ kind: 'unknown', since: '2026-12-25T23:33:00.000Z' }) })).title).toBe(
    'Not known since 23:33',
  )
  expect(headOf(facts({ limit: null })).title).toBe('Not known')
})

test('one verdict, the first that fits: broken, then a stuck change, then the absence', () => {
  const stuck = [{ short: 'Merge order', station: 'going_live', minutes: 41.7465, usualMinutes: 0.5 }]
  const all = facts({ away: night(), broken: ['Argo'], stuck, dates: [reset] })
  expect(headOf(all)).toMatchObject({ kind: 'broken', title: 'One is broken: Argo', under: { needsHim: true } })
  expect(headOf({ ...all, broken: [] })).toMatchObject({
    kind: 'stuck',
    title: 'One change is stuck',
    line: 'Merge order: 42 min going live, usually under a minute.',
  })
  expect(headOf({ ...all, broken: [], stuck: [] }).kind).toBe('away')
  expect(headOf(facts({ broken: null, stuck: null })).kind).toBe('limit')
})
