import type { PublicRef } from '@software-factory/contract/project'
import type { Result } from '../../kernel/result.ts'

/** One accepted ship of the Issue record. */
export interface LiveShip {
  issue: string
  at: Date
  /** the commit on the default branch that holds it */
  sha: string
  deploys: boolean
  /** its Issue is a library bump or a dependency update */
  bump: boolean
  seenAt: Date | null
  seenCommit: string | null
}

/** A repo's row: what its users have. `behind` null is "not known", with the reason in `problem`. */
export interface LiveRow {
  repo: string
  ref: string | null
  commit: string | null
  issue: string | null
  since: Date | null
  /** when the oldest change the users lack shipped, bumps aside; null: none waits, or not known */
  waitingSince: Date | null
  behind: number | null
  bumps: number | null
  checkedAt: Date
  problem: string | null
}

export type LiveState = Omit<LiveRow, 'repo' | 'checkedAt'>

export const unknownLive = (problem: string, ref: string | null = null): LiveState => ({
  ref,
  commit: null,
  issue: null,
  since: null,
  waitingSince: null,
  behind: null,
  bumps: null,
  problem,
})

/** The newest ship the users have, and the deploying ships after it that they lack. `ships` in any order. */
function split(ships: readonly LiveShip[], has: (ship: LiveShip) => boolean) {
  const newest = [...ships].sort((a, b) => b.at.getTime() - a.at.getTime())
  const at = newest.findIndex(has)
  const waiting = newest.slice(0, at === -1 ? newest.length : at).filter((s) => s.deploys && !has(s))
  const changes = waiting.filter((s) => !s.bump)
  return {
    live: at === -1 ? null : (newest[at] ?? null),
    waitingSince: changes.at(-1)?.at ?? null,
    behind: changes.length,
    bumps: waiting.filter((s) => s.bump).length,
  }
}

/** Without `deploy.public`: the newest ship seen live is the users'. */
export function liveBySight(ships: readonly LiveShip[]): LiveState {
  const { live, waitingSince, behind, bumps } = split(ships, (s) => s.seenAt !== null)
  if (!live) return unknownLive('no ship of this repo has been seen live')
  return {
    ref: null,
    commit: live.seenCommit ?? live.sha,
    issue: live.issue,
    since: live.seenAt,
    waitingSince,
    behind,
    bumps,
    problem: null,
  }
}

/** With `deploy.public`: the users have every ship whose commit the ref holds. */
export function liveByRef(ships: readonly LiveShip[], read: PublicRead): LiveState {
  const { live, waitingSince, behind, bumps } = split(ships, (s) => read.holds.has(s.sha))
  return {
    ref: read.ref,
    commit: read.commit,
    issue: live?.issue ?? null,
    since: live?.at ?? null,
    waitingSince,
    behind,
    bumps,
    problem: null,
  }
}

/** What git says of the users' ref: its name, its commit, and which of the asked commits it holds. */
export interface PublicRead {
  ref: string
  commit: string
  holds: ReadonlySet<string>
}

export interface PublicRefs {
  /** fetches, resolves the ref and says which of `shas` it holds; every git call with a timeout */
  read(repo: string, ref: PublicRef, shas: readonly string[]): Promise<Result<PublicRead>>
}

export interface ProductLiveStore {
  /** the accepted ships with commits, each under the repo its commits are in (as the Issue record writes it) */
  ships(): Promise<(LiveShip & { repo: string; title: string; filed: unknown })[]>
  put(row: LiveRow): Promise<void>
}
