import { describe, expect, test } from 'bun:test'
import { aboutCommand, THREAD_ABOUT_MAX, ThreadAbout } from '@software-factory/contract'
import { chipBox, chipLine, withChip } from '../src/lib/about.ts'
import { messageBody } from '../src/lib/talk.ts'

const chip = (label: string, over: Partial<ThreadAbout> = {}): ThreadAbout => ({
  label,
  value: '12',
  read: 'now',
  args: ['--window', '24h'],
  at: '2026-12-27T06:51:00.000Z',
  address: '/',
  ...over,
})

describe('the chips of a box', () => {
  test('six chips are refused with the number five', () => {
    const five = Array.from({ length: THREAD_ABOUT_MAX }, (_, i) => chip(`n${i}`))
    expect(withChip(five, chip('six'))).toBeNull()
    expect(THREAD_ABOUT_MAX).toBe(5)
  })

  test('the same figure asked about again takes the newer reading', () => {
    expect(withChip([chip('a')], chip('a', { value: '13' }))).toEqual([chip('a', { value: '13' })])
    expect(withChip([chip('a')], chip('a', { address: '/?at=x' }))).toHaveLength(2)
  })

  test('the command is of a known read with plain arguments', () => {
    expect(aboutCommand(chip('a'))).toBe('factory read now --window 24h')
    expect(aboutCommand(chip('a', { read: 'plan-roadmap', args: [] }))).toBe('factory read plan-roadmap')
    // a chip from a dragged stretch of hours reads that stretch
    const stretch = ['--from', '2026-12-27T01:00:00.000Z', '--to', '2026-12-27T03:00:00.000Z']
    expect(aboutCommand(chip('a', { args: stretch }))).toBe(`factory read now ${stretch.join(' ')}`)
    // a result is opened before it can be asked about, so only the looked-at list still holds it
    expect(aboutCommand(chip('a', { read: 'look-at', args: ['--seen', 'true'] }))).toBe(
      'factory read look-at --seen true',
    )
    expect(aboutCommand(chip('a', { read: 'mystery' }))).toBeNull()
    expect(aboutCommand(chip('a', { read: 'toString', args: [] }))).toBeNull()
    for (const args of [['--window', '24h; rm -rf'], ['--all', 'true'], ['$(id)'], ['--window']])
      expect(aboutCommand(chip('a', { args }))).toBeNull()
  })

  test('a chip holds one line, at an address of the Console', () => {
    expect(chipLine('a\n  b', 20)).toBe('a b')
    expect(chipLine('abcdefgh', 4)).toBe('abc…')
    expect(ThreadAbout.safeParse(chip('a\u2028b')).success).toBe(false)
    expect(ThreadAbout.safeParse(chip('a', { address: 'https://x.example' })).success).toBe(false)
  })
})

describe('where a chip goes', () => {
  const chats = [
    { thread: 3, endedAt: null },
    { thread: 9, endedAt: null },
    { thread: 12, endedAt: '2026-12-27T00:00:00.000Z' },
  ]
  test('the chat he was in last while open, else the newest open, else a new one', () => {
    expect(chipBox(3, chats)).toBe(3)
    expect(chipBox(12, chats)).toBe(9)
    expect(chipBox(null, chats)).toBe(9)
    expect(chipBox(3, [])).toBe('new')
  })
})

describe('a kept message', () => {
  test('is sent whole by every box that empties the outbox, its chips too', () => {
    const kept = { id: 'm1', text: 'why?', at: 1, about: [chip('a')], files: ['f'], plan: 'app/one', answers: 3 }
    const { at: _at, ...sent } = kept
    expect(messageBody(kept)).toEqual(sent)
    expect(messageBody({ id: 'm2', text: 'hi', at: 1 })).toEqual({ id: 'm2', text: 'hi' })
  })
})
