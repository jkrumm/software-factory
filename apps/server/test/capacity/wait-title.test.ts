import { expect, test } from 'bun:test'
import { sent } from '../../src/app/capacity-admit.ts'
import type { ChainReason } from '../../src/domains/planning/queue.ts'

const open = [{ name: 'app', repo: '/src/app', source: 'file', project: { work: false } }] as unknown as Parameters<
  typeof sent
>[2]

const reason = (blockerRepo: string): ChainReason => ({
  kind: 'chain',
  message: 'Starts Wed 30 Dec, 00:51, two days after Issue 1 is live',
  waitsFor: [],
  blockerRepo,
  cause: {
    kind: 'hold',
    issue: 'issue_1',
    title: 'Words of the blocker',
    short: 'Words of the blocker',
    days: 2,
    live: true,
    endsAt: '2026-12-29T23:51:00Z',
  },
})

test('the title of a blocker in another, work repository is withheld, and no repo is sent', () => {
  const out = sent(reason('/src/employer'), '/src/app', open)
  expect(out).toMatchObject({ cause: { title: null, short: null } })
  expect(JSON.stringify(out)).not.toContain('employer')
})

test('a blocker of the same or of an open repository keeps its title', () => {
  for (const [blocker, own] of [
    ['/src/employer', '/src/employer'],
    ['app', 'web'],
  ] as const) {
    expect(sent(reason(blocker), own, open)).toMatchObject({ cause: { title: 'Words of the blocker' } })
  }
})
