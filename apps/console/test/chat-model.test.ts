import type { ThreadSeatView } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import { choiceBefore, choiceOf, modelNote } from '../src/lib/chat-model.ts'

const factory = { tier: 'opus', effort: 'medium', name: 'Opus, medium' } as const
const seat = (tier: 'haiku' | 'opus', own: boolean): ThreadSeatView => ({
  now: null,
  next: { tier, effort: 'medium', name: '', default: own },
  switch: null,
})

describe('the model of a chat', () => {
  test("the factory's own tier and effort are its choice; another effort is his", () => {
    expect(choiceOf({ tier: 'opus', effort: 'medium' }, factory)).toBeNull()
    expect(choiceOf({ tier: 'opus', effort: 'high' }, factory)).toEqual({ tier: 'opus', effort: 'high' })
  })

  test('Undo goes back to his choice before, or to the factory following itself', () => {
    expect(choiceBefore(seat('haiku', false))).toEqual({ tier: 'haiku', effort: 'medium' })
    expect(choiceBefore(seat('opus', true))).toBeNull()
  })

  test('the menu says what a change does to the chat as it stands', () => {
    expect(modelNote()).toBe('From your first message on')
    expect(modelNote({ working: false, fresh: false })).toBe('From your next message on')
    expect(modelNote({ working: true, fresh: false })).toContain('keeps its model')
    expect(modelNote({ working: true, fresh: true })).toBe('A fresh agent goes on with the notes')
  })
})
