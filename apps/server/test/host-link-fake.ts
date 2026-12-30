// fallow-ignore-file unused-file -- the tests of the later docs/plan/lh rows use it
import type { HostCopyDirection, HostLink, HostRun } from '../src/kernel/host-link.ts'
import { err, ok, portError, type Result } from '../src/kernel/result.ts'

/**
 * A lead host's link that reaches no machine. `calls` records what was asked, `forwards` what is wanted now. A down link
 * (`set(false, at)`) refuses every call; `answer` says what a command prints.
 */
export function fakeHostLink(since: Date, answer: (argv: readonly string[]) => Partial<HostRun> = () => ({})) {
  let state = { up: true, since }
  const calls: string[] = []
  const forwards = new Map<string, { remoteSocket: string; localSocket: string }>()
  const act = <T>(call: string, value: () => T): Promise<Result<T>> => {
    calls.push(call)
    return Promise.resolve(state.up ? ok(value()) : err(portError('gone', 'the link is down')))
  }
  const link: HostLink = {
    state: () => state,
    run: (argv) => act(`run ${argv.join(' ')}`, () => ({ exit: 0, stdout: '', stderr: '', ...answer(argv) })),
    copy: (from, to, direction: HostCopyDirection) => act(`copy ${direction} ${from} ${to}`, () => undefined),
    addForward: (key, remoteSocket, localSocket) => {
      forwards.set(key, { remoteSocket, localSocket })
      return act(`addForward ${key}`, () => undefined)
    },
    dropForward: (key) => {
      forwards.delete(key)
      return act(`dropForward ${key}`, () => undefined)
    },
  }
  return {
    link,
    calls,
    forwards,
    set(up: boolean, at: Date) {
      state = { up, since: at }
    },
  }
}
