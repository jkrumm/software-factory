import { afterEach, describe, expect, test } from 'bun:test'
import { createDrafts, type Drafts, hold, release, wordsHeld } from '../src/lib/drafts.ts'

const stores: Drafts[] = []
const held = (entries: Record<string, string>): Drafts => {
  const drafts = createDrafts()
  for (const [key, value] of Object.entries(entries)) drafts.set(key, value)
  hold(drafts)
  stores.push(drafts)
  return drafts
}

afterEach(() => {
  for (const drafts of stores.splice(0)) release(drafts)
})

describe('words that hold a reload', () => {
  test.each(['general', 'verdict-note:2', 'edit:annotation_1'])('a store with %s holds', (key) => {
    held({ [key]: 'half a sentence' })
    expect(wordsHeld()).toBe(true)
  })

  test('what is open or chosen is no words', () => {
    held({ 'opened:annotation_1': '3', 'verdict-choice:2': 'changes', 'verdict-open:2': '' })
    expect(wordsHeld()).toBe(false)
  })

  test('blank text does not hold', () => {
    held({ general: '  \n ', 'edit:annotation_1': '' })
    expect(wordsHeld()).toBe(false)
  })

  test('a released store does not hold, and a removed draft does not either', () => {
    const drafts = held({ general: 'words' })
    drafts.set('general', undefined)
    expect(wordsHeld()).toBe(false)
    drafts.set('general', 'words again')
    release(drafts)
    expect(wordsHeld()).toBe(false)
  })
})
