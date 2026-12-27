import { describe, expect, test } from 'bun:test'
import { takesStop } from '../src/domains/work/table.ts'

describe('whether his Stop would be taken', () => {
  test('a lead in a turn, or a wait a pause may stand in for', () => {
    expect([takesStop('working', null), takesStop('waiting', 'timer')]).toEqual([true, true])
  })

  test('never one that shipped, was not started, is stopped already or waits for a person', () => {
    expect(
      [takesStop('watching', null), takesStop('queued', null), takesStop('waiting', 'paused')].concat(
        takesStop('waiting', 'decision'),
        takesStop('waiting', 'dependency'),
      ),
    ).toEqual([false, false, false, false, false])
  })
})
