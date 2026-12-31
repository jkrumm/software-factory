import { expect, test } from 'bun:test'
import { countWords, listStateOf } from '../src/lib/flow.ts'

test('a state value names a list or is dropped; the names of an old link read as the count that replaced them', () => {
  expect(listStateOf('notStarted')).toBe('notStarted')
  expect(listStateOf('inWork')).toBe('inWork')
  expect(listStateOf('closed')).toBe('closed')
  expect(listStateOf('running')).toBe('inWork')
  // the five words are gone: a link that carries one opens the whole list
  for (const word of ['paused', 'ready', 'held']) expect(listStateOf(word)).toBeUndefined()
  expect(listStateOf('working')).toBe('inWork')
  expect(listStateOf('waiting')).toBe('inWork')
  expect(listStateOf('queued')).toBe('notStarted')
  expect(listStateOf('settling')).toBe('notStarted')
  expect(listStateOf('watching')).toBe('checking')
  expect(listStateOf('nope')).toBeUndefined()
  expect(listStateOf(undefined)).toBeUndefined()
})

test('counts in words, biggest first, null named', () => {
  expect(countWords(['decision', 'review', 'decision', null], 'unknown')).toBe('2 decision, 1 review, 1 unknown')
  expect(countWords(['claim_stall'], 'x')).toBe('1 claim stall')
  expect(countWords([], 'x')).toBe('')
})
