// A preload (bunfig.toml), so it runs before every test of every file: the timeout of one test SIGTERMs every child of
// the file, a lab's server too (oven-sh/bun#46373), and the next test starts it again, so one slow test fails alone.
import { beforeEach } from 'bun:test'
import { revivers } from './revivers.ts'

// the hook's limit is over the longest wait for a new server's start (20 s, stretched up to 12x)
beforeEach(async () => {
  for (const revive of revivers) await revive()
}, 300_000)
