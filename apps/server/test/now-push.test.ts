import { expect, test } from 'bun:test'
import type { NowModel, ReadChange } from '@software-factory/contract'
import { nowFeed } from '../src/read/now-push.ts'

const change = (kind: string, subject: string | null = null) =>
  ({ kind, subject, at: '2026-12-29T00:00:00.000Z' }) as ReadChange

const model = (at: string, atWork: number) =>
  ({ at, counts: { atWork }, parts: { work: { state: 'ok', readAt: at } } }) as unknown as NowModel

test('the first frame is the whole answer, then only what moved; a new reading stamp alone says nothing', async () => {
  let time = 0
  let answer = model('1', 1)
  const heard: number[] = []
  const feed = nowFeed({ read: () => Promise.resolve(answer), heard: (at) => heard.push(at), now: () => time })
  const next = async (changes: ReadChange[] = [change('issue')]) => {
    time += 10_000
    feed.poll(changes)
    await feed.reading()
    return feed.poll([])
  }

  expect(await next()).toEqual({ now: answer })
  answer = model('2', 1)
  expect(await next()).toBeNull()
  answer = model('3', 2)
  expect(await next()).toEqual({ changed: { at: '3', counts: { atWork: 2 } as never } })
  // an agent's turn and an account reading move no count
  const before = heard.length
  expect(await next([change('session'), change('place', 'account')])).toBeNull()
  expect(heard).toHaveLength(before)
})
