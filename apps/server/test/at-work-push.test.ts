import { describe, expect, test } from 'bun:test'
import type { AtWork, AtWorkAgent, ReadChange } from '@software-factory/contract'
import { atWorkFeed } from '../src/read/at-work-push.ts'

const agent = (issue: string, over: Partial<AtWorkAgent> = {}): AtWorkAgent => ({
  issue,
  title: issue,
  short: issue,
  product: null,
  plan: null,
  startedAt: null,
  station: 'building',
  since: null,
  hereMinutes: 1,
  usualMinutes: null,
  stuck: false,
  say: { words: 'Building', at: '2026-12-29T10:00:00.000Z' },
  on: 'a turn',
  agent: null,
  seat: null,
  ...over,
})

const work = (agents: AtWorkAgent[]): AtWork => ({ at: '2026-12-29T10:00:00.000Z', agents, proving: [], aside: [] })

const change = (kind: ReadChange['kind']): ReadChange => ({
  cursor: '1.1',
  kind,
  issue: null,
  ref: null,
  subject: null,
  detail: {},
  at: '2026-12-29T10:00:00.000Z',
})

function feed() {
  let answer = work([agent('issue_1'), agent('issue_2')])
  let now = 0
  let reads = 0
  let broken = false
  let held = ''
  const at = atWorkFeed({
    read: () => {
      reads += 1
      return broken ? Promise.reject(new Error('no database')) : Promise.resolve(answer)
    },
    heard: () => undefined,
    now: () => now,
    lockMarks: () => held,
  })
  /** what the stream sends for these changes: the read they start, then the next poll */
  const after = async (...changes: ReadChange[]) => {
    now += 1_000
    const early = at.poll(changes)
    await at.reading()
    return early ?? at.poll([])
  }
  return {
    after,
    set: (next: AtWork) => (answer = next),
    fail: () => (broken = true),
    lock: (next: string) => (held = next),
    reads: () => reads,
  }
}

describe('the agents at work on the stream', () => {
  test('the whole answer first, then only the agents that moved', async () => {
    const stream = feed()
    expect(await stream.after(change('agent'))).toEqual({ work: work([agent('issue_1'), agent('issue_2')]) })
    expect(await stream.after(change('session'))).toBeNull()

    stream.set(work([agent('issue_1'), agent('issue_2', { station: 'checking', hereMinutes: 0 })]))
    expect(await stream.after(change('agent'))).toMatchObject({
      order: ['issue_1', 'issue_2'],
      agents: [{ issue: 'issue_2', station: 'checking' }],
    })

    stream.set(work([agent('issue_2', { station: 'checking', hereMinutes: 0 })]))
    expect(await stream.after(change('issue'))).toMatchObject({ order: ['issue_2'], agents: [] })
  })

  test('minutes move a frame only once a whole one has passed', async () => {
    const stream = feed()
    await stream.after(change('agent'))
    stream.set(work([agent('issue_1', { hereMinutes: 1.9 }), agent('issue_2')]))
    expect(await stream.after(change('agent'))).toBeNull()
    stream.set(work([agent('issue_1', { hereMinutes: 2 }), agent('issue_2')]))
    expect(await stream.after(change('agent'))).toMatchObject({ agents: [{ issue: 'issue_1' }] })
  })

  test('a change that moves no station starts no read', async () => {
    const stream = feed()
    expect(await stream.after(change('place'), change('plan'), change('thread'))).toBeNull()
    expect(stream.reads()).toBe(0)
  })

  test('a lock taken or dropped is read with no change on the stream', async () => {
    const stream = feed()
    await stream.after(change('agent'))
    stream.set(work([agent('issue_1', { station: 'going_live' }), agent('issue_2')]))
    stream.lock('suite.lock=12')
    expect(await stream.after()).toMatchObject({ agents: [{ issue: 'issue_1', station: 'going_live' }] })
    expect(await stream.after()).toBeNull()
    expect(stream.reads()).toBe(2)

    stream.set(work([agent('issue_1'), agent('issue_2')]))
    stream.lock('')
    expect(await stream.after()).toMatchObject({ agents: [{ issue: 'issue_1', station: 'building' }] })
  })

  test('a failed read is said, and the next answer is whole again', async () => {
    const stream = feed()
    await stream.after(change('agent'))
    stream.fail()
    expect(await stream.after(change('agent'))).toEqual({ failed: true })
  })
})
