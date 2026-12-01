import { test } from 'bun:test'

// No timeout of its own, and it must stay so: it passes only because bunfig.toml's preload lifts Bun's 5 s default
// (tests/support/test-timeout.ts), in the first file of a process or a later one.
test("a test without a timeout of its own outlives Bun's 5 s default", async () => {
  await Bun.sleep(5_100)
})
