/** Where a call of the CLI goes: the one answer every verb that talks to the server takes. */
export interface Endpoint {
  /** the server's base URL; over a socket the host in it names nothing */
  base: string
  /** the unix socket the requests go over (`FACTORY_API_SOCKET`); absent: TCP to `base` */
  unix?: string
}

const DEFAULT_URL = 'http://127.0.0.1:7793'

type Env = Record<string, string | undefined>

/**
 * `FACTORY_API_SOCKET` wins over `FACTORY_URL`: a lead on another machine reaches the server through a forwarded socket, and
 * the socket a call arrives on names the caller, so no token is read, resolved or sent over it (`credentials.ts`).
 */
export function endpointOf(env: Env): Endpoint {
  const unix = env.FACTORY_API_SOCKET
  return unix ? { base: 'http://localhost', unix } : { base: env.FACTORY_URL || DEFAULT_URL }
}

/** The endpoint in a sentence: the socket's path, else the URL. */
export const endpointName = (endpoint: Endpoint): string => endpoint.unix ?? endpoint.base

/** `fetch` for a check that builds its own URLs: those under the server's base go over the socket, every other stays as it is. */
export function endpointFetch(endpoint: Endpoint): (url: string, init?: RequestInit) => Promise<Response> {
  const { base, unix } = endpoint
  return (url, init) => (unix && url.startsWith(`${base}/`) ? fetch(url, { ...init, unix }) : fetch(url, init))
}
