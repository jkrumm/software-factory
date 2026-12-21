import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { slotEnv } from '../src/slot.ts'

const home = () => mkdtempSync(join(tmpdir(), 'slot-path-'))

test("a slot's command gets ~/.cargo/bin after the caller's PATH, where rustup installed it", () => {
  const dir = home()
  mkdirSync(join(dir, '.cargo', 'bin'), { recursive: true })
  const cargo = join(dir, '.cargo', 'bin')
  expect(slotEnv({ HOME: dir, PATH: '/opt/homebrew/bin:/usr/bin' }).PATH).toBe(`/opt/homebrew/bin:/usr/bin:${cargo}`)
  expect(slotEnv({ HOME: dir }).PATH).toBe(cargo)
})

test("a slot's PATH is left as it is without the directory, or when it already lists it", () => {
  const bare = home()
  expect(slotEnv({ HOME: bare, PATH: '/usr/bin' }).PATH).toBe('/usr/bin')
  const dir = home()
  mkdirSync(join(dir, '.cargo', 'bin'), { recursive: true })
  const listed = `/usr/bin:${join(dir, '.cargo', 'bin')}`
  expect(slotEnv({ HOME: dir, PATH: listed }).PATH).toBe(listed)
  expect(slotEnv({ PATH: '/usr/bin' }).PATH).toBe('/usr/bin')
})
