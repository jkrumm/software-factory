import { once } from 'node:events'
import { createServer } from 'node:net'

/**
 * A TCP port on 127.0.0.1 for a server this process is about to start, never handed out twice by this process. The port is
 * free when it is returned, but its owner binds it later, so the range matters: the kernel's ephemeral ports (32768 and up on
 * Linux, 49152 and up on macOS) are also what an outgoing connection takes, and a port taken that way fails the owner's
 * bind ("Failed to start server. Is port N in use?"). Ports 20000 to 29999 are below both. Two workers of one
 * `bun test --parallel` could still draw the same port before either server binds it, so each worker draws from its own slice.
 */
const issuedPorts = new Set<number>()
const PORT_RANGE = { low: 20_000, span: 10_000 }
const WORKER_SLICES = 8

/** The ports this process draws from: a slice by bun's worker number (from 1), the whole range outside a parallel run. */
function portSlice(): { low: number; span: number } {
  const worker = Number(process.env.BUN_TEST_WORKER_ID)
  if (!Number.isInteger(worker) || worker < 1) return PORT_RANGE
  const span = PORT_RANGE.span / WORKER_SLICES
  return { low: PORT_RANGE.low + ((worker - 1) % WORKER_SLICES) * span, span }
}

async function isFree(port: number): Promise<boolean> {
  const probe = createServer().listen(port, '127.0.0.1')
  try {
    await once(probe, 'listening')
    return true
  } catch {
    return false
  } finally {
    probe.close()
  }
}

/** Scans the slice once from a random start and wraps, so a busy range costs one probe per port, never a retry of the same one. */
export async function freePort(): Promise<number> {
  const { low, span } = portSlice()
  const start = Math.floor(Math.random() * span)
  for (let step = 0; step < span; step++) {
    const port = low + ((start + step) % span)
    if (issuedPorts.has(port) || !(await isFree(port))) continue
    issuedPorts.add(port)
    return port
  }
  throw new Error(`no free TCP port in ${low}-${low + span - 1}: all ${span} taken`)
}
