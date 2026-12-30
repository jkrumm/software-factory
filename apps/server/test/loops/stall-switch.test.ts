import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clearStallSwitches, linkCut, stallSwitch } from '../../src/adapters/loops/stall-switch.ts'
import { createLoopRunner, type LoopSpec } from '../../src/app/loops/runner.ts'
import { passHungFindings } from '../../src/domains/improve/selfwatch.ts'
import { systemClock } from '../../src/kernel/clock.ts'
import { ok } from '../../src/kernel/result.ts'

let dataDir: string
const file = (loop: string) => join(dataDir, 'drill', `stall-${loop}`)

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'factory-stall-'))
  await mkdir(join(dataDir, 'drill'))
})
afterEach(() => rm(dataDir, { recursive: true, force: true }))

function loop(counts: { runs: number }): LoopSpec {
  return {
    name: 'reaper',
    intervalMs: 0,
    onChange: false,
    run: async () => {
      counts.runs++
      return ok('ran')
    },
  }
}

test("the stall file holds the pass of its loop until the file is gone, and the limit it names is the watchdog's", async () => {
  const counts = { runs: 0 }
  const hung: { loop: string; drill?: true }[] = []
  const runner = createLoopRunner({
    loops: [loop(counts)],
    clock: systemClock,
    stall: stallSwitch(dataDir),
    log: () => {},
  })
  await writeFile(file('reaper'), '40')
  await runner.start({ hangMs: 100, deploying: () => false, onHang: (pass) => hung.push(pass) })
  const pass = runner.runNow('reaper')
  await Bun.sleep(600)
  expect(counts.runs).toBe(0)
  expect(hung).toMatchObject([{ loop: 'reaper', drill: true }])
  await rm(file('reaper'))
  expect((await pass)?.summary).toBe('ran')
  expect(counts.runs).toBe(1)
  await runner.stop(0)
})

test('a stall file of another loop holds nothing, and a stop ends the hold without running the pass', async () => {
  const counts = { runs: 0 }
  const runner = createLoopRunner({
    loops: [loop(counts)],
    clock: systemClock,
    stall: stallSwitch(dataDir),
    log: () => {},
  })
  await writeFile(file('triage'), '')
  await runner.runNow('reaper')
  expect(counts.runs).toBe(1)
  await writeFile(file('reaper'), '')
  const held = runner.runNow('reaper')
  await Bun.sleep(300)
  await runner.stop()
  await held
  expect(counts.runs).toBe(1)
})

test('a pass released from the hold is judged by its own limit again, not the stall limit, and is no drill', async () => {
  const hung: { loop: string; drill?: true }[] = []
  const runner = createLoopRunner({
    loops: [
      {
        ...loop({ runs: 0 }),
        run: async () => {
          await Bun.sleep(500)
          return ok('slow')
        },
      },
    ],
    clock: systemClock,
    stall: stallSwitch(dataDir),
    log: () => {},
  })
  await writeFile(file('reaper'), '60000')
  await runner.start({ hangMs: 150, deploying: () => false, onHang: (pass) => hung.push(pass) })
  const pass = runner.runNow('reaper')
  await Bun.sleep(100)
  await rm(file('reaper'))
  await pass
  expect(hung).toHaveLength(1)
  expect(hung[0]?.drill).toBeUndefined()
  await runner.stop(0)
})

test('boot removes every stall file and leaves the rest of the data directory alone', async () => {
  await writeFile(file('reaper'), '')
  await writeFile(file('selfwatch'), '5000')
  await writeFile(join(dataDir, 'drill', 'cut-box'), '')
  await writeFile(join(dataDir, 'drill', 'notes.txt'), 'kept')
  expect(linkCut(dataDir, 'box')()).toBe(true)
  clearStallSwitches(dataDir)
  expect(linkCut(dataDir, 'box')()).toBe(false)
  expect(existsSync(file('reaper'))).toBe(false)
  expect(existsSync(file('selfwatch'))).toBe(false)
  expect(existsSync(join(dataDir, 'drill', 'notes.txt'))).toBe(true)
  expect(stallSwitch(dataDir)('reaper')).toBeNull()
})

test('a pass the drill held is no self-watch finding', () => {
  const hung = { loop: 'reaper', since: '2026-11-29T10:00:00Z', at: '2026-11-29T10:01:00Z' }
  expect(passHungFindings(hung)).toHaveLength(1)
  expect(passHungFindings({ ...hung, drill: true })).toEqual([])
})
