import { once } from 'node:events'
import { createServer } from 'node:net'

/**
 * A TCP port on 127.0.0.1 for a server this process is about to start, never handed out twice by this process. The port is
 * free when it is returned, but its owner binds it later, so the range matters: the kernel's ephemeral ports (32768 and up on
 * Linux, 49152 and up on macOS) are also what an outgoing connection takes, and a port taken that way fails the owner's
 * bind ("Failed to start server. Is port N in use?"). Ports 20000 to 29999 are below both.
 */
const issuedPorts = new Set<number>()
const PORT_RANGE = { low: 20_000, span: 10_000 }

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

export async function freePort(): Promise<number> {
  for (let attempt = 0; attempt < 1_000; attempt++) {
    const port = PORT_RANGE.low + Math.floor(Math.random() * PORT_RANGE.span)
    if (issuedPorts.has(port) || !(await isFree(port))) continue
    issuedPorts.add(port)
    return port
  }
  throw new Error(`no free TCP port in ${PORT_RANGE.low}-${PORT_RANGE.low + PORT_RANGE.span - 1} after 1000 tries`)
}
