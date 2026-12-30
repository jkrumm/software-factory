// scans: apps/console/src/lib/change-entry.ts
import { expect, test } from 'bun:test'
import type { AtWorkAgent, ReadIssueDetail } from '@software-factory/contract'
import { changeEntry, factLines, placeWords, STATIONS } from '../src/lib/change-entry.ts'

const issue = {
  state: 'working',
  outcome: null,
  reason: null,
  repoName: 'argo',
  plan: 'argo/mail',
  why: 'Mail is unreadable.',
  shipping: [],
  shown: null,
  insights: { cost: null },
  ranOn: { tier: 'sonnet', effort: 'medium', role: 'lead', program: 'claude-code' },
} as unknown as ReadIssueDetail

const agent = {
  station: 'checking',
  hereMinutes: 41,
  usualMinutes: 7,
  stuck: true,
  product: 'Argo',
  say: { words: 'Its test run gives no answer', at: '2026-12-29T12:57:00.000Z' },
} as unknown as AtWorkAgent

test('a stuck change says its station, the time there and the usual one', () => {
  const entry = changeEntry({ issue, agent, now: 0 })
  expect(entry.word).toBe('Checking')
  expect(entry.station).toBe(STATIONS.indexOf('Checking'))
  expect(entry.line).toEqual({ strong: 'Checking for 41 min', quiet: 'usually 7 min', warn: true })
  expect(entry.facts).toContainEqual({ label: 'Product', value: 'Argo' })
  expect(entry.facts).toContainEqual({ label: 'Agent', value: 'Sonnet, medium' })
})

test('a long build says what has not happened, quiet while its agent works and amber once it is silent', () => {
  const build = { ...agent, station: 'building', hereMinutes: 240, stayMinutes: 38, long: true } as AtWorkAgent
  const quiet = changeEntry({ issue, agent: { ...build, stuck: false }, now: 0 })
  expect(quiet.line).toEqual({ strong: 'No check for 4 h', quiet: '9 in 10 stay under 38 min', warn: false })
  expect(quiet.facts).toContainEqual({ label: 'Here', value: '240 min' })
  const silent = changeEntry({
    issue,
    agent: { ...build, stuck: true, heardAt: new Date(0).toISOString() },
    now: 50 * 60_000,
  })
  expect(silent.line).toEqual({
    strong: 'No check for 4 h, nothing from its agent for 50 min',
    quiet: '9 in 10 stay under 38 min',
    warn: true,
  })
})

test('a shipped change says what there is now and who it is for', () => {
  const shipped = {
    ...issue,
    state: 'closed',
    outcome: 'done',
    shown: { tried: 'live', live: 'on the mini', look: null, picture: false },
    shipping: [{ result: 'accepted', at: '2026-12-29T12:52:00.000Z', seenBy: 'him', sentence: 'Mail reads.' }],
  } as unknown as ReadIssueDetail
  const entry = changeEntry({ issue: shipped, now: 0 })
  expect(entry.result).toBe('Mail reads.')
  expect(entry.station).toBe(STATIONS.length)
  expect(entry.line?.quiet).toBe('for you, tried on the mini')
  expect(entry.word).toBe('Shipped')
  // a ship of another day names the day, not a time that reads as today's
  const later = changeEntry({ issue: shipped, now: Date.parse('2027-01-09T10:00:00.000Z') })
  expect(later.line?.strong).toMatch(/29 Dec/)
})

test('a path starts with the page the panel lies over', () => {
  expect(placeWords('/')).toBe('Overview')
  expect(placeWords('/work/flow')).toBe('Work / Flow')
  expect(placeWords('/chats/4')).toBe('Chat')
  expect(placeWords('/products/argo')).toBe('Products')
  expect(placeWords('/needs-you')).toBe('Needs you')
})

test('a filed fact reads a line each', () => {
  const filed = { facts: [{ name: 'acceptance', value: 'one\n\ntwo ' }] } as unknown as ReadIssueDetail
  expect(factLines(filed, 'acceptance')).toEqual(['one', 'two'])
})
