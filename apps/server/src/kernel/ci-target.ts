import type { CureLimit } from '@software-factory/contract'

/** Each repo's CI minutes per landed change against its target (`config/ci-targets.json`), over `CI_TARGET_HOURS`. */

export const CI_TARGET_HOURS = 48
/** A repo with fewer landed changes in the window says nothing. */
const CI_TARGET_CHANGES = 3
/** A repair of a repo's CI holds it this long with no verdict: its figure is read again then. */
export const CI_REPAIR_HOLD_MS = 72 * 3_600_000

export interface CiRepoFigure {
  repo: string
  /** landed changes in the window */
  changes: number
  runnerMinutes: number
  /** runner minutes per landed change; null: none landed */
  perChange: number | null
  target: number
}

/** Minutes a day over the target, up to the window's constant factor: the excess times the changes. */
const excess = (repo: CiRepoFigure): number => ((repo.perChange ?? 0) - repo.target) * repo.changes

/**
 * The repo furthest over its target that no open Issue cures and no repair waits for (`ci:<project>`); null: none. A cure
 * of `ci` that names no project cures no repo here, or one such Issue would silence every repo.
 */
export function furthestOverTarget(repos: readonly CiRepoFigure[], repairs: readonly CureLimit[]): CiRepoFigure | null {
  const repaired = new Set(repairs.flatMap((cure) => (cure.kind === 'ci' ? [cure.project] : [])))
  const over = repos.filter(
    (r) => r.changes >= CI_TARGET_CHANGES && r.perChange !== null && r.perChange > r.target && !repaired.has(r.repo),
  )
  return over.toSorted((a, b) => excess(b) - excess(a) || a.repo.localeCompare(b.repo))[0] ?? null
}
