import { expect, test } from 'bun:test'
import { afterRead, appendStory, type Story } from '../src/lib/story-follow.ts'

const story = (entries: number[], earlier = false): Story =>
  ({ entries: entries.map((n) => ({ n })), more: false, earlier }) as Story

test('a pushed piece adds what is new behind the entries held, never one twice', () => {
  const next = appendStory(story([1, 2], true), story([2, 3]))
  expect(next.entries.map((entry) => entry.n)).toEqual([1, 2, 3])
  expect(next.earlier).toBe(true)
})

test('a read that comes back late drops nothing the stream appended meanwhile', () => {
  const before = story([10])
  const pushed = appendStory(before, story([11]))
  expect(afterRead(before, pushed, story([10])).entries.map((entry) => entry.n)).toEqual([10, 11])
  expect(afterRead(before, before, story([10, 11])).entries.map((entry) => entry.n)).toEqual([10, 11])
})
