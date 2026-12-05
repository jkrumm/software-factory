import { isIPv4, isIPv6 } from 'node:net'
import { networkInterfaces } from 'node:os'

/** A Console read that must not count as the owner's visit. */
export const NO_VISIT_HEADER = 'x-factory-no-visit'

/** Whether an address is in the tailnet's ranges: IPv4 100.64/10, IPv6 fd7a:115c:a1e0::/48. */
function isTailnetAddress(address: string): boolean {
  if (isIPv4(address)) {
    const [first = 0, second = 0] = address.split('.').map(Number)
    return first === 100 && second >= 64 && second <= 127
  }
  return isIPv6(address) && address.toLowerCase().startsWith('fd7a:115c:a1e0:')
}

/** The addresses of this host's own interfaces, read on each call: the tailnet interface may come up after the server. */
export const hostAddresses = (): string[] =>
  Object.values(networkInterfaces()).flatMap((list) => (list ?? []).map((entry) => entry.address))

/**
 * Whether the tailnet's proxy brought a request in from another device. The proxy puts the peer's address last in
 * `x-forwarded-for`. A local process has none when it calls the loopback listener, a loopback one through the host's
 * local dev door, and the host's own through the tailnet door. A local process can write the header itself: this keeps
 * the record of who acted true, it is no wall.
 */
export function fromTailnetPeer(headers: Headers, own: () => readonly string[] = hostAddresses): boolean {
  const peer = headers.get('x-forwarded-for')?.split(',').at(-1)?.trim()
  return peer !== undefined && isTailnetAddress(peer) && !own().includes(peer)
}
