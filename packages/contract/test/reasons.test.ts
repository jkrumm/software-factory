import { describe, expect, test } from 'bun:test'
import { STORED_QUEUE_KINDS } from '../src/capacity.ts'
import { reasonOf, REASON_COUNTS, REASON_ENDERS, REASONS, type ReasonKind } from '../src/reasons.ts'
import { OPEN_ISSUE_STATES, WAIT_KINDS } from '../src/vocab.ts'

describe('the reason table', () => {
  test('every open state, queue reason and wait has a row', () => {
    const kinds: ReasonKind[] = ['settling', 'working', 'watching', 'none', ...STORED_QUEUE_KINDS, ...WAIT_KINDS]
    for (const kind of kinds) expect(REASONS[kind]).toBeDefined()
    expect(Object.keys(REASONS).toSorted()).toEqual([...new Set(kinds)].toSorted())
    for (const state of OPEN_ISSUE_STATES)
      expect(reasonOf({ state, waitReason: 'timer', queueKind: null })).not.toBeNull()
  })

  test('a row holds a count, a word and who ends it', () => {
    for (const row of Object.values(REASONS)) {
      expect(REASON_COUNTS).toContain(row.count)
      expect(REASON_ENDERS).toContain(row.ends)
      expect(row.word).not.toBe('')
    }
  })

  test('the count follows the stored state', () => {
    for (const kind of ['settling', ...STORED_QUEUE_KINDS, 'none'] as const)
      expect(REASONS[kind].count).toBe('notStarted')
    for (const kind of ['working', ...WAIT_KINDS] as const) expect(REASONS[kind].count).toBe('inWork')
    expect(REASONS.watching.count).toBe('checking')
  })

  test('the words the screens showed under a wrong one now read true', () => {
    expect(reasonOf({ state: 'queued', queueKind: 'tests' })?.word).toBe('its test place is taken')
    expect(reasonOf({ state: 'queued', queueKind: 'disk' })?.word).toBe('free disk')
    expect(reasonOf({ state: 'queued', queueKind: 'cap' })?.word).toBe('subscriptions')
    expect(reasonOf({ state: 'queued', queueKind: 'doctor' })?.word).toBe('a red doctor')
    expect(reasonOf({ state: 'queued', queueKind: 'drain' })).toMatchObject({ word: 'paused by you', ends: 'you' })
    expect(reasonOf({ state: 'waiting', waitReason: 'external' })).toMatchObject({
      word: 'on a reviewer',
      ends: 'person',
    })
    expect(reasonOf({ state: 'closed' })).toBeNull()
  })
})
