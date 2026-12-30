import type { Claims, Seats, Windows } from '../domains/leads/ports.ts'
import type { PortError, Result } from '../kernel/result.ts'
import {
  accountOf,
  moveSpent,
  type MoveDeps,
  moveWalled,
  type FreshPick,
  pickFreshAccount,
  pickNextAccount,
  releaseClaim,
  type ResumeDeps,
  resumeClaim,
  quietParked,
  spentOf,
  windowHit,
  windowOf,
} from './capacity-admit.ts'

/**
 * Capacity's side of the leads' ports: the account an attempt was admitted on (`Seats`), the repo claim taken back when
 * a wait ends and given back when the attempt ends (`Claims`) and the window that can run out (`Windows`).
 *
 * An attempt with no account on file (one imported as already working) runs on `default`: no `CLAUDE_CONFIG_DIR`, whatever account the
 * terminal's launcher picks. Admission by the pass always stores one.
 */
export function capacityForLeads(
  deps: ResumeDeps & MoveDeps,
  /** marks an account limit-hit until a time: the package's `exhausted` */
  exhaust: (account: string, until: Date) => Result<void, PortError>,
): {
  seats: Seats
  claims: Claims
  windows: Windows
  /** the account a team member's fresh session starts on (`pickFreshAccount`); null when none is open */
  freshAccount: (except: string | null) => Promise<Result<string | null, PortError>>
  /** the same pick, with when the first account opens when none is */
  nextAccount: (except: string | null) => Promise<Result<FreshPick, PortError>>
} {
  return {
    freshAccount: (except) => pickFreshAccount(deps, except),
    // only the chats ask through this one, and a chat is the owner's own session
    nextAccount: (except) => pickNextAccount(deps, except, { owner: true }),
    seats: {
      seat: async ({ issue, attempt }) => {
        const account = await accountOf(deps, issue, attempt)
        return account.ok ? { ok: true, value: { account: account.value ?? 'default' } } : account
      },
      move: ({ issue, attempt }) => moveWalled(deps, { issue, attempt }),
      moveSpent: ({ issue, attempt }) => moveSpent(deps, { issue, attempt }),
    },
    claims: {
      quiet: async (issue) => {
        const parked = await quietParked(deps, issue)
        return parked.ok && parked.value
      },
      release: async ({ issue }) => {
        const released = await releaseClaim(deps, issue)
        return released.ok ? { ok: true, value: undefined } : released
      },
      resume: async ({ issue }) => {
        const resumed = await resumeClaim(deps, issue)
        return resumed.ok ? { ok: true, value: resumed.value.result === 'closed' ? 'closed' : 'claimed' } : resumed
      },
    },
    windows: {
      wall: (account, since) => windowOf(deps, account, since),
      spent: (account) => spentOf(deps, account),
      hit: (account, at) => windowHit(deps, account, at, exhaust),
    },
  }
}
