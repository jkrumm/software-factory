import type { ProjectPlanModel } from '@software-factory/contract'

/**
 * Two chains of unfinished plan rows that likely do the same work: they file into one repo, each row's `what` names
 * paths the other's does, and neither waits for the other. A chain is the rows of one plan under one key prefix
 * (`be-*`, `pg-*`): rows of one chain are one sitting's own slicing. A hint for the planner, never a refusal.
 */

/** The share of each row's paths the other row must name too: one broad directory over many paths is a sweep, not a duplicate. */
const MIN_SHARE = 0.25

/** Files most rows touch: naming one says nothing about the work. */
const COMMON =
  /(^|\/)(package\.json|bun\.lock|tsconfig\.json|Makefile|project\.yaml|plan\.yaml|AGENTS\.md|README\.md|CHANGELOG\.md|MIGRATING\.md|DESIGN\.md)$/

type Row = ProjectPlanModel['rows'][number]

export interface PlanRowIn {
  plan: string
  row: Row
}

export interface PlanOverlap {
  repo: string
  /** the rows of each chain, as `<plan>:<key>` */
  left: string[]
  right: string[]
  /** the paths both name, the narrower of each match */
  paths: string[]
}

/**
 * The repo paths a row's `what` changes: what stands before its `Read:` part, a leading repo name dropped, a glob or
 * brace cut to its directory. A bare file name and an npm scope are not paths.
 */
export function pathsOf(what: string | null, repo: string): string[] {
  const changed = (what ?? '').split(/\bRead(?: first)?\s*[:(]/)[0] ?? ''
  const found = (changed.match(/(?:[\w.~@*-]|\{[^}\s]*\}|\/)+/g) ?? []).flatMap((token) => {
    if (token.startsWith('@')) return []
    let segments = token.split('/')
    if (segments[0] === repo || segments[0] === '.') segments = segments.slice(1)
    const glob = segments.findIndex((segment) => /[*{]/.test(segment))
    if (glob >= 0) segments = segments.slice(0, glob)
    const path = segments.join('/').replace(/[/.]+$/, '')
    return path.includes('/') && !COMMON.test(path) ? [path] : []
  })
  return [...new Set(found)]
}

const under = (path: string, directory: string): boolean => path === directory || path.startsWith(`${directory}/`)

/** The paths of `a` that `b` names too, itself or a directory over or under it. */
const matched = (a: readonly string[], b: readonly string[]): string[] =>
  a.filter((path) => b.some((other) => under(path, other) || under(other, path)))

/** The overlaps that touch `project`: a row of its plan, or a repo that is it. `rows` are every plan's, done ones included. */
export function overlapsOf(rows: readonly PlanRowIn[], project: string): PlanOverlap[] {
  const idOf = ({ plan, row }: PlanRowIn) => `${plan}:${row.key}`
  const waitsFor = new Map(
    rows.map((entry) => [idOf(entry), entry.row.after.map((on) => (on.includes(':') ? on : `${entry.plan}:${on}`))]),
  )
  const behind = new Map<string, Set<string>>()
  const ancestorsOf = (id: string): Set<string> => {
    const known = behind.get(id)
    if (known) return known
    const all = new Set<string>()
    behind.set(id, all)
    for (const on of waitsFor.get(id) ?? []) {
      all.add(on)
      for (const further of ancestorsOf(on)) all.add(further)
    }
    return all
  }

  // by repo: only two rows that file into one repo can overlap. 'private' is a masked work repo, not one repo.
  const byRepo = new Map<string, { id: string; chain: string; plan: string; paths: string[] }[]>()
  for (const entry of rows) {
    const { target, state, what, key } = entry.row
    if (state === 'done' || target === null || target === 'private') continue
    const paths = pathsOf(what, target)
    if (paths.length === 0) continue
    const chain = `${entry.plan}:${key.split('-')[0]}`
    byRepo.set(target, [...(byRepo.get(target) ?? []), { id: idOf(entry), chain, plan: entry.plan, paths }])
  }

  const groups = new Map<
    string,
    { repo: string; left: Set<string>; right: Set<string>; paths: Set<string>; share: number }
  >()
  for (const [repo, candidates] of byRepo) {
    const sorted = [...candidates].sort((a, b) => a.chain.localeCompare(b.chain) || a.id.localeCompare(b.id))
    for (const [i, a] of sorted.entries()) {
      for (const b of sorted.slice(i + 1)) {
        if (a.chain === b.chain) continue
        if (repo !== project && a.plan !== project && b.plan !== project) continue
        const ofA = matched(a.paths, b.paths)
        const ofB = matched(b.paths, a.paths)
        const share = Math.min(ofA.length / a.paths.length, ofB.length / b.paths.length)
        if (share < MIN_SHARE || ancestorsOf(a.id).has(b.id) || ancestorsOf(b.id).has(a.id)) continue
        const name = `${repo} ${a.chain} ${b.chain}`
        const group = groups.get(name) ?? { repo, left: new Set(), right: new Set(), paths: new Set(), share: 0 }
        group.left.add(a.id)
        group.right.add(b.id)
        // the narrower side of each match: a directory over the other row's files says less than the files
        for (const path of [...ofA, ...ofB])
          if (![...ofA, ...ofB].some((other) => other !== path && under(other, path))) group.paths.add(path)
        group.share = Math.max(group.share, share)
        groups.set(name, group)
      }
    }
  }
  // the closest match first
  return [...groups.entries()]
    .sort(([a, x], [b, y]) => y.share - x.share || a.localeCompare(b))
    .map(([, g]) => ({ repo: g.repo, left: [...g.left], right: [...g.right], paths: [...g.paths] }))
}
