// Re-login asks (keepalive path): a dead or soon-dead login starts the owner's re-login command through his
// adapters (owner.ts). At most one ask per account per 24 h and one per machine per hour. An ask is followed
// through: a push every 6 h, the first with the ask, until the login is renewed.
import { existsSync } from 'node:fs'
import { type LoginRow, type RefreshResult, type ReloginCandidate, reloginCandidates } from './policy.ts'
import {
  RELOGIN_ASK_INTERVAL_MS,
  RELOGIN_CAP_INTERVAL_MS,
  RELOGIN_PUSH_INTERVAL_MS,
  claimStamp,
  releaseStamp,
  reloginCapPath,
  reloginPushStampPath,
  reloginStampPath,
} from './store.ts'
import { cacheDir } from './paths.ts'

export interface AskOutcome {
  /** the ask process started */
  asked: string[]
  /** the spawn threw: nothing is stamped, the next run retries */
  failed: string[]
  /** due, but the one-per-hour machine cap was taken: the next run retries */
  capped: string[]
  /** the push process started */
  pushed: string[]
}

const pushMessage = (c: ReloginCandidate) =>
  `Claude login ${c.id} needs your approval (${c.reason}): approve the page that is open, or run claude-relogin ${c.id}.`

/** Renewed is proven, never assumed: this run found the login working and its known end is outside the WARN line. */
const renewed = (results: Record<string, RefreshResult>, l: LoginRow) =>
  l.grade === 'PASS' && ['fresh', 'auth-ok', 'stale'].includes(results[l.id] ?? '')

/**
 * Asks (via `ask`) for every due candidate. Both slots are claimed atomically BEFORE the ask (the 24 h stamp per
 * account, the 1 h cap per machine), so two keepalive runs never ask twice; they are given back when the ask throws,
 * so the 24 h mute only ever follows an ask that really started. A candidate that was asked, now or earlier, is
 * pushed (via `push`) under its own 6 h stamp. A renewed login gives both stamps back, so its next death asks and
 * pushes at once. One account's failure never stops the others.
 */
export function askRelogins(d: {
  results: Record<string, RefreshResult>
  logins: LoginRow[]
  now: number
  dir?: string
  ask: (c: ReloginCandidate) => void
  push?: (message: string) => void
  log?: (msg: string) => void
}): AskOutcome {
  const dir = d.dir ?? cacheDir()
  const out: AskOutcome = { asked: [], failed: [], capped: [], pushed: [] }
  const candidates = reloginCandidates(d.results, d.logins)
  for (const l of d.logins) {
    if (!renewed(d.results, l) || candidates.some((c) => c.id === l.id)) continue
    releaseStamp(reloginStampPath(dir, l.id))
    releaseStamp(reloginPushStampPath(dir, l.id))
  }
  for (const c of candidates) {
    const askedEarlier = existsSync(reloginStampPath(dir, c.id)) // read first: a capped re-ask gives the stamp back
    try {
      askOne(d, dir, c, out)
    } catch (e) {
      out.failed.push(c.id)
      d.log?.(`re-login ask for ${c.id} failed: ${(e as Error).message}`)
    }
    if (!d.push || !(askedEarlier || out.asked.includes(c.id))) continue
    try {
      if (!claimStamp(reloginPushStampPath(dir, c.id), d.now, RELOGIN_PUSH_INTERVAL_MS)) continue
      try {
        d.push(pushMessage(c))
        out.pushed.push(c.id)
      } catch (e) {
        releaseStamp(reloginPushStampPath(dir, c.id))
        throw e
      }
    } catch (e) {
      d.log?.(`re-login push for ${c.id} failed: ${(e as Error).message}`)
    }
  }
  return out
}

function askOne(
  d: { now: number; ask: (c: ReloginCandidate) => void },
  dir: string,
  c: ReloginCandidate,
  out: AskOutcome,
): void {
  if (!claimStamp(reloginStampPath(dir, c.id), d.now, RELOGIN_ASK_INTERVAL_MS)) return
  if (!claimStamp(reloginCapPath(dir), d.now, RELOGIN_CAP_INTERVAL_MS)) {
    releaseStamp(reloginStampPath(dir, c.id))
    out.capped.push(c.id)
    return
  }
  try {
    d.ask(c)
    out.asked.push(c.id)
  } catch (e) {
    releaseStamp(reloginStampPath(dir, c.id))
    releaseStamp(reloginCapPath(dir))
    throw e
  }
}
