import { describe, expect, test } from 'bun:test'
import { MACBOOK, OWNER_WORDS } from '@software-factory/contract'
import { machineColor } from '../src/lib/machines.ts'

describe('a machine on the clock', () => {
  test('each of the four has a colour of its own, whoever else is there', () => {
    const colours = [OWNER_WORDS.mini, OWNER_WORDS.vps, MACBOOK, OWNER_WORDS.instabox].map((word) =>
      machineColor(word ?? ''),
    )
    expect(new Set(colours.map((c) => c.light)).size).toBe(4)
    expect(new Set(colours.map((c) => c.dark)).size).toBe(4)
    // without the VPS the MacBook draws as before
    expect([OWNER_WORDS.mini, MACBOOK].map((word) => machineColor(word ?? ''))).toEqual([
      colours[0],
      colours[2],
    ] as never)
  })
})
