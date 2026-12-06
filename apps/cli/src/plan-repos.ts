import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { namedPaths } from '@software-factory/contract'
import type { PlanFile } from '@software-factory/contract/plan'

/** The repos of the host a plan check can compare a row against: name to directory, and whether a repo holds a path. */
export interface HostRepos {
  /** the plan's own repo: its project name (or null when unknown) and directory */
  own: { name: string | null; dir: string }
  /** every git checkout directly under the repo roots, by directory name */
  repos: ReadonlyMap<string, string>
  has(dir: string, path: string): boolean
}

const realOr = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

/** The roots a lead repo lives under: `FACTORY_REPO_ROOTS`, else `$HOME/SourceRoot`; none when the environment names neither. */
export function repoRootsOf(env: Readonly<Record<string, string | undefined>>): string[] {
  const named = (env.FACTORY_REPO_ROOTS ?? '').split(':').filter(Boolean)
  if (named.length > 0) return named
  return env.HOME ? [join(env.HOME, 'SourceRoot')] : []
}

/** The checkouts (a directory with a `.git`) directly under the roots, by name; a missing or unreadable root has none. */
export function hostRepos(roots: readonly string[], own: HostRepos['own']): HostRepos {
  const repos = new Map<string, string>()
  for (const root of roots) {
    let names: string[]
    try {
      names = readdirSync(root)
    } catch {
      continue
    }
    for (const name of names) {
      const dir = join(root, name)
      if (!repos.has(name) && existsSync(join(dir, '.git'))) repos.set(name, dir)
    }
  }
  return { own, repos, has: (dir, path) => existsSync(join(dir, path)) }
}

/**
 * The rows whose `what` and `change` name paths that are not in the row's repo (its `repo`, else the plan's own) but are
 * in another repo of the host: filed as written, the Issue lands on the wrong repo (a lead then builds cross-repo). A path
 * both repos hold (`docs/plan.yaml`) says nothing about either; a row with a path only its own repo holds is left alone,
 * and so is an adopted row (it is filed already). Offline, advisory.
 */
export function misplacedRows(plan: PlanFile, host: HostRepos): string[] {
  const ownReal = realOr(host.own.dir)
  const others = [...host.repos].filter(([, dir]) => realOr(dir) !== ownReal)
  const warnings: string[] = []
  for (const row of plan.rows) {
    if (row.issue !== undefined || row.facts === undefined) continue
    const paths = namedPaths([row.facts.what, row.facts.change])
    if (paths.length === 0) continue
    const target = row.repo === undefined || row.repo === host.own.name ? host.own.dir : host.repos.get(row.repo)
    if (target === undefined) continue
    const targetReal = realOr(target)
    const elsewhere = others
      .filter(([, dir]) => realOr(dir) !== targetReal)
      .map(([name, dir]) => ({ name, hits: paths.filter((path) => host.has(dir, path)) }))
    const held = new Set(elsewhere.flatMap(({ hits }) => hits))
    if (paths.some((path) => host.has(target, path) && !held.has(path))) continue
    const found = elsewhere
      .map(({ name, hits }) => ({ name, hits: hits.filter((path) => !host.has(target, path)) }))
      .filter(({ hits }) => hits.length > 0)
      .sort((a, b) => b.hits.length - a.hits.length || a.name.localeCompare(b.name))
    const best = found[0]
    if (best === undefined) continue
    const where = row.repo ?? host.own.name ?? "the plan's repo"
    const shown = best.hits.slice(0, 3).join(', ')
    warnings.push(
      `row ${row.key}: what and change name no path that exists in ${where}, but ${best.hits.length} of ${paths.length} exist in ${best.name} (${shown}${best.hits.length > 3 ? ', ...' : ''}): ${
        row.repo === undefined ? `add repo: ${best.name}` : `repo: ${row.repo} may be wrong, or name ${best.name}`
      }, or ignore this if the row builds across repos`,
    )
  }
  return warnings
}
