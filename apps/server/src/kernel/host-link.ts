/**
 * The mini's link to one lead host: one per host entry that takes leads. Every call that can fail answers a `Result` and
 * ends at its timeout. `test/host-link-fake.ts` is the fake.
 */
import type { Result } from './result.ts'

export interface HostLinkState {
  up: boolean
  /** since when it has been up, or down */
  since: Date
}

/** A command that ran to its end, whatever its exit code. */
export interface HostRun {
  exit: number
  stdout: string
  stderr: string
}

export type HostCopyDirection = 'to_host' | 'from_host'

export interface HostLink {
  state(): HostLinkState
  run(argv: readonly string[], timeoutMs: number): Promise<Result<HostRun>>
  /** a directory: `from` is on the mini for `to_host` and on the host for `from_host`, `to` on the other side */
  copy(from: string, to: string, direction: HostCopyDirection, timeoutMs: number): Promise<Result<void>>
  /**
   * The unix socket `remoteSocket` on the host leads to `localSocket` on the mini until the key is dropped. A forward asked
   * for while the link is down answers an error and stays wanted: it opens at the next connect.
   */
  addForward(key: string, remoteSocket: string, localSocket: string): Promise<Result<void>>
  dropForward(key: string): Promise<Result<void>>
}

/** The link of a host by its name; null: that host takes no lead. */
export type HostLinks = (host: string) => HostLink | null
