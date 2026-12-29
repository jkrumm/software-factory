import { expect, test } from 'bun:test'
import type { SessionStory } from '@software-factory/contract'
import { followStory, type StoryFrame } from '../src/read/story-follow.ts'

const entry = (n: number) => ({ n }) as SessionStory['entries'][number]
const story = (entries: number[], heardAt: string | null = null): SessionStory =>
  ({ session: 'thread-1', entries: entries.map(entry), more: false, heardAt }) as SessionStory

test('a story is sent at once, then only when it moves, from the entry behind the last one sent', async () => {
  const answers = [story([1, 2]), story([]), story([3]), story([]), story([], '2026-01-01T00:00:00Z'), null]
  const asked: (number | null)[] = []
  const sent: StoryFrame[] = []
  const events = followStory({
    read: async (after) => {
      asked.push(after)
      return answers.shift() ?? null
    },
    after: null,
    signal: new AbortController().signal,
    lookMs: 1,
    beatMs: 60_000,
  })
  for await (const frame of events) sent.push(frame)
  expect(asked).toEqual([null, 2, 2, 3, 3, 3])
  // the empty answer behind entry 2 says what stood before the first frame: nothing moved
  expect(sent.map((frame) => (frame.type === 'story' ? frame.story.entries.map((e) => e.n) : frame.type))).toEqual([
    'beat',
    [1, 2],
    [3],
    [],
  ])
})
