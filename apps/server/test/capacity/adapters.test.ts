import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hostReader } from '../../src/adapters/planning/host.ts'
import { value } from '../planning/support.ts'

let dir: string

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-bin-')
})
afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function script(name: string, body: string): Promise<string> {
  const path = join(dir, name)
  await writeFile(path, `#!/bin/sh\n${body}\n`)
  await chmod(path, 0o755)
  return path
}

describe('the host reader', () => {
  const sysctl = (swapout: number, used: string) =>
    script(
      `sysctl-${swapout}`,
      `shift
for name in "$@"; do
case "$name" in
  hw.pagesize) echo 16384;;
  vm.compressor.swapper.swapouts_total) echo ${swapout};;
  hw.memsize) echo 34359738368;;
  vm.swapusage) echo "total = 10240.00M  used = ${used}  free = 1.00M  (encrypted)";;
esac
done`,
    )

  test('the first reading has no rate: swap in use is a share of RAM', async () => {
    const reader = hostReader({ sysctlBin: await sysctl(1000, '8192.00M'), minSampleMs: 0 })
    expect(value(await reader.memory())).toEqual({ swapoutMbPer300s: 0, swapUsedPct: 25 })
  })

  test('the previous sample stays in memory: two readings of one reader give the rate; closer than the window, the last stands', async () => {
    let clock = 0
    let counter = 1000
    const bin = await script(
      'sysctl-live',
      `shift
for name in "$@"; do
case "$name" in
  hw.pagesize) echo 16384;;
  vm.compressor.swapper.swapouts_total) echo "$(cat ${dir}/counter)";;
  hw.memsize) echo 34359738368;;
  vm.swapusage) echo "total = 10240.00M  used = 1024.00M  free = 1.00M";;
esac
done`,
    )
    const write = (n: number) => writeFile(join(dir, 'counter'), String(n))
    await write(counter)
    const reader = hostReader({ sysctlBin: bin, minSampleMs: 30_000, now: () => clock })
    expect(value(await reader.memory()).swapoutMbPer300s).toBe(0)
    counter = 66_536 // 1 GiB of swapouts
    await write(counter)
    clock = 10_000
    expect(value(await reader.memory()).swapoutMbPer300s).toBe(0) // too close: the last reading stands
    clock = 150_000
    expect(value(await reader.memory())).toEqual({ swapoutMbPer300s: 2048, swapUsedPct: 3.1 })
  })

  test('a burst shorter than a minute is not scaled up past the minute: the rate waits for a baseline 60 s old', async () => {
    let clock = 0
    const bin = await script(
      'sysctl-burst',
      `shift
for name in "$@"; do
case "$name" in
  hw.pagesize) echo 16384;;
  vm.compressor.swapper.swapouts_total) echo "$(cat ${dir}/counter)";;
  hw.memsize) echo 34359738368;;
  vm.swapusage) echo "total = 10240.00M  used = 1024.00M  free = 1.00M";;
esac
done`,
    )
    const write = (n: number) => writeFile(join(dir, 'counter'), String(n))
    await write(1000)
    const reader = hostReader({ sysctlBin: bin, minSampleMs: 30_000, minRateWindowMs: 60_000, now: () => clock })
    expect(value(await reader.memory()).swapoutMbPer300s).toBe(0)
    await write(1000 + 19_200) // 300 MiB of swapouts
    clock = 30_000
    expect(value(await reader.memory()).swapoutMbPer300s).toBe(0) // 30 s old baseline is none: it was 3000 over a 30 s delta
    clock = 60_000
    expect(value(await reader.memory()).swapoutMbPer300s).toBe(1500) // 300 MiB over 60 s
    clock = 90_000
    expect(value(await reader.memory()).swapoutMbPer300s).toBe(0) // the baseline moved to the 30 s sample: the burst is behind it
    // the host loop's reader has no window: its baseline is the last sample, so its minute samples stay disjoint deltas
    const loop = hostReader({ sysctlBin: bin, minSampleMs: 0, now: () => clock })
    clock = 100_000
    await write(1000)
    expect(value(await loop.memory()).swapoutMbPer300s).toBe(0)
    await write(1000 + 19_200)
    clock = 130_000
    expect(value(await loop.memory()).swapoutMbPer300s).toBe(3000) // 300 MiB over 30 s, from the last sample
  })

  test('a reading that cannot be taken is an error result naming why, never a throw', async () => {
    const missing = hostReader({ sysctlBin: join(dir, 'no-such-sysctl'), minSampleMs: 0 })
    expect(await missing.memory()).toMatchObject({ ok: false, error: { kind: 'gone' } })
    const silent = hostReader({ sysctlBin: await script('silent', 'exit 1'), minSampleMs: 0 })
    expect(await silent.memory()).toMatchObject({ ok: false, error: { kind: 'unreadable' } })
    const slow = hostReader({ sysctlBin: await script('slow', 'sleep 5'), minSampleMs: 0, timeoutMs: 100 })
    const started = Date.now()
    expect(await slow.memory()).toMatchObject({ ok: false, error: { kind: 'timeout' } })
    // the timeout kills the program's whole group: the call returns at the timeout, not when the sleep ends
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  test('the load average is the 1-minute one', async () => {
    const load = value(await hostReader({ sysctlBin: 'x', minSampleMs: 0 }).load())
    expect(load).toBeGreaterThanOrEqual(0)
  })
})
