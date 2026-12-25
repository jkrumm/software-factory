import { statfs } from 'node:fs/promises'
import { homedir, loadavg } from 'node:os'
import {
  bootTimeSeconds,
  memoryReadingOf,
  type MemoryReading,
  type SwapSample,
  swapUsedBytes,
} from '../../domains/capacity/host.ts'
import type { HostReader } from '../../domains/capacity/ports.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { CannotExecute, runProcess } from '../process.ts'

export interface HostOptions {
  /** `sysctl`, the macOS tool whose counters the readings are */
  sysctlBin: string
  /** readings closer than this return the last one: many admissions in one pass cost one sample */
  minSampleMs: number
  /** the rate is taken against the newest sample at least this old; absent or 0: against the last sample (the host loop's minute samples) */
  minRateWindowMs?: number
  /** the load average is read again after this long (the kernel works it out every 5 s); absent or 0: on every call */
  loadKeepMs?: number
  timeoutMs?: number
  now?: () => number
  /** a path on the volume the worktrees live on (disk is read there); absent: the home directory */
  diskPath?: string
}

const MIB = 1024 * 1024

const count = (name: string, value: string): Result<number, PortError> => {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? ok(n) : err(portError('unreadable', `${name} is not a number: ${value}`))
}

/**
 * The machine the server runs on. Memory is the swapout RATE (the delta of the cumulative swapout counter between two
 * readings, scaled to 300 s) and swap in use as a share of RAM: the two numbers the dev-host heartbeat grades. The
 * first reading has no rate, and the previous samples live in memory only. With `minRateWindowMs` the delta is taken against
 * the newest sample at least that old, so one short burst is not scaled up tenfold into a rate over the ceiling; until a
 * sample that old exists the rate is 0. Without it the baseline is the last sample. A reading that cannot be taken is an error
 * result, and admission goes on without it.
 */
export function hostReader(options: HostOptions): HostReader {
  const now = options.now ?? Date.now
  const timeoutMs = options.timeoutMs ?? 5_000
  const minRateWindowMs = options.minRateWindowMs ?? 0
  let last: SwapSample | null = null
  // the baseline of the rate (the newest sample at least minRateWindowMs old, or the last sample when that is 0) and the younger ones after it
  let history: SwapSample[] = []
  let reading: MemoryReading | null = null

  let ram: number | null = null
  let loadRead: { at: number; value: number } | null = null

  const sysctl = async (...names: string[]): Promise<Result<string, PortError>> => {
    const name = names.join(' ')
    try {
      const out = await runProcess([options.sysctlBin, '-n', ...names], timeoutMs, { group: true })
      const text = out.stdout.trim()
      if (out.timedOut) return err(portError('timeout', `sysctl ${name} did not answer within ${timeoutMs} ms`))
      if (out.exitCode !== 0 || text === '') return err(portError('unreadable', `sysctl ${name} gave no answer`))
      return ok(text)
    } catch (error) {
      if (error instanceof CannotExecute) return err(portError('gone', error.message))
      throw error
    }
  }

  return {
    async memory() {
      const at = now()
      if (reading && last && at - last.at < options.minSampleMs) return ok(reading)
      const names = ['hw.pagesize', 'vm.compressor.swapper.swapouts_total', 'hw.memsize', 'vm.swapusage'] as const
      // one spawn for all four: one line a name, in the order asked
      const answer = await sysctl(...names)
      if (!answer.ok) return answer
      const texts = answer.value.split('\n')
      if (texts.length !== names.length) {
        return err(portError('unreadable', `sysctl gave ${texts.length} lines for ${names.length} names`))
      }
      const [pageSize, pages, ram] = [
        count(names[0], texts[0] ?? ''),
        count(names[1], texts[1] ?? ''),
        count(names[2], texts[2] ?? ''),
      ]
      if (!pageSize.ok) return pageSize
      if (!pages.ok) return pages
      if (!ram.ok) return ram
      const used = swapUsedBytes(texts[3] ?? '')
      if (used === null) return err(portError('unreadable', `vm.swapusage not understood: ${texts[3]}`))
      if (ram.value <= 0) return err(portError('unreadable', 'hw.memsize is 0'))
      const sample: SwapSample = { swapoutPages: pages.value, at }
      const baselineIndex =
        minRateWindowMs > 0 ? history.findLastIndex((s) => at - s.at >= minRateWindowMs) : history.length - 1
      const before = baselineIndex === -1 ? null : (history[baselineIndex] ?? null)
      history = [...history.slice(Math.max(baselineIndex, 0)), sample]
      reading = memoryReadingOf({
        before,
        now: sample,
        pageSize: pageSize.value,
        ramBytes: ram.value,
        swapUsedBytes: used,
      })
      last = sample
      return ok(reading)
    },

    async ramMib() {
      // the RAM of a running machine does not change
      if (ram !== null) return ok(ram)
      const text = await sysctl('hw.memsize')
      if (!text.ok) return text
      const bytes = count('hw.memsize', text.value)
      if (!bytes.ok) return bytes
      if (bytes.value <= 0) return err(portError('unreadable', 'hw.memsize is 0'))
      ram = Math.round(bytes.value / MIB)
      return ok(ram)
    },

    async uptimeMs() {
      const text = await sysctl('kern.boottime')
      if (!text.ok) return text
      const bootedAt = bootTimeSeconds(text.value)
      if (bootedAt === null) return err(portError('unreadable', `kern.boottime not understood: ${text.value}`))
      return ok(Math.max(0, now() - bootedAt * 1000))
    },

    async disk() {
      try {
        const stats = await statfs(options.diskPath ?? homedir())
        const free = (stats.bavail * stats.bsize) / MIB
        const total = (stats.blocks * stats.bsize) / MIB
        if (!(total > 0)) return err(portError('unreadable', 'the volume reports no size'))
        return ok({ freeMib: Math.round(free), totalMib: Math.round(total) })
      } catch (error) {
        return err(portError('unreadable', `statfs failed: ${error instanceof Error ? error.message : String(error)}`))
      }
    },

    async load() {
      if (loadRead && now() - loadRead.at < (options.loadKeepMs ?? 0)) return ok(loadRead.value)
      // `vm.loadavg` is `{ 1.20 3.40 5.60 }`: read through the same tool as the memory, so a scenario's fake host
      // decides the load and the real machine's cannot make a test fail. Where sysctl has no such key, the OS call.
      const text = await sysctl('vm.loadavg')
      const one = text.ok ? Number(/\{?\s*([\d.]+)/.exec(text.value)?.[1]) : Number.NaN
      if (Number.isFinite(one)) {
        loadRead = { at: now(), value: one }
        return ok(one)
      }
      const fallback = loadavg()[0]
      return fallback === undefined ? err(portError('unreadable', 'no load average')) : ok(fallback)
    },
  }
}
