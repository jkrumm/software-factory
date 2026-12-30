import { describe, expect, test } from 'bun:test'
import type { AtWork, AtWorkAgent, ThreadView } from '@software-factory/contract'
import { QueryObserver } from '@tanstack/react-query'
import type { Scheduler } from 'basalt-ui'
import { createQueryClient } from 'basalt-ui/data'
import { atWorkTaker } from '../src/lib/at-work-push.ts'

const agent = (issue: string, station: AtWorkAgent['station']): AtWorkAgent => ({
  issue,
  title: issue,
  short: issue,
  product: null,
  plan: null,
  startedAt: null,
  station,
  since: '2026-12-29T10:00:00.000Z',
  hereMinutes: 1,
  usualMinutes: 4,
  stuck: false,
  say: { words: station, at: '2026-12-29T10:00:00.000Z' },
  on: 'a turn',
  agent: null,
  seat: null,
})

const work: AtWork = {
  at: '2026-12-29T10:00:00.000Z',
  agents: [agent('issue_1', 'building'), agent('issue_2', 'building')],
  proving: [],
  aside: [],
}

/** Of a chat's page, what a station moves. */
const chat = {
  work: [
    { ref: { issue: 'issue_2' }, group: 'atWork', station: 'building', since: null, say: null, usualMinutes: null },
    { ref: { issue: 'issue_1' }, group: 'done', station: 'shipped', since: null, say: null, usualMinutes: null },
  ],
} as unknown as ThreadView

function held() {
  const client = createQueryClient()
  client.setQueryData(['at-work'], work)
  client.setQueryData(['thread', 7], chat)
  return { client, take: atWorkTaker(client) }
}

describe('the agents at work from the stream', () => {
  test('a station that moved is in the at-work read and on the card of a chat', async () => {
    const { client, take } = held()
    await take({ work })
    await take({
      at: '2026-12-29T10:00:02.000Z',
      order: ['issue_1', 'issue_2'],
      agents: [agent('issue_2', 'checking')],
    })

    expect(client.getQueryData<AtWork>(['at-work'])?.agents.map((one) => one.station)).toEqual(['building', 'checking'])
    expect(client.getQueryData<ThreadView>(['thread', 7])?.work.map((one) => one.station)).toEqual([
      'checking',
      'shipped',
    ])
  })

  test('a delta with no whole answer before it asks for the read', async () => {
    const { client, take } = held()
    await take({ at: '2026-12-29T10:00:02.000Z', order: ['issue_1'], agents: [] })

    expect(client.getQueryState(['at-work'])?.isInvalidated).toBe(true)
  })

  test('parts it cannot read ask for the read at most once a minute, and a whole answer is on screen at once', async () => {
    let now = 0
    let due: { at: number; run: () => void } | undefined
    const clock: Scheduler = {
      set: (run, ms) => (due = { at: now + ms, run }),
      clear: () => (due = undefined),
      now: () => now,
    }
    const pass = async (ms: number) => {
      now += ms
      if (due && due.at <= now) {
        const { run } = due
        due = undefined
        run()
      }
      await Bun.sleep(0)
    }
    const client = createQueryClient()
    let reads = 0
    const stop = new QueryObserver(client, {
      queryKey: ['at-work'],
      queryFn: () => Promise.resolve({ ...work, at: `read ${(reads += 1)}` }),
      staleTime: Infinity,
    }).subscribe(() => undefined)
    await Bun.sleep(0)
    const before = reads
    const take = atWorkTaker(client, clock)

    for (let part = 0; part < 50; part += 1) {
      await take(undefined)
      await pass(500)
    }
    await take({ work })
    expect(client.getQueryData<AtWork>(['at-work'])).toEqual(work)
    for (let part = 0; part < 50; part += 1) {
      await take(undefined)
      await pass(500)
    }
    expect(reads - before).toBe(1)
    await pass(10_000)
    expect(reads - before).toBe(2)
    stop()
    client.clear()
  })

  test('no cache entry is made for a page that reads none', async () => {
    const client = createQueryClient()
    await atWorkTaker(client)({ work })

    expect(client.getQueryState(['at-work'])).toBeUndefined()
  })
})
