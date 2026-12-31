import { describe, expect, test } from 'bun:test'
import { machineColor } from '../src/lib/machines.ts'

describe('a machine on the clock', () => {
  test('each of the four has a colour of its own, whoever else is there', () => {
    const colours = ['mini', 'VPS', 'MacBook', 'InstaBox'].map(machineColor)
    expect(new Set(colours.map((c) => c.light)).size).toBe(4)
    expect(new Set(colours.map((c) => c.dark)).size).toBe(4)
    // without the VPS the MacBook draws as before
    expect(['mini', 'MacBook'].map(machineColor)).toEqual([colours[0], colours[2]] as never)
  })
})
