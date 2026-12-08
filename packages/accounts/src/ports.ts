// The ports of the library: everything that leaves the process sits behind one of these, and a test hands in a fake.
// The adapters: spawn.ts (processes), oauth.ts (the usage endpoint), keychain.ts (the login item), claude-auth.ts
// (`claude auth status` verdict, `claude mcp list` token renewal), owner.ts (the peer import over ssh, the relogin script and the health peer: the owner's machines).

export interface SpawnResult {
  status: number | null
  stdout: string
  stderr: string
  /** Set when the process could not start (ENOENT) or was killed by the timeout. */
  error?: { code?: string; message: string }
}
export type Spawner = (
  cmd: string,
  args: string[],
  opts: { env: Record<string, string>; timeoutMs: number },
) => SpawnResult

export interface HttpResponse {
  status: number
  json: unknown
  /** The `Retry-After` header in seconds; null or absent when there is none to read. */
  retryAfterS?: number | null
}
/** GET with a hard timeout; throws on network errors. */
export type HttpGet = (url: string, headers: Record<string, string>, timeoutMs: number) => Promise<HttpResponse>

/** The peer machine's `usage --json` body, parsed; throws or answers null when unreachable. */
export type PeerUsage = () => unknown
